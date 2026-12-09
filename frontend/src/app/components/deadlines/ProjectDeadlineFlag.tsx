"use client";

import { useMemo } from "react";
import { DeadlineFlag } from "@/app/components/deadlines/DeadlineFlag";
import { useDocket } from "@/app/lib/docketStore";

/**
 * The flag of one project, or of one folder of it, read from the shared
 * lists. A folder shows only what is filed under it; a project shows
 * everything in it.
 */
export function ProjectDeadlineFlag({
    projectId,
    folderId,
    className,
}: {
    projectId: string;
    folderId?: string;
    className?: string;
}) {
    const { deadlines, courtCases } = useDocket();
    const mine = useMemo(() => {
        const within = (item: { project_id: string; folder_id: string | null }) =>
            item.project_id === projectId &&
            (folderId === undefined || item.folder_id === folderId);
        return {
            deadlines: (deadlines ?? []).filter(within),
            courtCases: (courtCases ?? []).filter(within),
        };
    }, [deadlines, courtCases, projectId, folderId]);
    return (
        <DeadlineFlag
            deadlines={mine.deadlines}
            courtCases={mine.courtCases}
            className={className}
        />
    );
}
