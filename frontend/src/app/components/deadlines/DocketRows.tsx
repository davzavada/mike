"use client";

import { Gavel, Scale } from "lucide-react";
import type { CourtCase, Deadline } from "@/app/components/shared/types";
import {
    URGENCY_TEXT_CLASS,
    daysUntil,
    deadlineUrgency,
    formatDay,
    localDay,
} from "@/app/lib/deadlineUrgency";
import { cn } from "@/app/lib/utils";

const ROW_CLASS =
    "flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-gray-100/80";
const ROW_BUTTON_CLASS =
    "min-w-0 flex-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** "Today", "In 5 days", "Overdue by 2 days". */
export function DueWording({ days }: { days: number }) {
    if (days === 0) return <>Today</>;
    if (days === 1) return <>Tomorrow</>;
    if (days > 1) return <>{`In ${days} days`}</>;
    if (days === -1) return <>Overdue since yesterday</>;
    return <>{`Overdue by ${-days} days`}</>;
}

/** The parts of a row's second line, each on its own so that none is cut for another. */
function Meta({ parts }: { parts: (string | null | undefined)[] }) {
    const shown = parts.filter((part): part is string => !!part);
    if (shown.length === 0) return null;
    return (
        <span className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-gray-400">
            {shown.map((part, index) => (
                <span key={index} className="min-w-0 [overflow-wrap:anywhere]">
                    {part}
                </span>
            ))}
        </span>
    );
}

export function DeadlineRow({
    deadline,
    showProject = false,
    busy = false,
    onOpen,
    onComplete,
}: {
    deadline: Deadline;
    /** Name the project, where the list spans several. */
    showProject?: boolean;
    busy?: boolean;
    onOpen: (deadline: Deadline) => void;
    onComplete: (deadline: Deadline) => void;
}) {
    const days = daysUntil(deadline.due_on, localDay());
    const urgency = deadlineUrgency(days);
    return (
        <li className={ROW_CLASS}>
            <input
                type="checkbox"
                checked={false}
                disabled={busy || !deadline.can_edit}
                onChange={() => onComplete(deadline)}
                aria-label={`Mark “${deadline.title}” as done`}
                title="Mark as done"
                className="mt-[3px] h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-gray-300 accent-black disabled:cursor-not-allowed"
            />
            <button type="button" className={ROW_BUTTON_CLASS} onClick={() => onOpen(deadline)}>
                <span className="flex min-w-0 items-start gap-1.5 text-xs text-gray-900">
                    {deadline.kind === "hearing" && (
                        <Gavel aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0 text-gray-400" />
                    )}
                    <span className="min-w-0 [overflow-wrap:anywhere]">{deadline.title}</span>
                </span>
                <Meta
                    parts={[
                        showProject ? deadline.project_name : null,
                        deadline.folder_name,
                        deadline.note,
                    ]}
                />
            </button>
            <span className="shrink-0 text-right">
                <span className="block text-xs tabular-nums text-gray-900">
                    {formatDay(deadline.due_on)}
                    {deadline.due_time && (
                        <span className="text-gray-500"> {deadline.due_time}</span>
                    )}
                </span>
                <span
                    data-urgency={urgency}
                    className={cn("block text-[11px]", URGENCY_TEXT_CLASS[urgency])}
                >
                    <DueWording days={days} />
                </span>
            </span>
        </li>
    );
}

/** What the row says under the case number: where the case stands. */
function CaseStanding({ courtCase }: { courtCase: CourtCase }) {
    if (courtCase.last_error === "not_found")
        return <span className="text-amber-700">infoSoud no longer has this case</span>;
    if (!courtCase.last_checked_at)
        return <span>Waiting for the first read</span>;
    const latest = courtCase.events[0];
    if (!latest) return <span>No events yet</span>;
    return (
        <>
            <span className="min-w-0 [overflow-wrap:anywhere]">{latest.label}</span>
            <span className="tabular-nums">{formatDay(latest.date)}</span>
        </>
    );
}

export function CourtCaseRow({
    courtCase,
    showProject = false,
    onOpen,
}: {
    courtCase: CourtCase;
    showProject?: boolean;
    onOpen: (courtCase: CourtCase) => void;
}) {
    return (
        <li className={ROW_CLASS}>
            <Scale aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />
            <button type="button" className={ROW_BUTTON_CLASS} onClick={() => onOpen(courtCase)}>
                <span className="flex min-w-0 flex-wrap gap-x-2 text-xs text-gray-900">
                    <span className="font-medium">{courtCase.case_number}</span>
                    <span className="min-w-0 text-gray-600 [overflow-wrap:anywhere]">
                        {courtCase.court_name}
                    </span>
                </span>
                <span className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-gray-500">
                    <CaseStanding courtCase={courtCase} />
                </span>
                <Meta parts={[showProject ? courtCase.project_name : null, courtCase.folder_name]} />
            </button>
            <span className="shrink-0 text-right text-[11px]">
                {courtCase.new_count > 0 && (
                    <span className="block font-medium text-blue-700">
                        {`${courtCase.new_count} new`}
                    </span>
                )}
                {courtCase.next_hearing && (
                    <span className="block text-gray-500">
                        <span>Hearing</span>{" "}
                        <span className="tabular-nums">
                            {formatDay(courtCase.next_hearing.date)}
                        </span>
                    </span>
                )}
            </span>
        </li>
    );
}
