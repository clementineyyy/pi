// Lets a parent worker delegate bounded child work and receive its results.

import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { arr, obj, str } from "@earendil-works/pi-schema";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";

export type WorkerChildResult = {
	readonly request: string;
	readonly state: "succeeded" | "failed";
	readonly result: string;
};

export type WorkerTaskDelegation = (
	conversationId: string,
	callId: string,
	requests: readonly string[],
) => Promise<readonly WorkerChildResult[]>;

/** Creates a worker delegation tool whose host enforces the parent and depth boundary. */
export function createWorkerDelegationExtension(delegate: WorkerTaskDelegation) {
	return defineExtension({
		name: "personal-agent-worker-delegation",
		sections: [{
			key: "worker_delegation",
			render: () => "When a task needs independent work, a parent worker may call delegate_child_tasks with one to eight concrete subtasks. Wait for their results, use them to complete the parent task, and return a combined result. A child worker cannot delegate further work. Do not communicate with peer workers directly.",
		}],
		tools: [
			defineTool({
				name: "delegate_child_tasks",
				description: "Assign one to eight independent subtasks to child workers and return their completed results to the parent task.",
				parameters: obj({ tasks: arr(str({ minLength: 1, maxLength: 4_000 }), { minItems: 1, maxItems: 8 }) }),
				callers: ["model"],
				replay: "safe",
				executionMode: "sequential",
				async execute({ tasks }, api: ToolExecutionApi) {
					try {
						const results = await delegate(String(api.conversationId), api.callId, tasks);
						return { output: [{ type: "text", text: results.map((result) => `${result.request}\n${result.state === "failed" ? "Child failed." : "Child completed."} ${result.result}`).join("\n\n") }] };
					} catch (error) {
						return { output: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
					}
				},
			}),
		],
	});
}
