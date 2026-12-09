// The deadlines and court cases of the active workspace, read once and shared
// by everything that shows them: the sidebar's flags, a project's start page
// and the Deadlines page. One request for each list; a change made on one
// screen is written here, so the others show it without asking again.

import { useEffect, useSyncExternalStore } from "react";
import type { CourtCase, Deadline } from "@/app/components/shared/types";
import { useWorkspaceParam } from "@/app/contexts/WorkspaceContext";
import { listCourtCases, listDeadlines } from "@/app/lib/mikeApi";

export type DocketState = {
    workspace: string | undefined;
    /** Null until the first read of this workspace has answered. */
    deadlines: Deadline[] | null;
    courtCases: CourtCase[] | null;
    loading: boolean;
    /** The last read failed; what was loaded before is kept. */
    failed: boolean;
};

const EMPTY: DocketState = {
    workspace: undefined,
    deadlines: null,
    courtCases: null,
    loading: false,
    failed: false,
};

let state: DocketState = EMPTY;
let requested = false;
let request = 0;
const listeners = new Set<() => void>();

function set(next: DocketState): void {
    state = next;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

const snapshot = () => state;
const serverSnapshot = () => EMPTY;

/** Read both lists for the workspace again. */
export async function reloadDocket(workspace: string | undefined): Promise<void> {
    const current = ++request;
    requested = true;
    const changed = state.workspace !== workspace;
    set({
        workspace,
        deadlines: changed ? null : state.deadlines,
        courtCases: changed ? null : state.courtCases,
        loading: true,
        failed: false,
    });
    try {
        const [deadlines, courtCases] = await Promise.all([
            listDeadlines({ workspace }),
            listCourtCases({ workspace }),
        ]);
        if (current !== request) return;
        set({ workspace, deadlines, courtCases, loading: false, failed: false });
    } catch {
        // The flags are an addition to the page: a failed read leaves them
        // out and is retried by whoever shows the lists themselves.
        if (current !== request) return;
        set({ ...state, loading: false, failed: true });
    }
}

/** The lists of the active workspace, loaded on first use. */
export function useDocket(): DocketState & { reload: () => void } {
    const workspace = useWorkspaceParam();
    const current = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
    useEffect(() => {
        if (!requested || state.workspace !== workspace) void reloadDocket(workspace);
    }, [workspace]);
    const matches = current.workspace === workspace;
    return {
        ...(matches ? current : { ...EMPTY, workspace, loading: true }),
        reload: () => void reloadDocket(workspace),
    };
}

const byDueDate = (a: Deadline, b: Deadline) =>
    a.due_on.localeCompare(b.due_on) ||
    (a.due_time ?? "").localeCompare(b.due_time ?? "") ||
    a.created_at.localeCompare(b.created_at);

/** Put a saved deadline into the list; a completed one leaves it. */
export function storeDeadline(deadline: Deadline): void {
    if (!state.deadlines) return;
    const rest = state.deadlines.filter((row) => row.id !== deadline.id);
    set({
        ...state,
        deadlines: deadline.completed_at ? rest : [...rest, deadline].sort(byDueDate),
    });
}

export function dropDeadline(deadlineId: string): void {
    if (!state.deadlines) return;
    set({ ...state, deadlines: state.deadlines.filter((row) => row.id !== deadlineId) });
}

/** Put a connected or re-read case into the list. */
export function storeCourtCase(courtCase: CourtCase): void {
    if (!state.courtCases) return;
    const known = state.courtCases.some((row) => row.id === courtCase.id);
    set({
        ...state,
        courtCases: known
            ? state.courtCases.map((row) => (row.id === courtCase.id ? courtCase : row))
            : [...state.courtCases, courtCase],
    });
}

/** For tests: forget everything that was loaded. */
export function resetDocketStore(): void {
    request++;
    requested = false;
    state = EMPTY;
}
