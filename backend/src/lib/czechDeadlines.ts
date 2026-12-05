// Czech procedural and substantive deadlines, computed by code.
//
// A model miscounts dates, and a missed deadline cannot be undone, so the
// assistant never computes one itself: it calls the calculate_czech_deadline
// tool, which runs this module and returns the end date with every step and
// the provision behind it, for the lawyer to check.
//
// The rules and control cases come from the LAWOSS skill `cz-lhuty`
// (Omni-Legal-Products/lawoss-marketplace, MIT License, Copyright (c) 2026
// LAWOSS contributors), whose provisions were re-read in e-Sbírka on
// 22 October 2026. See CREDITS.md.
//
// Scope: periods counted in days, weeks, months or years under the civil
// rule (§ 57 o. s. ř.; likewise tr. ř., s. ř. s., spr. ř.; § 605 o. z.) or
// the tax rule (§ 33 d. ř.), and the ten-day deemed delivery of a data box
// (§ 17 odst. 4 zák. č. 300/2008 Sb.) or postal deposit (§ 49 odst. 4
// o. s. ř.). Periods in hours, limitation (§ 609 a násl. o. z.), execution,
// special court proceedings and ineffective service are out of scope.
//
// The adapted rules and control cases are used under this notice:
//
//   MIT License
//
//   Copyright (c) 2026 LAWOSS contributors
//
//   Permission is hereby granted, free of charge, to any person obtaining a
//   copy of this software and associated documentation files (the
//   "Software"), to deal in the Software without restriction, including
//   without limitation the rights to use, copy, modify, merge, publish,
//   distribute, sublicense, and/or sell copies of the Software, and to permit
//   persons to whom the Software is furnished to do so, subject to the
//   following conditions:
//
//   The above copyright notice and this permission notice shall be included
//   in all copies or substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
//   OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
//   MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
//   NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
//   DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
//   OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
//   USE OR OTHER DEALINGS IN THE SOFTWARE.

const DAY_MS = 86_400_000;

export type DeadlineUnit = "days" | "weeks" | "months" | "years";

/** civil: § 57 o. s. ř. and the codes that count the same way; tax: § 33 d. ř. */
export type DeadlineRegime = "civil" | "tax";

export type DeadlineStep = {
    /** What this step established, in Czech, as a lawyer would check it. */
    text: string;
    /** The date it established, YYYY-MM-DD. */
    date: string;
    /** The provision it rests on. */
    provision: string;
};

export type DeadlineResult = {
    /** The last day of the period, YYYY-MM-DD. */
    endDate: string;
    /** The same day in Czech, weekday included: "pondělí 30. 11. 2026". */
    endDateCzech: string;
    /** The day the period ran from (the deemed delivery when one applies). */
    triggerDate: string;
    steps: DeadlineStep[];
};

export class DeadlineInputError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DeadlineInputError";
    }
}

function parseDate(value: string, label: string): Date {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    const date = match && new Date(Date.UTC(+match[1], +match[2] - 1, +match[3]));
    if (
        !match ||
        !date ||
        date.getUTCFullYear() !== +match[1] ||
        date.getUTCMonth() !== +match[2] - 1 ||
        date.getUTCDate() !== +match[3]
    ) {
        throw new DeadlineInputError(`${label} must be a real date as YYYY-MM-DD.`);
    }
    return date;
}

const iso = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS);

/** Easter Sunday, Gregorian calendar (Meeus/Jones/Butcher). */
function easterSunday(year: number): Date {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const x = h + l - 7 * m + 114;
    return new Date(Date.UTC(year, Math.floor(x / 31) - 1, (x % 31) + 1));
}

const FIXED_HOLIDAYS: Array<[month: number, day: number]> = [
    [1, 1], [5, 1], [5, 8], [7, 5], [7, 6], [9, 28], [10, 28], [11, 17],
    [12, 24], [12, 25], [12, 26],
];

const holidayCache = new Map<number, ReadonlySet<string>>();

/**
 * Public holidays and other days off under § 1 and § 2 zák. č. 245/2000 Sb.
 * Good Friday is a holiday from 2016 on.
 */
export function czechHolidays(year: number): ReadonlySet<string> {
    const cached = holidayCache.get(year);
    if (cached) return cached;
    const easter = easterSunday(year);
    const days = new Set(
        FIXED_HOLIDAYS.map(([month, day]) => iso(new Date(Date.UTC(year, month - 1, day)))),
    );
    days.add(iso(addDays(easter, 1)));
    if (year >= 2016) days.add(iso(addDays(easter, -2)));
    holidayCache.set(year, days);
    return days;
}

