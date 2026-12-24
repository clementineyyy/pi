// Builds an authoritative runtime date and time instruction for model prompts.

/** Formats the current local date and time as an authoritative model instruction. */
export function runtimeDateTimeInstruction(now = new Date()): string {
	const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const currentDate = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(now);
	const currentTime = new Intl.DateTimeFormat("en-US", {
		timeZone,
		dateStyle: "full",
		timeStyle: "long",
	}).format(now);
	return `Current date: ${currentDate}. Current date and time: ${currentTime} (${timeZone}). This runtime-provided date and time is authoritative.`;
}
