"use client";

import type { CourtCase, Deadline } from "@/app/components/shared/types";
import { CourtCaseRow, DeadlineRow } from "./DocketRows";

/** Court cases with the one each was followed from first, its appeals after it. */
export function orderCourtCases(courtCases: readonly CourtCase[]): CourtCase[] {
    const ids = new Set(courtCases.map((courtCase) => courtCase.id));
    const children = new Map<string, CourtCase[]>();
    const roots: CourtCase[] = [];
    for (const courtCase of courtCases) {
        const parent = courtCase.parent_case_id;
        if (parent && ids.has(parent)) {
            children.set(parent, [...(children.get(parent) ?? []), courtCase]);
        } else roots.push(courtCase);
    }
    const ordered: CourtCase[] = [];
    const visit = (courtCase: CourtCase) => {
        ordered.push(courtCase);
        for (const child of children.get(courtCase.id) ?? []) visit(child);
    };
    roots.forEach(visit);
    return ordered;
}

export function DeadlineList({
    deadlines,
    showProject,
    completing,
    onOpen,
    onComplete,
}: {
    deadlines: readonly Deadline[];
    showProject?: boolean;
    completing: ReadonlySet<string>;
    onOpen: (deadline: Deadline) => void;
    onComplete: (deadline: Deadline) => void;
}) {
    return (
        <ul className="flex flex-col">
            {deadlines.map((deadline) => (
                <DeadlineRow
                    key={deadline.id}
                    deadline={deadline}
                    showProject={showProject}
                    busy={completing.has(deadline.id)}
                    onOpen={onOpen}
                    onComplete={onComplete}
                />
            ))}
        </ul>
    );
}

export function CourtCaseList({
    courtCases,
    showProject,
    onOpen,
}: {
    courtCases: readonly CourtCase[];
    showProject?: boolean;
    onOpen: (courtCase: CourtCase) => void;
}) {
    return (
        <ul className="flex flex-col">
            {orderCourtCases(courtCases).map((courtCase) => (
                <CourtCaseRow
                    key={courtCase.id}
                    courtCase={courtCase}
                    showProject={showProject}
                    onOpen={onOpen}
                />
            ))}
        </ul>
    );
}

export function RowSkeletons() {
    return (
        <div className="space-y-2 px-2 py-2" aria-hidden="true">
            {[0, 1, 2].map((i) => (
                <div key={i} className="h-3 w-3/4 animate-pulse rounded bg-gray-200" />
            ))}
        </div>
    );
}
