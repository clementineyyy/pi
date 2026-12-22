// Selects the next queued assignment an idle worker can claim.

export type WorkerAssignment = {
	readonly id: string;
	readonly domain: string;
	readonly urgency: "urgent" | "normal";
	readonly acceptedAt: string;
};

/** Selects a matching urgent assignment first, then the earliest arrival. */
export function nextWorkerAssignment(
	assignments: readonly WorkerAssignment[],
	workerDomain: string,
): WorkerAssignment | undefined {
	let selected: WorkerAssignment | undefined;
	for (const assignment of assignments) {
		if (assignment.domain !== workerDomain) continue;
		if (selected === undefined || precedes(assignment, selected)) selected = assignment;
	}
	return selected;
}

function precedes(candidate: WorkerAssignment, current: WorkerAssignment): boolean {
	if (candidate.urgency !== current.urgency) return candidate.urgency === "urgent";
	return Date.parse(candidate.acceptedAt) < Date.parse(current.acceptedAt);
}
