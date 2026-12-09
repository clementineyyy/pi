// Extracts the first response's hidden conversation title from a live Durable view.

import type { ConversationView } from "@earendil-works/pi-durable";

const TITLE_PREFIX = "<conversation_title>";
const TITLE_SUFFIX = "</conversation_title>";
const MAX_CONVERSATION_TITLE_LENGTH = 80;

/** Reads a complete title marker from the current assistant stream, if it has arrived. */
export function conversationTitleFromView(view: ConversationView): string | undefined {
	const live = view.docs["pi.live"];
	if (!live || !isRecord(live.generation) || !isRecord(live.generation.message)) return undefined;
	const message = live.generation.message;
	if (message.role !== "assistant" || !Array.isArray(message.content)) return undefined;
	const text = message.content.flatMap((part) => isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("");
	const start = text.indexOf(TITLE_PREFIX);
	if (start !== 0) return undefined;
	const end = text.indexOf(TITLE_SUFFIX, TITLE_PREFIX.length);
	if (end < 0) return undefined;
	return normalizeConversationTitle(text.slice(TITLE_PREFIX.length, end));
}

/** Removes the title metadata line from the user-visible answer. */
export function withoutConversationTitleMarker(text: string): string {
	if (!text.startsWith(TITLE_PREFIX)) return text;
	const end = text.indexOf(TITLE_SUFFIX, TITLE_PREFIX.length);
	if (end < 0) return text;
	return text.slice(end + TITLE_SUFFIX.length).replace(/^\s+/u, "");
}

/** Trims a user-supplied title and enforces the shared title length limit. */
export function normalizeConversationTitle(value: string): string | undefined {
	const title = value.replace(/\s+/gu, " ").trim();
	if (!title || Array.from(title).length > MAX_CONVERSATION_TITLE_LENGTH) return undefined;
	return title;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
