const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Each unit is used up to the length of the next one.
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 365 * DAY],
    ["month", 30 * DAY],
    ["week", 7 * DAY],
    ["day", DAY],
    ["hour", HOUR],
    ["minute", MINUTE],
];

/** "4 weeks ago", "yesterday"; an empty string for a date that cannot be read. */
export function formatRelativeDate(iso: string, now = Date.now()): string {
    const time = new Date(iso).getTime();
    if (Number.isNaN(time)) return "";
    // A server clock slightly ahead must not read "in 3 seconds".
    const seconds = Math.max(0, (now - time) / 1000);
    const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
    for (const [unit, length] of UNITS) {
        if (seconds >= length) {
            return format.format(-Math.floor(seconds / length), unit);
        }
    }
    return format.format(0, "second");
}
