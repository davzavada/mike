// The sidebar's "Files" link and the project workspace agree here: while the
// workspace of that project is on screen, the link opens its files panel over
// the current chat instead of navigating away from it.

const OPEN_PROJECT_FILES_EVENT = "mike:open-project-files";

type OpenProjectFilesDetail = { projectId: string };

/** Asks an open workspace to show its files; true when one did. */
export function requestProjectFilesPanel(projectId: string): boolean {
    if (typeof window === "undefined") return false;
    const event = new CustomEvent<OpenProjectFilesDetail>(
        OPEN_PROJECT_FILES_EVENT,
        { detail: { projectId }, cancelable: true },
    );
    return !window.dispatchEvent(event);
}

/** Lets the workspace of `projectId` answer the sidebar's request. */
export function listenForProjectFilesPanel(
    projectId: string,
    open: () => void,
): () => void {
    const handle = (event: Event) => {
        const detail = (event as CustomEvent<OpenProjectFilesDetail>).detail;
        if (detail?.projectId !== projectId) return;
        event.preventDefault();
        open();
    };
    window.addEventListener(OPEN_PROJECT_FILES_EVENT, handle);
    return () => window.removeEventListener(OPEN_PROJECT_FILES_EVENT, handle);
}
