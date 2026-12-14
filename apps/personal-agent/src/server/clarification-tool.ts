// Exposes durable user clarification as a parked Harness tool call.

import { defineExtension, defineSignal, defineTool } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import { obj, str } from "@earendil-works/pi-schema";
import type { ClarificationStore } from "./clarification-store.ts";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";

const clarificationReplyParameters = obj({ reply: str() });
const askUserParameters = obj({ question: str({ description: "A concise clarification question for the user." }) });

/** Signal delivered by the host when the user answers a pending clarification. */
export const clarificationReplySignal = defineSignal({
	name: "personal-agent-clarification-reply",
	version: 1,
	schema: clarificationReplyParameters,
});

type ClarificationCheckpoint = { readonly requestId: string; readonly createdAt: string };
type RequestIdLookup = (api: Pick<ToolExecutionApi, "callId" | "conversationId">) => Promise<string | undefined>;
type ClarificationProgressReporter = (api: Pick<ToolExecutionApi, "callId" | "conversationId" | "now">) => Promise<void>;

export type ClarificationToolOptions = {
	readonly store: ClarificationStore;
	readonly requestId: RequestIdLookup;
	readonly reportWaitingClarification?: ClarificationProgressReporter;
};

/** Creates an ask_user tool that durably parks until the host delivers the user's reply signal. */
export function createClarificationExtension(options: ClarificationToolOptions) {
	return defineExtension({
		name: "personal-agent-clarification",
		tools: [
			defineTool<typeof askUserParameters, JsonValue, ClarificationCheckpoint>({
				name: "ask_user",
				description: "Ask the user a concise question when their request is materially ambiguous. The task pauses until the user replies, then continues with the saved context.",
				parameters: askUserParameters,
				callers: ["model"],
				replay: "safe",
				executionMode: "sequential",
				async execute({ question }, api, context) {
					if (requestsCredential(question))
						return toolError("Do not request credentials or verification codes through a model-visible clarification. Use the external credential service.");
					const requestId = api.checkpoint?.requestId ?? await options.requestId(api) ?? String(api.taskId);
					const signalKey = "reply";
					const existing = options.store.get(String(api.conversationId), requestId, api.callId);
					if (existing?.state === "resolved") return clarificationResult(existing.reply);
					const signal = await api.readSignal(clarificationReplySignal, signalKey, context);
					if (signal && "value" in signal) {
						if (!existing) return toolError("The clarification reply arrived without a pending request.");
						const resolved = await options.store.resolve(
							String(api.conversationId),
							requestId,
							api.callId,
							signal.value.reply,
							new Date(api.now()).toISOString(),
						);
						return resolved?.state === "resolved"
							? clarificationResult(resolved.reply)
							: toolError("The clarification request could not be restored.");
					}
					if (signal && "expired" in signal) return toolError("The clarification request expired before the user replied.");
					const createdAt = api.checkpoint?.createdAt ?? new Date(api.now()).toISOString();
					const pending = await options.store.create({
						conversationId: String(api.conversationId),
						requestId,
						callId: api.callId,
						taskId: api.taskId,
						question,
						createdAt,
					});
					if (pending.state === "resolved") return clarificationResult(pending.reply);
					await options.reportWaitingClarification?.(api);
					return {
						sleep: {
							signals: [clarificationReplySignal.key(signalKey)],
							checkpoint: { requestId, createdAt },
						},
					};
				},
			}),
		],
		sections: [{
			key: "clarification",
			render: () => "Use ask_user only when the user's request is genuinely ambiguous and different interpretations would materially change the work. The tool parks the current call until the user's reply arrives; continue from the saved context after it resumes.",
		}],
	});
}

function clarificationResult(reply: string) {
	return { output: [{ type: "text" as const, text: `User clarification: ${reply}` }] };
}

function toolError(message: string) {
	return { output: [{ type: "text" as const, text: message }], isError: true };
}

/** Rejects questions that would ask a user to put a credential into model-visible context. */
export function requestsCredential(question: string): boolean {
	return /(?:password|passcode|api[_ -]?key|access[_ -]?token|client[_ -]?secret|verification code|one-time code|密码|验证码|密钥|令牌)/iu.test(question);
}
