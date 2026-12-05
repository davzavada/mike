"use client";

import { useEffect, useState } from "react";
import { ArrowLeftRight, Download, FilePlus2 } from "lucide-react";
import {
    Dropdown,
    DropdownContent,
    DropdownItem,
    DropdownSeparator,
    DropdownTrigger,
    PillButtonUI,
} from "@mike/ui";
import {
    getAssistantDraft,
    replaceWithAssistantDraft,
    saveAssistantDraftAsNew,
    type AssistantDraft,
} from "@/app/lib/mikeApi";
import { notifyError } from "@/app/lib/userFacingError";

export type DraftState = AssistantDraft["state"];

/** What the card says under the file name for each state of the draft. */
export const DRAFT_STATE_LABELS: Record<DraftState, string> = {
    draft: "Draft",
    replaced: "Saved over the original",
    saved_as_new: "Saved as a new document",
    discarded: "Draft discarded",
};

/**
 * Where an assistant edit stands. Loaded once per card, because a draft may
 * have been saved in another tab or before a reload.
 */
export function useAssistantDraft(
    documentId: string,
    versionId: string | null,
    enabled: boolean,
) {
    const [state, setState] = useState<DraftState | null>(
        enabled ? null : "replaced",
    );
    useEffect(() => {
        if (!enabled || !versionId) return;
        let cancelled = false;
        getAssistantDraft(documentId, versionId)
            .then((draft) => {
                if (!cancelled) setState(draft.state);
            })
            .catch(() => {
                // Unknown: offer the actions; the server answers for them.
                if (!cancelled) setState("draft");
            });
        return () => {
            cancelled = true;
        };
    }, [documentId, versionId, enabled]);
    return [state, setState] as const;
}

/**
 * "Save as" for an assistant's draft of a document: save it over the
 * original, save it as a new document beside it, or download it.
 */
export function DraftSaveAsMenu({
    documentId,
    versionId,
    filename,
    onDownload,
    onSaved,
}: {
    documentId: string;
    versionId: string;
    filename: string;
    onDownload: () => void;
    /** The draft was saved; `newDocumentId` when saved as a new document. */
    onSaved: (state: DraftState, newDocumentId: string | null) => void;
}) {
    const [busy, setBusy] = useState<"replace" | "new" | null>(null);

    const save = async (kind: "replace" | "new") => {
        if (busy) return;
        setBusy(kind);
        try {
            const result =
                kind === "replace"
                    ? await replaceWithAssistantDraft(documentId, versionId)
                    : await saveAssistantDraftAsNew(documentId, versionId);
            onSaved(result.state, result.new_document_id ?? null);
        } catch (error) {
            notifyError(error, {
                action:
                    kind === "replace"
                        ? "save the draft over the original"
                        : "save the draft as a new document",
                onRetry: () => void save(kind),
            });
        } finally {
            setBusy(null);
        }
    };

    return (
        <Dropdown>
            <DropdownTrigger asChild>
                <PillButtonUI
                    tone="white"
                    size="xs"
                    disabled={!!busy}
                    loading={!!busy}
                    aria-label={`Save the draft of ${filename}`}
                >
                    Save as
                </PillButtonUI>
            </DropdownTrigger>
            <DropdownContent align="end" className="w-72">
                <DropdownItem onSelect={() => void save("replace")}>
                    <ArrowLeftRight className="h-3.5 w-3.5 shrink-0 self-start mt-0.5" />
                    <span className="flex min-w-0 flex-col">
                        <span>Replace</span>
                        <span
                            className="break-words text-xs text-gray-500"
                            title={filename}
                        >
                            {filename}
                        </span>
                    </span>
                </DropdownItem>
                <DropdownItem onSelect={() => void save("new")}>
                    <FilePlus2 className="h-3.5 w-3.5 shrink-0 self-start mt-0.5" />
                    <span className="flex min-w-0 flex-col">
                        <span>New document</span>
                        <span className="text-xs text-gray-500">
                            Next to the original
                        </span>
                    </span>
                </DropdownItem>
                <DropdownSeparator />
                <DropdownItem onSelect={onDownload}>
                    <Download className="h-3.5 w-3.5" />
                    Download
                </DropdownItem>
                <DropdownSeparator />
                <p className="px-2 py-1.5 text-xs text-gray-500">
                    The original stays unchanged until you replace it.
                </p>
            </DropdownContent>
        </Dropdown>
    );
}
