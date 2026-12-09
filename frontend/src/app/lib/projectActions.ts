// The sidebar's project menu and the project workspace agree here, as the
// sidebar's "Files" link does in projectFilesPanel.ts. The workspace owns the
// project's dialogs (details, access, the delete confirmation); the menu only
// asks for one. When that project's workspace is mounted it opens the dialog
// where the person is; otherwise the menu queues the request and opens the
// project, and the workspace picks it up as it mounts.

/** What the sidebar can ask a project's workspace to open. */
export type ProjectAction = "details" | "edit" | "access" | "delete";

const PROJECT_ACTION_EVENT = "mike:project-action";
const PROJECT_REMOVED_EVENT = "mike:project-removed";
// A queued request is for the navigation it started, not for a visit to the
// project much later after that navigation failed or was abandoned.
const QUEUED_ACTION_TTL_MS = 15_000;

type ProjectActionDetail = { projectId: string; action: ProjectAction };
type ProjectRemovedDetail = { projectId: string };

let queued: (ProjectActionDetail & { at: number }) | null = null;

/** Asks a mounted workspace of `projectId` to open `action`; true when one did. */
export function requestProjectAction(
    projectId: string,
    action: ProjectAction,
): boolean {
    if (typeof window === "undefined") return false;
    const event = new CustomEvent<ProjectActionDetail>(PROJECT_ACTION_EVENT, {
        detail: { projectId, action },
        cancelable: true,
    });
    return !window.dispatchEvent(event);
}

/**
 * Opens `action` for `projectId`: in its workspace when that is on screen,
 * otherwise by opening the project's agent with the request queued.
 */
export function openProjectAction(
    projectId: string,
    action: ProjectAction,
    navigate: (href: string) => void,
): void {
    if (requestProjectAction(projectId, action)) return;
    queued = { projectId, action, at: Date.now() };
    navigate(`/projects/${projectId}/assistant/chat`);
}

/** The request queued for `projectId`, once; null when there is none. */
export function takeQueuedProjectAction(
    projectId: string,
    now = Date.now(),
): ProjectAction | null {
    if (!queued) return null;
    if (now - queued.at > QUEUED_ACTION_TTL_MS) {
        queued = null;
        return null;
    }
    if (queued.projectId !== projectId) return null;
    const { action } = queued;
    queued = null;
    return action;
}

/** Lets the workspace of `projectId` answer the sidebar's requests. */
export function listenForProjectActions(
    projectId: string,
    open: (action: ProjectAction) => void,
): () => void {
    const handle = (event: Event) => {
        const detail = (event as CustomEvent<ProjectActionDetail>).detail;
        if (detail?.projectId !== projectId) return;
        event.preventDefault();
        open(detail.action);
    };
    window.addEventListener(PROJECT_ACTION_EVENT, handle);
    return () => window.removeEventListener(PROJECT_ACTION_EVENT, handle);
}

/** Tells the sidebar a project is gone (deleted), so it stops listing it. */
export function notifyProjectRemoved(projectId: string): void {
    if (typeof window === "undefined") return;
    window.dispatchEvent(
        new CustomEvent<ProjectRemovedDetail>(PROJECT_REMOVED_EVENT, {
            detail: { projectId },
        }),
    );
}

export function listenForProjectRemoved(
    removed: (projectId: string) => void,
): () => void {
    const handle = (event: Event) => {
        const detail = (event as CustomEvent<ProjectRemovedDetail>).detail;
        if (detail?.projectId) removed(detail.projectId);
    };
    window.addEventListener(PROJECT_REMOVED_EVENT, handle);
    return () => window.removeEventListener(PROJECT_REMOVED_EVENT, handle);
}

/** Forget a queued request (tests). */
export function resetQueuedProjectAction(): void {
    queued = null;
}
