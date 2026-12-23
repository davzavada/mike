import { afterEach, describe, expect, it } from "vitest";
import { setDefaultLocale } from "./i18n/localeDefaults";
import { formatRelativeDate } from "./relativeDate";

const NOW = Date.parse("2026-12-23T12:00:00Z");

afterEach(() => setDefaultLocale(null));

describe("formatRelativeDate", () => {
    it.each([
        ["2026-12-23T12:00:05Z", "now"],
        ["2026-12-23T11:55:00Z", "5 minutes ago"],
        ["2026-12-23T09:00:00Z", "3 hours ago"],
        ["2026-12-22T11:00:00Z", "yesterday"],
        ["2026-12-19T12:00:00Z", "4 days ago"],
        ["2026-11-25T12:00:00Z", "4 weeks ago"],
        ["2026-09-23T12:00:00Z", "3 months ago"],
        ["2024-12-01T12:00:00Z", "2 years ago"],
    ])("reads %s as %s", (iso, expected) => {
        setDefaultLocale("en");
        expect(formatRelativeDate(iso, NOW)).toBe(expected);
    });

    it("follows the interface language", () => {
        setDefaultLocale("cs");
        expect(formatRelativeDate("2026-11-25T12:00:00Z", NOW)).toBe(
            "před 4 týdny",
        );
    });

    it("shows nothing for a date it cannot read", () => {
        expect(formatRelativeDate("not a date", NOW)).toBe("");
    });
});
