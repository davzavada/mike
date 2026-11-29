import { afterEach, describe, expect, it } from "vitest";
import { setDefaultLocale } from "./localeDefaults";

// 28 November 2026, 14:05 local time.
const DAY = new Date(2026, 10, 28, 14, 5);
const LONG = { day: "numeric", month: "long", year: "numeric" } as const;

afterEach(() => setDefaultLocale(null));

describe("default locale", () => {
    it("formats a date that names no locale in the chosen language", () => {
        setDefaultLocale("cs");
        expect(DAY.toLocaleDateString(undefined, LONG)).toBe(
            "28. listopadu 2026",
        );
        expect(DAY.toLocaleDateString()).toBe("28. 11. 2026");
        expect(DAY.toLocaleTimeString(undefined, { timeStyle: "short" })).toBe(
            "14:05",
        );
        expect(DAY.toLocaleString(undefined, { dateStyle: "medium" })).toBe(
            "28. 11. 2026",
        );
    });

    it("formats a number that names no locale in the chosen language", () => {
        setDefaultLocale("cs");
        // Czech groups thousands with a no-break space and uses a comma.
        expect((1234.5).toLocaleString()).toBe("1 234,5");
        expect(
            new Intl.NumberFormat(undefined, { notation: "compact" }).format(
                1200,
            ),
        ).toBe("1,2 tis.");
    });

    it("leaves a call that names its locale alone", () => {
        setDefaultLocale("cs");
        expect(DAY.toLocaleDateString("en-US", LONG)).toBe("November 28, 2026");
        expect((1234.5).toLocaleString("en-US")).toBe("1,234.5");
        expect(
            new Intl.NumberFormat("en-US", {
                style: "currency",
                currency: "USD",
            }).format(2),
        ).toBe("$2.00");
    });

    it("keeps the formatters usable as before", () => {
        setDefaultLocale("cs");
        // Called without `new`, as the time zone is read.
        const format = Intl.DateTimeFormat();
        expect(format.resolvedOptions().locale).toBe("cs");
        expect(format.resolvedOptions().timeZone).toBeTruthy();
        expect(new Intl.DateTimeFormat()).toBeInstanceOf(Intl.DateTimeFormat);
        expect(new Intl.NumberFormat()).toBeInstanceOf(Intl.NumberFormat);
        expect(Intl.DateTimeFormat.supportedLocalesOf(["cs"])).toEqual(["cs"]);
    });

    it("gives the browser's locale back, also after a change of language", () => {
        const before = DAY.toLocaleDateString(undefined, LONG);
        const toLocaleDateString = Date.prototype.toLocaleDateString;
        const DateTimeFormat = Intl.DateTimeFormat;

        setDefaultLocale("cs");
        setDefaultLocale("de");
        expect(DAY.toLocaleDateString(undefined, LONG)).toBe(
            "28. November 2026",
        );
        setDefaultLocale(null);

        expect(DAY.toLocaleDateString(undefined, LONG)).toBe(before);
        expect(Date.prototype.toLocaleDateString).toBe(toLocaleDateString);
        expect(Intl.DateTimeFormat).toBe(DateTimeFormat);
    });
});
