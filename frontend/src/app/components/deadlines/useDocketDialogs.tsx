"use client";

import { useCallback, useState, type ReactNode } from "react";
import type { CourtCase, Deadline } from "@/app/components/shared/types";
import {
    dropDeadline,
    reloadDocket,
    storeCourtCase,
    storeDeadline,
} from "@/app/lib/docketStore";
import { updateDeadline } from "@/app/lib/mikeApi";
import { notifyError } from "@/app/lib/userFacingError";
import { useWorkspaceParam } from "@/app/contexts/WorkspaceContext";
import { ConnectCourtCaseModal } from "./ConnectCourtCaseModal";
import { CourtCaseModal } from "./CourtCaseModal";
import { DeadlineModal } from "./DeadlineModal";
import type { DocketProject } from "./docketTarget";

type DeadlineDialog =
    | { mode: "new"; project: DocketProject | null; folderId: string | null }
    | { mode: "edit"; deadline: Deadline };

/**
 * The dialogs of a list of deadlines and court cases, and what opening,
 * saving and completing do to the shared lists. `project` is the project the
 * list belongs to; without it (the Deadlines page) a new entry asks for one.
 */
export function useDocketDialogs(project: DocketProject | null, courtCases: readonly CourtCase[]) {
    const workspace = useWorkspaceParam();
    const [deadlineDialog, setDeadlineDialog] = useState<DeadlineDialog | null>(null);
    const [connecting, setConnecting] = useState(false);
    const [openCaseId, setOpenCaseId] = useState<string | null>(null);
    const [completing, setCompleting] = useState<ReadonlySet<string>>(new Set());
    const openCase = courtCases.find((courtCase) => courtCase.id === openCaseId) ?? null;

    const complete = useCallback(async (deadline: Deadline) => {
        setCompleting((current) => new Set(current).add(deadline.id));
        try {
            storeDeadline(await updateDeadline(deadline.id, { completed: true }));
        } catch (error: unknown) {
            notifyError(error, { action: "mark the deadline as done" });
        } finally {
            setCompleting((current) => {
                const next = new Set(current);
                next.delete(deadline.id);
                return next;
            });
        }
    }, []);

    const dialogs: ReactNode = (
        <>
            <DeadlineModal
                open={!!deadlineDialog}
                deadline={deadlineDialog?.mode === "edit" ? deadlineDialog.deadline : null}
                project={deadlineDialog?.mode === "new" ? deadlineDialog.project : project}
                folderId={deadlineDialog?.mode === "new" ? deadlineDialog.folderId : null}
                onClose={() => setDeadlineDialog(null)}
                onSaved={storeDeadline}
                onDeleted={dropDeadline}
            />
            <ConnectCourtCaseModal
                open={connecting}
                project={project}
                onClose={() => setConnecting(false)}
                onConnected={(courtCase) => {
                    storeCourtCase(courtCase);
                    // The case a higher court opened is connected with it.
                    void reloadDocket(workspace);
                    setOpenCaseId(courtCase.id);
                }}
            />
            <CourtCaseModal
                courtCase={deadlineDialog ? null : openCase}
                onClose={() => setOpenCaseId(null)}
                onChanged={(courtCase) => {
                    storeCourtCase(courtCase);
                    // A re-read may have added or moved a hearing.
                    void reloadDocket(workspace);
                }}
                onDisconnected={() => void reloadDocket(workspace)}
                onAddDeadline={(courtCase) =>
                    setDeadlineDialog({
                        mode: "new",
                        project:
                            project ?? { id: courtCase.project_id, name: courtCase.project_name },
                        folderId: courtCase.folder_id,
                    })
                }
            />
        </>
    );

    return {
        dialogs,
        completing,
        complete: (deadline: Deadline) => void complete(deadline),
        addDeadline: () => setDeadlineDialog({ mode: "new", project, folderId: null }),
        openDeadline: (deadline: Deadline) => setDeadlineDialog({ mode: "edit", deadline }),
        connectCourtCase: () => setConnecting(true),
        openCourtCase: (courtCase: CourtCase) => setOpenCaseId(courtCase.id),
    };
}
