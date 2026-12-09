// How close a deadline is, for the flag and the wording next to its date.
// Dates are calendar days ('YYYY-MM-DD') and are compared as such: a
// deadline is "today" all day, whatever the hour.

import type { Deadline } from "@/app/components/shared/types";

export type DeadlineUrgency = "overdue" | "today" | "soon" | "near" | "later";

/** Up to this many days ahead a deadline is "soon" (red). */
export const SOON_DAYS = 3;
/** Up to this many days ahead a deadline is "near" (amber). */
export const NEAR_DAYS = 7;

/** The local calendar day as 'YYYY-MM-DD'. */
export function localDay(now: Date = new Date()): string {
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${now.getFullYear()}-${month}-${day}`;
}

/** Whole days from `today` to `dueOn`; negative once the day has passed. */
export function daysUntil(dueOn: string, today: string): number {
    const from = Date.parse(`${today}T00:00:00Z`);
    const to = Date.parse(`${dueOn}T00:00:00Z`);
    return Math.round((to - from) / 86_400_000);
}

export function deadlineUrgency(days: number): DeadlineUrgency {
    if (days < 0) return "overdue";
    if (days === 0) return "today";
    if (days <= SOON_DAYS) return "soon";
    if (days <= NEAR_DAYS) return "near";
    return "later";
}

/** Text colour for each urgency; the wording beside it says the same. */
export const URGENCY_TEXT_CLASS: Record<DeadlineUrgency, string> = {
    overdue: "text-red-600",
    today: "text-red-600",
    soon: "text-red-600",
    near: "text-amber-600",
    later: "text-gray-500",
};

/** 'YYYY-MM-DD' as the reader's locale writes a date. */
export function formatDay(day: string): string {
    return new Date(`${day}T00:00:00`).toLocaleDateString(undefined, {
        day: "numeric",
        month: "numeric",
        year: "numeric",
    });
}

/** The open deadline that comes first, or null when there is none. */
export function nextDeadline(deadlines: readonly Deadline[]): Deadline | null {
    let next: Deadline | null = null;
    for (const deadline of deadlines) {
        if (deadline.completed_at) continue;
        if (
            !next ||
            deadline.due_on < next.due_on ||
            (deadline.due_on === next.due_on &&
                (deadline.due_time ?? "") < (next.due_time ?? ""))
        )
            next = deadline;
    }
    return next;
}
