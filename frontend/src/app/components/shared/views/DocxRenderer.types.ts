import type { LiveDocxEditor } from "@/app/lib/liveDocxEditors";

export type DocxMode = "view" | "edit" | "suggesting";

export interface DocxSaveState {
    ready: boolean;
    dirty: boolean;
    status: "idle" | "pending" | "saving" | "saved" | "error";
    error: string | null;
}

/** The `w:id`s of one Mike edit's insertion and deletion halves. */
export interface DocxRevisionIds {
    ins?: string | null;
    del?: string | null;
}

export interface DocxSurface {
    content: HTMLElement;
    scroll: HTMLElement;
    /** Activate and reveal a tracked change using the native review highlight. */
    activateRevision?: (ids: DocxRevisionIds) => boolean;
    /** Dismiss only the revision activated by this viewer. */
    clearRevisionHighlight?: () => void;
    /** Highlight and reveal a citation without moving the reader's selection. */
    selectText?: (text: string) => boolean;
    /** Clear the citation highlight without removing document content. */
    clearTextSelection?: () => void;
    exportDocx?: () => Promise<ArrayBuffer>;
    /** The assistant's tracked edits in this editor, while it is open beside the chat. */
    live?: LiveDocxEditor;
}

export interface DocxRendererProps {
    bytes: ArrayBuffer;
    mode: DocxMode;
    /** False hides formatting controls and enforces native read-only mode without reloading. */
    toolbarVisible?: boolean;
    filename?: string;
    author?: string;
    onChange?: () => void;
    onSave?: (bytes?: ArrayBuffer) => void;
    onReady: (surface: DocxSurface) => void;
    onError: () => void;
}

export interface DocxCloseGuard {
    hasUnsavedChanges: () => boolean;
    prepareClose: () => Promise<boolean>;
    discard: () => void;
}
