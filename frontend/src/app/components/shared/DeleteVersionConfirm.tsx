"use client";

import type { DocumentVersion } from "@/app/lib/mikeApi";
import { ConfirmPopup } from "@/app/components/popups/ConfirmPopup";

/**
 * The one confirmation every "delete this version" control opens: deleting
 * a version removes its file for good, so no control deletes on a single
 * click. Open while `version` is set.
 */
export function DeleteVersionConfirm({
    version,
    busy = false,
    onConfirm,
    onCancel,
}: {
    version: DocumentVersion | null;
    busy?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    return (
        <ConfirmPopup
            open={version !== null}
            title={
                version?.version_number
                    ? `Delete V${version.version_number}?`
                    : "Delete this version?"
            }
            message="The document keeps its other versions. A deleted version cannot be opened again."
            confirmLabel="Delete"
            confirmVariant="danger"
            confirmStatus={busy ? "loading" : "idle"}
            cancelLabel="Cancel"
            onConfirm={onConfirm}
            onCancel={() => {
                if (!busy) onCancel();
            }}
        />
    );
}
