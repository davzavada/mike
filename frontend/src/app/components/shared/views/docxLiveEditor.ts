import type { Editor } from "@docx-editor.dev/core/contracts/editor";
import type {
    LiveDocxEditor,
    LiveEditOutcome,
    LiveEditRequest,
} from "@/app/lib/liveDocxEditors";

/** The author of the assistant's tracked changes, as Word shows it. */
export const ASSISTANT_REVISION_AUTHOR = "Mike";

type LiveEditorApi = Pick<
    Editor,
    "findMatches" | "exec" | "getReviewItems" | "snapshot" | "query" | "setEditingMode"
>;

function reviewKeys(editor: LiveEditorApi): Set<string> {
    return new Set(editor.getReviewItems().map((item) => item.key));
}

/**
 * The assistant's hands on an open EigenPal editor.
 *
 * Each edit is a tracked replacement, whatever mode the user is typing in:
 * the editor switches to suggesting for the replacement and back after it.
 * The editor records a suggestion under its own author, the user, so the new
 * review items are then attributed to Mike, which is what tells the two apart.
 */
export function createLiveDocxEditor(editor: LiveEditorApi): LiveDocxEditor {
    return {
        applyEdits(edits: LiveEditRequest[]): LiveEditOutcome[] {
            const snapshot = editor.snapshot();
            if (!snapshot.editable) {
                return edits.map((_, index) => ({
                    index,
                    status: "error",
                    error: "The document is open read-only.",
                }));
            }
            const priorMode = snapshot.editingMode ?? "editing";
            // Never an untracked change: without suggesting mode (no review
            // module) the edit would land as if the user had typed it.
            if (priorMode !== "suggesting" && !editor.setEditingMode("suggesting").ok) {
                return edits.map((_, index) => ({
                    index,
                    status: "error",
                    error: "This editor cannot record tracked changes.",
                }));
            }
            const outcomes: LiveEditOutcome[] = [];
            try {
                for (const [index, edit] of edits.entries()) {
                    // Headers, footers and notes are other stories; the
                    // assistant edits the body the user reads.
                    const matches = editor
                        .findMatches(edit.original, { matchCase: true })
                        .filter((match) => !match.scope);
                    if (matches.length === 0) {
                        outcomes.push({ index, status: "not-found" });
                        continue;
                    }
                    if (matches.length > 1) {
                        outcomes.push({ index, status: "ambiguous", matches: matches.length });
                        continue;
                    }
                    const before = reviewKeys(editor);
                    const result = editor.exec({
                        type: "replaceMatch",
                        match: matches[0],
                        text: edit.replacement,
                    });
                    if (!result.ok) {
                        outcomes.push({ index, status: "refused", error: result.reason });
                        continue;
                    }
                    const added = [...reviewKeys(editor)].filter((key) => !before.has(key));
                    if (added.length) {
                        editor.exec({
                            type: "setReviewChangesAuthor",
                            keys: added,
                            author: ASSISTANT_REVISION_AUTHOR,
                        });
                    }
                    outcomes.push({ index, status: "applied" });
                }
            } finally {
                if (priorMode !== "suggesting") editor.setEditingMode(priorMode);
            }
            return outcomes;
        },
        readText(): string {
            return editor
                .query({ type: "paragraphs" })
                .map((paragraph) => paragraph.text)
                .join("\n");
        },
        context() {
            const selection = editor.query({ type: "selectedText" }).trim();
            if (selection) return { selection };
            const from = editor.snapshot().selection?.from;
            const paraId = from && "paraId" in from ? from.paraId : null;
            if (!paraId) return {};
            const paragraph = editor
                .query({ type: "paragraphs" })
                .find((candidate) => candidate.paraId === paraId)
                ?.text.trim();
            return paragraph ? { paragraph } : {};
        },
    };
}
