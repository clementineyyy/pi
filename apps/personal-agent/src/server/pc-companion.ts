// Holds cloud-to-PC commands until an authenticated companion picks them up.

export type PcCommand =
	| { readonly commandId: string; readonly kind: "execute"; readonly command: string; readonly cwd?: string }
	| { readonly commandId: string; readonly kind: "wait"; readonly processId: string; readonly stdoutOffset: number; readonly stderrOffset: number; readonly waitMs: number }
	| { readonly commandId: string; readonly kind: "stdin"; readonly processId: string; readonly input: string }
	| { readonly commandId: string; readonly kind: "terminate"; readonly processId: string };

export type PcApprovalRequest = {
	readonly commandId: string;
	readonly taskId: string;
	readonly conversationId: string;
	readonly command: string;
	readonly createdAt: string;
};

export type PcCommandResult = {
	readonly state: "running" | "exited" | "not_started" | "unknown";
	readonly processId?: string;
	readonly stdout: string;
	readonly stderr: string;
	readonly exitCode?: number;
	readonly stdoutOffset?: number;
	readonly stderrOffset?: number;
	readonly truncated?: boolean;
};

type CommandRecord = {
	readonly command: PcCommand;
	readonly conversationId?: string;
	readonly result: Promise<PcCommandResult>;
	resolve(result: PcCommandResult): void;
	state: "queued" | "sent" | "completed";
	completed?: PcCommandResult;
	watchdog?: NodeJS.Timeout;
};

type CommandWaiter = {
	resolve(command: PcCommand | undefined): void;
	timer: NodeJS.Timeout;
};

type ApprovalRecord = {
	readonly request: PcApprovalRequest;
	readonly decision: Promise<boolean>;
	resolve(approved: boolean): void;
	state: "pending" | "approved" | "denied";
};

/** Queues commands, deduplicates delivery IDs, and resolves the cloud caller when the PC reports a result. */
export class PcCommandBroker {
	private readonly commands = new Map<string, CommandRecord>();
	private readonly approvals = new Map<string, ApprovalRecord>();
	private readonly waiters: CommandWaiter[] = [];
	private readonly processes = new Map<string, PcCommandResult>();
	private readonly processConversations = new Map<string, string>();
	private readonly cancellationRequests = new Set<string>();
	private lastPollAt = 0;
	private activeProcessId: string | undefined;

	/** Queues one stable command ID and returns the same result promise for identical redeliveries. */
	dispatch(command: PcCommand, conversationId?: string): Promise<PcCommandResult> {
		const existing = this.commands.get(command.commandId);
		if (existing) {
			if (JSON.stringify(existing.command) !== JSON.stringify(command)) throw new Error("A command ID cannot be reused for different command parameters.");
			return Promise.resolve(existing.completed ?? existing.result);
		}
		if (this.cancellationRequests.has(command.commandId))
			return Promise.resolve({ state: "not_started", stdout: "", stderr: "The cloud task was cancelled before this command started." });
		let resolveResult: (result: PcCommandResult) => void = () => {};
		const result = new Promise<PcCommandResult>((resolve) => {
			resolveResult = resolve;
		});
		const record: CommandRecord = { command, ...(conversationId === undefined ? {} : { conversationId }), result, resolve: resolveResult, state: "queued" };
		this.commands.set(command.commandId, record);
		this.deliver(record);
		this.watchForDisconnect(record);
		return result;
	}

	/** Waits briefly for the next command and refreshes the companion's online lease. */
	next(timeoutMs: number): Promise<PcCommand | undefined> {
		this.lastPollAt = Date.now();
		const queued = [...this.commands.values()].find((item) => item.state === "queued" && this.canDeliver(item.command));
		if (queued) {
			queued.state = "sent";
			return Promise.resolve(queued.command);
		}
		return new Promise((resolve) => {
			const waiter: CommandWaiter = {
				resolve,
				timer: setTimeout(() => {
					this.removeWaiter(waiter);
					resolve(undefined);
				}, timeoutMs),
			};
			this.waiters.push(waiter);
		});
	}

