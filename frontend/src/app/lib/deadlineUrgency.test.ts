import { describe, expect, it } from "vitest";
import type { Deadline } from "@/app/components/shared/types";
import {
    daysUntil,
    deadlineUrgency,
    formatDay,
    localDay,
    nextDeadline,
} from "./deadlineUrgency";

const deadline = (overrides: Partial<Deadline>): Deadline => ({
    id: "d1",
    project_id: "p1",
    project_name: "Project",
    folder_id: null,
    folder_name: null,
    kind: "deadline",
    title: "Odvolání",
    due_on: "2026-12-20",
    due_time: null,
    note: null,
    completed_at: null,
    court_case_id: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    can_edit: true,
    ...overrides,
});

describe("deadline urgency", () => {
    it("counts calendar days, across a month and a clock change", () => {
        expect(daysUntil("2026-12-09", "2026-12-09")).toBe(0);
        expect(daysUntil("2027-01-02", "2026-12-30")).toBe(3);
        expect(daysUntil("2026-03-30", "2026-03-28")).toBe(2);
        expect(daysUntil("2026-12-01", "2026-12-09")).toBe(-8);
    });

    it("names how close a deadline is", () => {
        expect(deadlineUrgency(-1)).toBe("overdue");
        expect(deadlineUrgency(0)).toBe("today");
        expect(deadlineUrgency(3)).toBe("soon");
        expect(deadlineUrgency(4)).toBe("near");
        expect(deadlineUrgency(7)).toBe("near");
        expect(deadlineUrgency(8)).toBe("later");
    });

    it("writes the local day", () => {
        expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
        expect(formatDay("2026-12-20")).toBe(
            new Date(2026, 11, 20).toLocaleDateString(undefined, {
                day: "numeric",
                month: "numeric",
                year: "numeric",
            }),
        );
    });

    it("finds the open deadline that comes first", () => {
        expect(nextDeadline([])).toBeNull();
        expect(
            nextDeadline([
                deadline({ id: "a", due_on: "2026-12-20" }),
                deadline({ id: "b", due_on: "2026-12-10", completed_at: "2026-12-09T10:00:00Z" }),
                deadline({ id: "c", due_on: "2026-12-15", due_time: "10:00" }),
                deadline({ id: "d", due_on: "2026-12-15" }),
            ])?.id,
        ).toBe("d");
    });
});
