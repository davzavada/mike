"use client";

import { useEffect, useState } from "react";
import { PillButtonUI } from "@mike/ui";
import { ConfirmPopup } from "@/app/components/popups/ConfirmPopup";
import { deleteDocument, getDocument, MikeApiError } from "@/app/lib/mikeApi";
import { notifyError } from "@/app/lib/userFacingError";

/** Where the original of a converted document stands. */
export type OriginalState = "checking" | "present" | "replaced";

const isNotFound = (error: unknown) =>
    error instanceof MikeApiError && error.status === 404;

/**
 * Whether the document a PDF was converted from still exists. Checked once
 * per card, because it may have been replaced in another tab, before a
 * reload, or deleted in the project's documents.
 */
export function useOriginalState(documentId: string | null) {
    const [state, setState] = useState<OriginalState>(
        documentId ? "checking" : "replaced",
    );
    useEffect(() => {
        if (!documentId) return;
        let cancelled = false;
        getDocument(documentId)
            .then(() => {
                if (!cancelled) setState("present");
            })
            .catch((error) => {
                // Unknown: offer the action; the server answers for it.
                if (!cancelled) setState(isNotFound(error) ? "replaced" : "present");
            });
        return () => {
            cancelled = true;
        };
    }, [documentId]);
    return [state, setState] as const;
}

/**
 * "Replace original" on the card of a document the assistant converted (a
 * PDF made from a Word file): asks first, then deletes the original so only
 * the converted document stays in the project.
 */
export function ReplaceOriginalButton({
    original,
    convertedFilename,
    onReplaced,
}: {
    original: { documentId: string; filename: string };
    convertedFilename: string;
    onReplaced: () => void;
}) {
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);

    const replace = async () => {
        if (busy) return;
        setBusy(true);
        try {
            await deleteDocument(original.documentId);
            setConfirming(false);
            onReplaced();
        } catch (error) {
            if (isNotFound(error)) {
                setConfirming(false);
                onReplaced();
                return;
            }
            notifyError(error, {
                action: "replace the original",
                onRetry: () => void replace(),
            });
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <PillButtonUI
                tone="white"
                size="xs"
                disabled={busy}
                loading={busy}
                onClick={(event) => {
                    event.stopPropagation();
                    setConfirming(true);
                }}
                aria-label={`Replace ${original.filename} with ${convertedFilename}`}
            >
                Replace original
            </PillButtonUI>
            <ConfirmPopup
                open={confirming}
                title="Replace the original?"
                message={`“${original.filename}” will be deleted from the project and “${convertedFilename}” will stay in its place. This cannot be undone.`}
                confirmLabel="Replace"
                confirmVariant="danger"
                confirmStatus={busy ? "loading" : "idle"}
                onConfirm={() => void replace()}
                onCancel={() => {
                    if (!busy) setConfirming(false);
                }}
            />
        </>
    );
}
