import type { Editor } from "@docx-editor.dev/core/contracts/editor";

export type ResolveAllAction = "accept" | "reject";

/** Whether the document carries a tracked change that is still pending. */
export function docxHasTrackedChanges(editor: Editor): boolean {
    return editor.getReviewItems().some((item) => item.kind === "revision");
}

/** Whether the person may decide tracked changes: not while only viewing. */
export function docxCanResolveChanges(editor: Editor): boolean {
    const snapshot = editor.snapshot();
    return snapshot.editable && snapshot.editingMode !== "viewing";
}

/**
 * Accepts or rejects every tracked change in the document as one undo step.
 * Answers with a sentence when something was left as it is, else null.
 */
export function resolveAllDocxChanges(
    editor: Editor,
    action: ResolveAllAction,
): string | null {
    const failed = "This action could not be applied. Please try again.";
    try {
        const result = editor.exec({
            type: "resolveAllReviewChanges",
            action,
            scope: "document",
        });
        if (!result.ok) return failed;
        if ((result.revisions?.skipped.length ?? 0) === 0) return null;
        return action === "accept"
            ? "Some changes could not be accepted and stay in the document."
            : "Some changes could not be rejected and stay in the document.";
    } catch {
        return failed;
    }
}