function isWorkingDay(date: Date): boolean {
    const weekday = date.getUTCDay();
    return (
        weekday !== 0 &&
        weekday !== 6 &&
        !czechHolidays(date.getUTCFullYear()).has(iso(date))
    );
}

/** The next working day on or after `date`. */
function shiftToWorkingDay(date: Date): Date {
    let shifted = date;
    while (!isWorkingDay(shifted)) shifted = addDays(shifted, 1);
    return shifted;
}

function addMonths(date: Date, months: number): Date {
    const total = date.getUTCMonth() + months;
    const year = date.getUTCFullYear() + Math.floor(total / 12);
    const month = ((total % 12) + 12) % 12;
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay)));
}

const WEEKDAYS = ["neděle", "pondělí", "úterý", "středa", "čtvrtek", "pátek", "sobota"];

/** "pondělí 30. 11. 2026" */
export function czechDate(value: string): string {
    const date = parseDate(value, "The date");
    return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()}. ${date.getUTCMonth() + 1}. ${date.getUTCFullYear()}`;
}

const REGIME_PROVISION: Record<DeadlineRegime, string> = {
    civil: "§ 57 odst. 1 a 2 o. s. ř. (obdobně tr. ř., s. ř. s., spr. ř.; § 605 o. z.)",
    tax: "§ 33 odst. 1 a 2 d. ř.",
};

const SHIFT_PROVISION: Record<DeadlineRegime, string> = {
    civil: "§ 57 odst. 2 o. s. ř.; § 607 o. z.; § 1 a 2 zák. č. 245/2000 Sb.",
    tax: "§ 33 odst. 4 d. ř.; § 1 a 2 zák. č. 245/2000 Sb.",
};

function shiftStep(
    raw: Date,
    regime: DeadlineRegime,
    steps: DeadlineStep[],
    what: string,
): Date {
    const shifted = shiftToWorkingDay(raw);
    if (iso(shifted) !== iso(raw)) {
        steps.push({
            text: `${what} připadá na ${czechDate(iso(raw))}, den pracovního klidu; posouvá se na nejbližší pracovní den.`,
            date: iso(shifted),
            provision: SHIFT_PROVISION[regime],
        });
    }
    return shifted;
}

export type DeemedDeliveryInput = {
    /** When the document was delivered to the data box, or deposited at the post office. */
    availableOn: string;
    /** When the recipient actually logged in or collected it, if they did. */
    collectedOn?: string;
    channel: "data_box" | "post";
};

const DEEMED_PROVISION: Record<DeemedDeliveryInput["channel"], string> = {
    data_box: "§ 17 odst. 3 a 4 zák. č. 300/2008 Sb.",
    post: "§ 49 odst. 4 o. s. ř.",
};

/**
 * When a document counts as delivered: the day the recipient collected it,
 * if within the ten days, otherwise the last of those ten days, moved to the
 * next working day (NSS rozšířený senát, 4 Afs 264/2018-85, bod [86]; Plsn
 * 1/2015). Returns the steps that establish it.
 */
export function deemedDelivery(input: DeemedDeliveryInput): {
    date: string;
    steps: DeadlineStep[];
} {
    const available = parseDate(input.availableOn, "available_on");
    const lastDay = addDays(available, 10);
    const steps: DeadlineStep[] = [];
    if (input.collectedOn) {
        const collected = parseDate(input.collectedOn, "collected_on");
        if (collected < available)
            throw new DeadlineInputError("collected_on cannot be before available_on.");
        if (collected <= lastDay) {
            steps.push({
                text: `Doručeno skutečně dne ${czechDate(iso(collected))}, ${input.channel === "data_box" ? "přihlášením do datové schránky" : "vyzvednutím zásilky"} v desetidenní lhůtě.`,
                date: iso(collected),
                provision: DEEMED_PROVISION[input.channel],
            });
            return { date: iso(collected), steps };
        }
    }
    steps.push({
        text: `${input.channel === "data_box" ? "Dodáno do datové schránky" : "Připraveno k vyzvednutí"} dne ${czechDate(iso(available))}; desátý den je ${czechDate(iso(lastDay))}.`,
        date: iso(lastDay),
        provision: DEEMED_PROVISION[input.channel],
    });
    const shifted = shiftToWorkingDay(lastDay);
    if (iso(shifted) !== iso(lastDay)) {
        steps.push({
            text: "Konec desetidenní lhůty připadá na den pracovního klidu; doručení nastává nejbližší pracovní den.",
            date: iso(shifted),
            provision: "rozsudek rozšířeného senátu NSS ze dne 26. 5. 2022, č. j. 4 Afs 264/2018-85, bod [86]; stanovisko pléna NS sp. zn. Plsn 1/2015",
        });
    }
    steps.push({
        text: `Písemnost se považuje za doručenou dne ${czechDate(iso(shifted))} (fikce doručení).`,
        date: iso(shifted),
        provision: DEEMED_PROVISION[input.channel],
    });
    return { date: iso(shifted), steps };
}

export type DeadlineInput = {
    /** The day of the event the period runs from (delivery, announcement, …). */
    eventDate?: string;
    /** Instead of eventDate: the event is a delivery that may be deemed. */
    deemedDelivery?: DeemedDeliveryInput;
    count: number;
    unit: DeadlineUnit;
    regime?: DeadlineRegime;
};

const UNIT_LABEL: Record<DeadlineUnit, [one: string, few: string, many: string]> = {
    days: ["den", "dny", "dní"],
    weeks: ["týden", "týdny", "týdnů"],
    months: ["měsíc", "měsíce", "měsíců"],
    years: ["rok", "roky", "let"],
};

function countLabel(count: number, unit: DeadlineUnit): string {
    const [one, few, many] = UNIT_LABEL[unit];
    return `${count} ${count === 1 ? one : count >= 2 && count <= 4 ? few : many}`;
}

/** The last day of a period, with each step and its provision. */
export function calculateCzechDeadline(input: DeadlineInput): DeadlineResult {
    const regime = input.regime ?? "civil";
    if (regime !== "civil" && regime !== "tax")
        throw new DeadlineInputError('regime must be "civil" or "tax".');
    if (!Number.isInteger(input.count) || input.count < 0 || input.count > 3650)
        throw new DeadlineInputError("count must be a whole number from 0 to 3650.");
    if (!(input.unit in UNIT_LABEL))
        throw new DeadlineInputError('unit must be "days", "weeks", "months" or "years".');
    if (!input.eventDate === !input.deemedDelivery)
        throw new DeadlineInputError(
            "Give either event_date or deemed_delivery, not both and not neither.",
        );

    const steps: DeadlineStep[] = [];
    let trigger: string;
    if (input.deemedDelivery) {
        const delivered = deemedDelivery(input.deemedDelivery);
        steps.push(...delivered.steps);
        trigger = delivered.date;
    } else {
        trigger = iso(parseDate(input.eventDate as string, "event_date"));
        steps.push({
            text: `Rozhodná událost nastala dne ${czechDate(trigger)}; ten den se do lhůty nezapočítává.`,
            date: trigger,
            provision: REGIME_PROVISION[regime],
        });
    }
    const start = parseDate(trigger, "The trigger date");

    let raw: Date;
    if (input.unit === "days") {
        raw = addDays(start, input.count);
        steps.push({
            text: `Lhůta ${countLabel(input.count, "days")} uplyne dnem ${czechDate(iso(raw))}; svátky a dny volna uvnitř běhu se započítávají.`,
            date: iso(raw),
            provision: REGIME_PROVISION[regime],
        });
    } else {
        // Weeks, months and years end on the day with the same number as the
        // event (civil), or as the first day of the period (tax: one day
        // later); without such a day, on the month's last day.
        const anchor = regime === "tax" ? addDays(start, 1) : start;
        raw =
            input.unit === "weeks"
                ? addDays(anchor, 7 * input.count)
                : addMonths(anchor, input.unit === "months" ? input.count : 12 * input.count);
        steps.push({
            text:
                regime === "tax"
                    ? `Lhůta ${countLabel(input.count, input.unit)} běží od ${czechDate(iso(anchor))} a končí dnem, který se číslem shoduje se dnem, kdy začala běžet: ${czechDate(iso(raw))}.`
                    : `Lhůta ${countLabel(input.count, input.unit)} končí dnem, který se označením shoduje se dnem rozhodné události (jinak posledním dnem měsíce): ${czechDate(iso(raw))}.`,
            date: iso(raw),
            provision: REGIME_PROVISION[regime],
        });
    }
    const end = shiftStep(raw, regime, steps, "Konec lhůty");
    const endDate = iso(end);
    return {
        endDate,
        endDateCzech: czechDate(endDate),
        triggerDate: trigger,
        steps,
    };
}
