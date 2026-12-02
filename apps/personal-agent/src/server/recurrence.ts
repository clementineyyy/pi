// UTC calendar arithmetic for recurring proactive task schedules.

export type CadenceUnit = "hours" | "days" | "weeks" | "months" | "years";

export type Cadence = {
	readonly unit: CadenceUnit;
	readonly interval: number;
};

type WallTime = {
	readonly year: number;
	readonly month: number;
	readonly day: number;
	readonly hour: number;
	readonly minute: number;
	readonly second: number;
	readonly millisecond: number;
};

const ISO_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

/** Returns the next ISO timestamp in an IANA time zone; DST overlaps choose the earlier instant and gaps advance to the first valid local minute, preserving seconds and milliseconds. */
export function nextOccurrenceAt(timestamp: string, cadence: Cadence, timeZone = "UTC"): string {
	const parts = ISO_TIMESTAMP.exec(timestamp);
	if (!parts || !Number.isFinite(Date.parse(timestamp)))
		throw new RangeError("The occurrence timestamp must be an ISO date-time with a timezone.");
	const inputYear = Number(parts[1]);
	const inputMonth = Number(parts[2]);
	const inputDay = Number(parts[3]);
	const calendarDate = new Date(0);
	calendarDate.setUTCFullYear(inputYear, inputMonth - 1, inputDay);
	if (
		calendarDate.getUTCFullYear() !== inputYear ||
		calendarDate.getUTCMonth() !== inputMonth - 1 ||
		calendarDate.getUTCDate() !== inputDay
	)
		throw new RangeError("The occurrence timestamp must contain a valid calendar date.");
	if (!Number.isSafeInteger(cadence.interval) || cadence.interval <= 0)
		throw new RangeError("The cadence interval must be a positive safe integer.");

	const current = new Date(timestamp);
	if (cadence.unit === "hours") {
		const next = new Date(current.getTime());
		next.setUTCHours(next.getUTCHours() + cadence.interval);
		return nextOccurrenceIso(next);
	}
	const formatter = new Intl.DateTimeFormat("en-US", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hourCycle: "h23",
	});
	const local = localTime(current, formatter);
	const target = new Date(wallTimeDate(local).getTime());
	switch (cadence.unit) {
		case "days":
			target.setUTCDate(target.getUTCDate() + cadence.interval);
			break;
		case "weeks":
			target.setUTCDate(target.getUTCDate() + cadence.interval * 7);
			break;
		case "months": {
			const targetMonth = target.getUTCMonth() + cadence.interval;
			const targetYear = target.getUTCFullYear() + Math.floor(targetMonth / 12);
			setClampedMonth(target, targetYear, targetMonth % 12, target.getUTCDate());
			break;
		}
		case "years": {
			const targetYear = target.getUTCFullYear() + cadence.interval;
			const targetMonth = target.getUTCMonth();
			setClampedMonth(target, targetYear, targetMonth, target.getUTCDate());
			break;
		}
	}
	const next = resolveWallTime(dateWallTime(target), formatter);
	return nextOccurrenceIso(next);
}

function nextOccurrenceIso(date: Date): string {
	if (!Number.isFinite(date.getTime())) throw new RangeError("The next occurrence is outside the supported date range.");
	return date.toISOString();
}

function setClampedMonth(date: Date, year: number, month: number, day: number): void {
	const lastDay = new Date(0);
	lastDay.setUTCFullYear(year, month + 1, 0);
	const clampedDay = Math.min(day, lastDay.getUTCDate());
	date.setUTCDate(1);
	date.setUTCFullYear(year, month, clampedDay);
}

function localTime(date: Date, formatter: Intl.DateTimeFormat): WallTime {
	const parts = formatter.formatToParts(date);
	const field = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((part) => part.type === type)!.value);
	return {
		year: field("year"),
		month: field("month"),
		day: field("day"),
		hour: field("hour"),
		minute: field("minute"),
		second: field("second"),
		millisecond: date.getUTCMilliseconds(),
	};
}

function dateWallTime(date: Date): WallTime {
	return {
		year: date.getUTCFullYear(),
		month: date.getUTCMonth() + 1,
		day: date.getUTCDate(),
		hour: date.getUTCHours(),
		minute: date.getUTCMinutes(),
		second: date.getUTCSeconds(),
		millisecond: date.getUTCMilliseconds(),
	};
}

function wallTimeDate(wallTime: WallTime): Date {
	const date = new Date(0);
	date.setUTCFullYear(wallTime.year, wallTime.month - 1, wallTime.day);
	date.setUTCHours(wallTime.hour, wallTime.minute, wallTime.second, wallTime.millisecond);
	return date;
}

function resolveWallTime(wallTime: WallTime, formatter: Intl.DateTimeFormat): Date {
	const target = wallTimeDate(wallTime);
	const offsets = timeZoneOffsets(target, formatter);
	for (let minute = 0; minute <= 2 * 24 * 60; minute++) {
		const adjusted = new Date(target.getTime());
		adjusted.setUTCMinutes(adjusted.getUTCMinutes() + minute);
		const desired = dateWallTime(adjusted);
		const candidates = offsets
			.map((offset) => new Date(adjusted.getTime() - offset))
			.filter((candidate) => sameWallTime(localTime(candidate, formatter), desired))
			.sort((left, right) => left.getTime() - right.getTime());
		if (candidates.length > 0) return candidates[0]!;
	}
	throw new RangeError("Could not resolve the calendar occurrence in the requested time zone.");
}

function timeZoneOffsets(target: Date, formatter: Intl.DateTimeFormat): number[] {
	const offsets = new Set<number>();
	for (let hours = -48; hours <= 48; hours += 6) {
		const probe = new Date(target.getTime() + hours * 60 * 60 * 1_000);
		const local = wallTimeDate(localTime(probe, formatter));
		offsets.add(local.getTime() - probe.getTime());
	}
	return [...offsets];
}

function sameWallTime(left: WallTime, right: WallTime): boolean {
	return (
		left.year === right.year &&
		left.month === right.month &&
		left.day === right.day &&
		left.hour === right.hour &&
		left.minute === right.minute &&
		left.second === right.second &&
		left.millisecond === right.millisecond
	);
}