	/** Records one command result and reports whether it was newly accepted. */
	report(commandId: string, result: PcCommandResult): "accepted" | "duplicate" | "conflict" | "unknown" {
		const record = this.commands.get(commandId);
		if (!record) return "unknown";
		if (record.state === "completed") {
			if (JSON.stringify(record.completed) === JSON.stringify(result)) return "duplicate";
			if (record.completed?.state !== "unknown" || result.state === "unknown") return "conflict";
			record.completed = result;
			this.applyProcessResult(result);
			return "accepted";
		}
		record.completed = result;
		record.state = "completed";
		if (record.watchdog) clearInterval(record.watchdog);
		this.applyProcessResult(result);
		record.resolve(result);
		if (this.cancellationRequests.delete(commandId) && result.state === "running" && result.processId)
			void this.cancelProcess(commandId, result.processId);
		return "accepted";
	}

	/** Stops an already known process or queues termination when its start result is still in flight. */
	async cancelProcess(commandId: string, processId?: string): Promise<void> {
		const record = this.commands.get(commandId);
		const knownProcessId = processId ?? record?.completed?.processId;
		if (knownProcessId) {
			await this.dispatch({ commandId: `cancel:${commandId}`, kind: "terminate", processId: knownProcessId });
			return;
		}
		if (record?.state === "queued") {
			this.report(commandId, {
				state: "not_started",
				stdout: "",
				stderr: "The cloud task was cancelled before this command started.",
			});
			return;
		}
		if (record?.state === "sent") this.cancellationRequests.add(commandId);
	}

	/** Terminates PC processes started by a conversation that is being deleted. */
	async cancelConversation(conversationId: string): Promise<void> {
		const processes = [...this.processConversations]
			.filter(([, owner]) => owner === conversationId)
			.map(([processId]) => processId);
		await Promise.all(processes.map(async (processId) => {
			const commandId = `delete:${conversationId}:${processId}`;
			await this.dispatch({ commandId, kind: "terminate", processId });
		}));
	}

	/** Updates the durable process handle and releases the single-process gate after exit. */
	updateProcess(processId: string, result: PcCommandResult): "accepted" | "unknown" {
		if (this.activeProcessId !== processId && !this.processes.has(processId)) return "unknown";
		const previous = this.processes.get(processId);
		if (previous && previous.state !== "running" && result.state === "running") return "accepted";
		if (
			previous &&
			(previous.stdoutOffset ?? 0) > (result.stdoutOffset ?? 0) &&
			(previous.stderrOffset ?? 0) > (result.stderrOffset ?? 0)
		)
			return "accepted";
		this.processes.set(processId, result);
		if (result.state === "exited" || result.state === "unknown" || result.state === "not_started") {
			this.processConversations.delete(processId);
			if (this.activeProcessId === processId) this.activeProcessId = undefined;
			this.deliverNextQueued();
		}
		return "accepted";
	}

	/** Reads the latest process state observed by the cloud connection. */
	processResult(processId: string): PcCommandResult | undefined {
		return this.processes.get(processId);
	}

	/** Deletes a completed command after the cloud tool has stored its result. */
	acknowledge(commandId: string): boolean {
		const record = this.commands.get(commandId);
		if (!record || record.state !== "completed") return false;
		this.commands.delete(commandId);
		return true;
	}

