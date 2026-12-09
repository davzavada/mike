"use client";

import { Flag } from "lucide-react";
import type { CourtCase, Deadline } from "@/app/components/shared/types";
import {
    URGENCY_TEXT_CLASS,
    daysUntil,
    deadlineUrgency,
    formatDay,
    localDay,
    nextDeadline,
} from "@/app/lib/deadlineUrgency";
import { cn } from "@/app/lib/utils";

/**
 * The mark beside a project or a folder: a flag coloured by how close its
 * next open deadline is, and a dot when a court case of it has something the
 * reader has not looked at. Renders nothing when there is neither.
 */
export function DeadlineFlag({
    deadlines,
    courtCases,
    className,
}: {
    deadlines: readonly Deadline[];
    courtCases: readonly CourtCase[];
    className?: string;
}) {
    const next = nextDeadline(deadlines);
    const news = courtCases.reduce((sum, courtCase) => sum + courtCase.new_count, 0);
    if (!next && news === 0) return null;
    const urgency = next ? deadlineUrgency(daysUntil(next.due_on, localDay())) : null;
    const day = next ? formatDay(next.due_on) : "";

    return (
        <span className={cn("inline-flex shrink-0 items-center gap-1", className)}>
            {next && urgency && (
                <span
                    role="img"
                    aria-label={`Next deadline: ${day}`}
                    title={`Next deadline: ${day}`}
                    data-urgency={urgency}
                    className={cn("inline-flex", URGENCY_TEXT_CLASS[urgency])}
                >
                    <Flag
                        aria-hidden="true"
                        className="h-3 w-3"
                        fill={urgency === "later" ? "none" : "currentColor"}
                    />
                </span>
            )}
            {news > 0 && (
                <span
                    role="img"
                    aria-label="New in court proceedings"
                    title="New in court proceedings"
                    className="h-1.5 w-1.5 rounded-full bg-blue-600"
                />
            )}
        </span>
    );
}
