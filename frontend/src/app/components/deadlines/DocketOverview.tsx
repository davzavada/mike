"use client";

import { useMemo } from "react";
import { Flag, Plus, Scale } from "lucide-react";
import { PillButtonUI } from "@mike/ui";
import { PageHeader } from "@/app/components/shared/PageHeader";
import { EmptyState } from "@/app/components/ui/empty-state";
import { useDocket } from "@/app/lib/docketStore";
import { CourtCaseList, DeadlineList, RowSkeletons } from "./DocketLists";
import { LoadFailed } from "./ProjectDocketCards";
import { useDocketDialogs } from "./useDocketDialogs";

/**
 * The Deadlines page: every open deadline and every followed court case of
 * the workspace's projects, the most pressing first.
 */
export function DocketOverview() {
    const docket = useDocket();
    const deadlines = docket.deadlines ?? [];
    // What has news comes first; otherwise the order they were connected in.
    const courtCases = useMemo(() => {
        const rows = docket.courtCases ?? [];
        const withNews = new Set(rows.filter((row) => row.new_count > 0).map((row) => row.id));
        return [...rows].sort(
            (a, b) => Number(withNews.has(b.id)) - Number(withNews.has(a.id)),
        );
    }, [docket.courtCases]);
    const dialogs = useDocketDialogs(null, courtCases);
    const loading = docket.deadlines === null && docket.loading;
    const failed = docket.failed && docket.deadlines === null;

    return (
        <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
            <PageHeader
                shrink
                breadcrumbs={[{ label: "Deadlines" }]}
                actionGroups={[
                    [
                        {
                            icon: <Scale className="h-3.5 w-3.5" />,
                            label: "Connect court case",
                            onClick: dialogs.connectCourtCase,
                        },
                        {
                            icon: <Plus className="h-3.5 w-3.5" />,
                            label: "Add deadline",
                            onClick: dialogs.addDeadline,
                        },
                    ],
                ]}
            />
            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 pt-4 md:px-6">
                <div className="mx-auto grid w-full max-w-5xl gap-8 lg:grid-cols-2">
                    <section aria-label="Deadlines" className="min-w-0">
                        <h2 className="mb-2 px-2 text-[11px] font-medium uppercase tracking-wide text-gray-500">
                            Deadlines
                        </h2>
                        {loading ? (
                            <RowSkeletons />
                        ) : failed ? (
                            <LoadFailed onRetry={docket.reload} />
                        ) : deadlines.length === 0 ? (
                            <EmptyState
                                className="px-2 py-4"
                                icon={<Flag />}
                                title="No open deadlines"
                                description="Add a deadline to a project or a folder and it is flagged as its day comes closer."
                                action={
                                    <PillButtonUI tone="black" size="normal" onClick={dialogs.addDeadline}>
                                        Add deadline
                                    </PillButtonUI>
                                }
                            />
                        ) : (
                            <DeadlineList
                                deadlines={deadlines}
                                showProject
                                completing={dialogs.completing}
                                onOpen={dialogs.openDeadline}
                                onComplete={dialogs.complete}
                            />
                        )}
                    </section>
                    <section aria-label="Court proceedings" className="min-w-0">
                        <h2 className="mb-2 px-2 text-[11px] font-medium uppercase tracking-wide text-gray-500">
                            Court proceedings
                        </h2>
                        {loading ? (
                            <RowSkeletons />
                        ) : failed ? (
                            <LoadFailed onRetry={docket.reload} />
                        ) : courtCases.length === 0 ? (
                            <EmptyState
                                className="px-2 py-4"
                                icon={<Scale />}
                                title="No court case connected"
                                description="Connect a case by its number and court. It is read from infoSoud every morning and what is new is shown here."
                                action={
                                    <PillButtonUI tone="black" size="normal" onClick={dialogs.connectCourtCase}>
                                        Connect court case
                                    </PillButtonUI>
                                }
                            />
                        ) : (
                            <CourtCaseList
                                courtCases={courtCases}
                                showProject
                                onOpen={dialogs.openCourtCase}
                            />
                        )}
                    </section>
                </div>
            </div>
            {dialogs.dialogs}
        </div>
    );
}