	/** Waits for a user decision bound to the exact command text and task. */
	async requestApproval(request: PcApprovalRequest, signal: AbortSignal | undefined): Promise<boolean> {
		let record = this.approvals.get(request.commandId);
		if (record) {
			if (JSON.stringify(record.request) !== JSON.stringify(request)) throw new Error("An approval ID cannot be reused for another command.");
		} else {
			let resolveDecision: (approved: boolean) => void = () => {};
			const decision = new Promise<boolean>((resolve) => {
				resolveDecision = resolve;
			});
			record = { request, decision, resolve: resolveDecision, state: "pending" };
			this.approvals.set(request.commandId, record);
		}
		if (record.state !== "pending") {
			this.approvals.delete(request.commandId);
			return record.state === "approved";
		}
		if (signal?.aborted) {
			this.approvals.delete(request.commandId);
			throw signal.reason;
		}
		if (!signal) {
			const approved = await record.decision;
			this.approvals.delete(request.commandId);
			return approved;
		}
		let abortApproval: (() => void) | undefined;
		const aborted = new Promise<never>((_resolve, reject) => {
			abortApproval = () => reject(signal.reason);
			signal.addEventListener("abort", abortApproval, { once: true });
		});
		try {
			return await Promise.race([record.decision, aborted]);
		} finally {
			if (abortApproval) signal.removeEventListener("abort", abortApproval);
			this.approvals.delete(request.commandId);
		}
	}

	/** Lists approval requests that still need a user decision. */
	pendingApprovals(): readonly PcApprovalRequest[] {
		return [...this.approvals.values()].filter((item) => item.state === "pending").map((item) => item.request);
	}

	/** Applies a user decision only when its command text matches the displayed request exactly. */
	decideApproval(commandId: string, command: string, approved: boolean): "accepted" | "mismatch" | "unknown" {
		const record = this.approvals.get(commandId);
		if (!record || record.state !== "pending") return "unknown";
		if (record.request.command !== command) return "mismatch";
		record.state = approved ? "approved" : "denied";
		record.resolve(approved);
		return "accepted";
	}

	/** Says whether the companion polled within the given lease. */
	isOnline(leaseMs = 30_000): boolean {
		return Date.now() - this.lastPollAt <= leaseMs;
	}

	private deliver(record: CommandRecord): void {
		const waiterIndex = this.waiters.findIndex(() => this.canDeliver(record.command));
		const waiter = waiterIndex < 0 ? undefined : this.waiters.splice(waiterIndex, 1)[0];
		if (!waiter) return;
		clearTimeout(waiter.timer);
		record.state = "sent";
		waiter.resolve(record.command);
	}

	private deliverNextQueued(): void {
		const queued = [...this.commands.values()].find((item) => item.state === "queued" && this.canDeliver(item.command));
		if (queued) this.deliver(queued);
	}

	private canDeliver(command: PcCommand): boolean {
		return this.activeProcessId === undefined || command.kind !== "execute";
	}

	private watchForDisconnect(record: CommandRecord): void {
		record.watchdog = setInterval(() => {
			if (record.state !== "sent") {
				if (record.watchdog) clearInterval(record.watchdog);
				return;
			}
			if (this.isOnline()) return;
			this.report(record.command.commandId, {
				state: "unknown",
				stdout: "",
				stderr: "The PC disconnected before the command result was confirmed.",
			});
		}, 5_000);
		record.watchdog.unref();
	}

	private applyProcessResult(result: PcCommandResult): void {
		if (!result.processId) return;
		this.processes.set(result.processId, result);
		const owner = [...this.commands.values()].find((record) => record.completed?.processId === result.processId)?.conversationId;
		if (owner && result.state === "running") this.processConversations.set(result.processId, owner);
		if (result.state === "exited" || result.state === "unknown" || result.state === "not_started") this.processConversations.delete(result.processId);
		if (result.state === "running") this.activeProcessId = result.processId;
		else if (this.activeProcessId === result.processId) this.activeProcessId = undefined;
		if (result.state !== "running") this.deliverNextQueued();
	}

	private removeWaiter(waiter: CommandWaiter): void {
		const index = this.waiters.indexOf(waiter);
		if (index >= 0) this.waiters.splice(index, 1);
	}
}
