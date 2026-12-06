import { describe, expect, it } from "vitest";

import {
    calculateCzechDeadline,
    czechDate,
    czechHolidays,
    deemedDelivery,
    DeadlineInputError,
} from "../czechDeadlines";

const end = (input: Parameters<typeof calculateCzechDeadline>[0]) =>
    calculateCzechDeadline(input).endDate;

// The control cases of the LAWOSS skill cz-lhuty (lawoss-marketplace, MIT),
// each a rule a hand count gets wrong.
type ControlCase = [Parameters<typeof calculateCzechDeadline>[0], string, string];

describe("control cases", () => {
    it.each<ControlCase>([
        [{ eventDate: "2026-12-15", count: 15, unit: "days" as const }, "2026-12-30", "holidays inside the period count"],
        [{ eventDate: "2026-04-30", count: 1, unit: "days" as const }, "2026-05-04", "1 May and a weekend in a row"],
        [{ eventDate: "2026-03-05", count: 3, unit: "days" as const }, "2026-03-09", "tr. ř. complaint, moved off a Sunday"],
        [{ eventDate: "2026-03-31", count: 3, unit: "months" as const }, "2026-06-30", "end of month under o. s. ř."],
        [{ eventDate: "2026-03-31", count: 3, unit: "months" as const, regime: "tax" as const }, "2026-07-01", "tax code, one day later"],
        [{ eventDate: "2026-03-02", count: 2, unit: "months" as const }, "2026-05-04", "claim filing, moved off a Saturday"],
        [{ eventDate: "2026-11-13", count: 15, unit: "days" as const }, "2026-11-30", "Friday delivery ends Monday, not 1 December"],
    ])("%j ends on %s (%s)", (input, expected, _rule) => {
        expect(end(input)).toBe(expected);
    });

    it.each([
        ["2026-04-23", "storage period ends on a Sunday"],
        ["2026-04-21", "storage period ends on 1 May"],
    ])("deemed delivery from %s, then 15 days, ends 19 May (%s)", (availableOn) => {
        expect(
            end({
                deemedDelivery: { availableOn, channel: "data_box" },
                count: 15,
                unit: "days",
            }),
        ).toBe("2026-05-19");
    });
});

describe("czechHolidays", () => {
    it("knows Easter and Good Friday from 2016 on", () => {
        expect(czechHolidays(2026).has("2026-04-03")).toBe(true); // Good Friday
        expect(czechHolidays(2026).has("2026-04-06")).toBe(true); // Easter Monday
        expect(czechHolidays(2015).has("2015-04-03")).toBe(false);
        expect(czechHolidays(2015).has("2015-04-06")).toBe(true);
    });
});

describe("deemedDelivery", () => {
    it("is the day of collection when the recipient logs in within ten days", () => {
        expect(
            deemedDelivery({
                availableOn: "2026-11-02",
                collectedOn: "2026-11-05",
                channel: "data_box",
            }).date,
        ).toBe("2026-11-05");
    });

    it("is the tenth day when the recipient logs in later", () => {
        expect(
            deemedDelivery({
                availableOn: "2026-11-02",
                collectedOn: "2026-11-20",
                channel: "data_box",
            }).date,
        ).toBe("2026-11-12");
    });

    it("names the NSS ruling when the tenth day is moved", () => {
        const result = deemedDelivery({ availableOn: "2026-04-23", channel: "post" });
        expect(result.date).toBe("2026-05-04");
        expect(result.steps.map((step) => step.provision).join(" ")).toContain(
            "4 Afs 264/2018-85",
        );
    });
});

describe("calculateCzechDeadline", () => {
    it("explains each step with its provision", () => {
        const result = calculateCzechDeadline({
            eventDate: "2026-11-13",
            count: 15,
            unit: "days",
        });
        expect(result.endDateCzech).toBe("pondělí 30. 11. 2026");
        expect(result.steps).toEqual([
            expect.objectContaining({ date: "2026-11-13", provision: expect.stringContaining("§ 57") }),
            expect.objectContaining({ date: "2026-11-28" }),
            expect.objectContaining({ date: "2026-11-30", provision: expect.stringContaining("245/2000") }),
        ]);
    });

    it("uses the plural forms a Czech reader expects", () => {
        const text = (count: number) =>
            calculateCzechDeadline({ eventDate: "2026-01-05", count, unit: "months" })
                .steps[1].text;
        expect(text(1)).toContain("Lhůta 1 měsíc ");
        expect(text(3)).toContain("Lhůta 3 měsíce ");
        expect(text(6)).toContain("Lhůta 6 měsíců ");
    });

    it.each([
        [{ eventDate: "2026-02-30", count: 1, unit: "days" as const }],
        [{ eventDate: "2026-02-01", count: -1, unit: "days" as const }],
        [{ eventDate: "2026-02-01", count: 1.5, unit: "days" as const }],
        [{ count: 1, unit: "days" as const }],
        [{
            eventDate: "2026-02-01",
            deemedDelivery: { availableOn: "2026-02-01", channel: "post" as const },
            count: 1,
            unit: "days" as const,
        }],
    ])("refuses %j", (input) => {
        expect(() => calculateCzechDeadline(input)).toThrow(DeadlineInputError);
    });

    it("formats a date in Czech with its weekday", () => {
        expect(czechDate("2026-12-24")).toBe("čtvrtek 24. 12. 2026");
    });
});
