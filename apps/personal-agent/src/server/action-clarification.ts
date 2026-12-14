// Parks classifier clarification at the tool boundary and blocks the original call after the reply.

import type { Context } from "@earendil-works/chord/context";
import type { HookApi, ToolHookCall, ToolHooks } from "@earendil-works/pi-durable";
import type { ClarificationStore } from "./clarification-store.ts";
import { clarificationReplySignal, requestsCredential } from "./clarification-tool.ts";

export type ActionClarificationOptions = {
	readonly store: ClarificationStore;
	readonly requestId: (call: ToolHookCall, api: HookApi) => Promise<string | undefined>;
	readonly reportWaiting: (call: ToolHookCall, api: HookApi) => Promise<void>;
};

/** Makes one classifier question a durable gate on its original tool call. */
export function createActionClarificationGate(options: ActionClarificationOptions) {
	return async (call: ToolHookCall, api: HookApi, question: string | undefined, context: Context): Promise<Awaited<ReturnType<ToolHooks["beforeTool"]>>> => {
		const conversationId = String(api.conversationId);
		const existing = options.store.findByCallId(conversationId, call.id);
		if (existing && existing.actionName === undefined) return undefined;
		if (!existing && question === undefined) return undefined;
		if (existing?.state === "resolved") return {
			block: `The user answered the clarification: ${existing.reply}\nThe earlier ${call.name} call was not executed. Reconsider the task, then generate a new tool call if still needed. The new call will be reviewed again.`,
		};
		const signal = await api.readSignal(clarificationReplySignal, "reply", context);
		if (signal && "value" in signal) {
			if (!existing) return { block: "The clarification reply has no matching pending action." };
			const resolved = await options.store.resolve(conversationId, existing.requestId, call.id, signal.value.reply, new Date(api.now()).toISOString());
			if (resolved?.state !== "resolved") return { block: "The clarification reply could not be restored." };
			return {
				block: `The user answered the clarification: ${resolved.reply}\nThe earlier ${call.name} call was not executed. Reconsider the task, then generate a new tool call if still needed. The new call will be reviewed again.`,
			};
		}
		if (signal && "expired" in signal) return { block: "The clarification reply signal expired." };
		if (!existing) {
			if (question === undefined) return undefined;
			if (requestsCredential(question))
				return { block: "Do not request credentials or verification codes through a model-visible clarification. Use the external credential service." };
			const requestId = await options.requestId(call, api) ?? String(api.taskId);
			await options.store.create({
				conversationId,
				requestId,
				callId: call.id,
				taskId: api.taskId,
				question,
				createdAt: new Date(api.now()).toISOString(),
				actionName: call.name,
			});
		}
		await options.reportWaiting(call, api);
		return { sleep: { signals: [clarificationReplySignal.key("reply")] } };
	};
}
