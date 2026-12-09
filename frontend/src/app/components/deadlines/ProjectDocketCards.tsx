"use client";

import { useMemo, type ReactNode } from "react";
import { Plus } from "lucide-react";
import type { Project } from "@/app/components/shared/types";
import { LIQUID_SUBTLE_PANEL_SURFACE_CLASS } from "@/app/components/ui/liquid-surface";
import { useDocket } from "@/app/lib/docketStore";
import { cn } from "@/app/lib/utils";
import { CourtCaseList, DeadlineList, RowSkeletons } from "./DocketLists";
import { useDocketDialogs } from "./useDocketDialogs";

function CardHeading({ children, action }: { children: ReactNode; action?: ReactNode }) {
    return (
        <div className="flex h-8 items-center justify-between px-2">
            <h2 className="text-[11px] font-medium uppercase tracking-wide text-gray-500">
                {children}
            </h2>
            {action}
        </div>
    );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-label={label}
            title={label}
            className="rounded p-1 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
            <Plus className="h-3 w-3" />
        </button>
    );
}

/**
 * A project's deadlines and the court cases it follows, as two cards on its
 * start page beside the recent files and chats.
 */
export function ProjectDocketCards({ project }: { project: Project | null }) {
    const docket = useDocket();
    const projectId = project?.id;
    const deadlines = useMemo(
        () => (docket.deadlines ?? []).filter((row) => row.project_id === projectId),
        [docket.deadlines, projectId],
    );
    const courtCases = useMemo(
        () => (docket.courtCases ?? []).filter((row) => row.project_id === projectId),
        [docket.courtCases, projectId],
    );
    const dialogs = useDocketDialogs(
        project ? { id: project.id, name: project.name, folders: project.folders ?? [] } : null,
        courtCases,
    );
    const canEdit = !!project && project.access_role !== "viewer";
    const loading = !project || (docket.deadlines === null && docket.loading);

    return (
        <>
            <section
                aria-label="Deadlines"
                className={cn("flex min-w-0 flex-col p-2", LIQUID_SUBTLE_PANEL_SURFACE_CLASS)}
            >
                <CardHeading
                    action={
                        canEdit && <AddButton label="Add deadline" onClick={dialogs.addDeadline} />
                    }
                >
                    Deadlines
                </CardHeading>
                <div className="max-h-80 overflow-y-auto">
                    {loading ? (
                        <RowSkeletons />
                    ) : docket.failed && docket.deadlines === null ? (
                        <LoadFailed onRetry={docket.reload} />
                    ) : deadlines.length === 0 ? (
                        <p className="px-2 py-3 text-xs text-gray-400">No open deadlines</p>
                    ) : (
                        <DeadlineList
                            deadlines={deadlines}
                            completing={dialogs.completing}
                            onOpen={dialogs.openDeadline}
                            onComplete={dialogs.complete}
                        />
                    )}
                </div>
            </section>

            <section
                aria-label="Court proceedings"
                className={cn("flex min-w-0 flex-col p-2", LIQUID_SUBTLE_PANEL_SURFACE_CLASS)}
            >
                <CardHeading
                    action={
                        canEdit && (
                            <AddButton label="Connect court case" onClick={dialogs.connectCourtCase} />
                        )
                    }
                >
                    Court proceedings
                </CardHeading>
                <div className="max-h-80 overflow-y-auto">
                    {loading ? (
                        <RowSkeletons />
                    ) : docket.failed && docket.courtCases === null ? (
                        <LoadFailed onRetry={docket.reload} />
                    ) : courtCases.length === 0 ? (
                        <p className="px-2 py-3 text-xs text-gray-400">
                            No court case connected. Connect one to follow it in infoSoud.
                        </p>
                    ) : (
                        <CourtCaseList courtCases={courtCases} onOpen={dialogs.openCourtCase} />
                    )}
                </div>
            </section>
            {dialogs.dialogs}
        </>
    );
}

export function LoadFailed({ onRetry }: { onRetry: () => void }) {
    return (
        <p className="flex flex-wrap items-center gap-x-2 px-2 py-3 text-xs text-gray-500">
            <span role="alert">Could not load</span>
            <button
                type="button"
                onClick={onRetry}
                className="rounded font-medium text-gray-700 hover:text-gray-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                Retry
            </button>
        </p>
    );
}
