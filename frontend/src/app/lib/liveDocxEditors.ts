/**
 * Documents open for editing on this page, so the assistant can change them
 * where the user is looking.
 *
 * A project chat turn sent beside an open DOCX tells the backend this tab's
 * session id. The backend then forwards the model's edit_open_document and
 * read_open_document calls as `client_tool_call` frames; this tab runs them
 * against the registered editor and posts the outcome back. Another tab
 * watching the same turn sees the frames too, but its session differs, so
 * only the tab that asked edits its document.
 */
import { postProjectChatToolResult } from "./mikeApi";

export interface LiveEditRequest {
    original: string;
    replacement: string;
    reason?: string;
}

export interface LiveEditOutcome {
    index: number;
    status: "applied" | "not-found" | "ambiguous" | "refused" | "error";
    matches?: number;
    error?: string;
}

export interface LiveDocxEditor {
    applyEdits(edits: LiveEditRequest[]): LiveEditOutcome[];
    readText(): string;
    /** The user's selection, or with none the paragraph holding the cursor. */
    context(): { selection?: string; paragraph?: string };
}

const editors = new Map<string, LiveDocxEditor>();

function newSessionId(): string {
    return typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

const session = newSessionId();

/** Register the open editor of a document; the returned call unregisters it. */
export function registerLiveDocxEditor(
    documentId: string,
    editor: LiveDocxEditor,
): () => void {
    editors.set(documentId, editor);
    return () => {
        if (editors.get(documentId) === editor) editors.delete(documentId);
    };
}

/** What a chat request says about the displayed document, if it is open for editing. */
export function liveDocumentRequest(documentId: string): {
    document_id: string;
    session: string;
    selection?: string;
    paragraph?: string;
} | undefined {
    const editor = editors.get(documentId);
    if (!editor) return undefined;
    let context: ReturnType<LiveDocxEditor["context"]> = {};
    try {
        context = editor.context();
    } catch {
        // The context is a convenience; the edits still work without it.
    }
    return { document_id: documentId, session, ...context };
}

const handled = new Set<string>();

function parseEdits(value: unknown): LiveEditRequest[] | null {
    if (!Array.isArray(value)) return null;
    const edits: LiveEditRequest[] = [];
    for (const row of value) {
        if (!row || typeof row !== "object") return null;
        const { original, replacement } = row as Record<string, unknown>;
        if (typeof original !== "string" || typeof replacement !== "string") return null;
        edits.push({ original, replacement });
    }
    return edits;
}

function runCall(name: string, input: Record<string, unknown>, editor: LiveDocxEditor): unknown {
    if (name === "read_open_document") return { document: editor.readText() };
    if (name === "edit_open_document") {
        const edits = parseEdits(input.edits);
        if (!edits) return { error: "The edits were malformed." };
        return { edits: editor.applyEdits(edits) };
    }
    return { error: "Unknown tool." };
}

/**
 * Run one `client_tool_call` frame of a project chat turn if it is this tab's
 * to run. Returns whether it was: a frame for another tab, or one this tab
 * already ran (a resumed stream replays it), is left alone.
 */
export function runLiveDocumentToolCall(frame: Record<string, unknown>): boolean {
    const id = frame.tool_call_id;
    const name = frame.name;
    const input = frame.input;
    if (typeof id !== "string" || typeof name !== "string") return false;
    if (!input || typeof input !== "object" || Array.isArray(input)) return false;
    const args = input as Record<string, unknown>;
    if (args.session !== session || handled.has(id)) return false;
    if (typeof args.project_id !== "string" || typeof args.document_id !== "string") return false;
    handled.add(id);
    const editor = editors.get(args.document_id);
    let result: unknown;
    try {
        result = editor
            ? runCall(name, args, editor)
            : { error: "The document is no longer open in the editor." };
    } catch {
        result = { error: "The editor could not make this change." };
    }
    // The turn waits for this answer; a lost post ends as "unconfirmed" there.
    void postProjectChatToolResult(args.project_id, id, result).catch(() => {});
    return true;
}
