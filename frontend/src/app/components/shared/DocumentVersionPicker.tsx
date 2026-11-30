"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Trash2 } from "lucide-react";
import {
    deleteDocumentVersion,
    listDocumentVersions,
    type DocumentVersion,
} from "@/app/lib/mikeApi";
import {
    Dropdown,
    DropdownContent,
    DropdownItem,
    DropdownRadioGroup,
    DropdownRadioItem,
    DropdownSeparator,
    DropdownTrigger,
    TextButtonUI,
} from "@mike/ui";
import { ConfirmPopup } from "@/app/components/popups/ConfirmPopup";
import { notifyError } from "@/app/lib/userFacingError";
import { VersionChip } from "./VersionChip";

export function DocumentVersionPicker({
    documentId,
    versionId,
    versionNumber,
    disabled,
    allowDelete = false,
    onSelect,
}: {
    documentId: string;
    versionId?: string | null;
    versionNumber?: number | null;
    disabled?: boolean;
    /** Offers deleting the displayed version. The server decides who may. */
    allowDelete?: boolean;
    onSelect: (version: DocumentVersion) => void;
}) {
    const [open, setOpen] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [result, setResult] = useState<Awaited<
        ReturnType<typeof listDocumentVersions>
    > | null>(null);
    const [error, setError] = useState(false);
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        let cancelled = false;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- load the version count for the displayed document
        setResult(null);
        setError(false);
        void listDocumentVersions(documentId)
            .then((value) => {
                if (!cancelled) setResult(value);
            })
            .catch(() => {
                if (!cancelled) setError(true);
            });
        return () => {
            cancelled = true;
        };
    }, [documentId, versionId, retry]);
    const selectedId = versionId ?? result?.current_version_id ?? "";
    const versions = result?.versions
        .filter((version) => !version.deleted_at)
        .sort((a, b) => (b.version_number ?? 0) - (a.version_number ?? 0));
    const displayedNumber =
        versionNumber ??
        versions?.find((version) => version.id === selectedId)?.version_number;
    const selectedVersion = versions?.find((version) => version.id === selectedId);

    async function deleteSelected() {
        if (!selectedVersion || !versions) return;
        setDeleting(true);
        // No `finally`: the React Compiler skips a component that has one.
        try {
            const outcome = await deleteDocumentVersion(
                documentId,
                selectedVersion.id,
            );
            setDeleting(false);
            setConfirmDelete(false);
            // The panel showed the deleted version: move it to the version
            // the server made current, so it never shows a deleted file.
            const next = versions.find(
                (version) => version.id === outcome.current_version_id,
            );
            if (next) onSelect(next);
            setRetry((value) => value + 1);
        } catch (error) {
            setDeleting(false);
            setConfirmDelete(false);
            notifyError(error, {
                action: "delete this version",
                operation: "documents.edit",
                onRetry: () => void deleteSelected(),
            });
        }
    }

    const label = displayedNumber ? (
        <VersionChip n={displayedNumber} />
    ) : (
        <span className="text-[10px]">Version</span>
    );
    if (error)
        return (
            <TextButtonUI
                size="xs"
                className="h-auto p-0.5"
                aria-label="Retry loading document versions"
                title="Could not load versions. Click to retry."
                onClick={() => setRetry((value) => value + 1)}
            >
                {label}
            </TextButtonUI>
        );
    // Avoid showing a nonfunctional chevron while the count is loading or
    // when there is only one available version (deleted versions do not count).
    if (!versions || versions.length <= 1) return label;
    return (
        <Dropdown
            open={open}
            onOpenChange={(nextOpen) => {
                if (!disabled || !nextOpen) setOpen(nextOpen);
            }}
        >
            <DropdownTrigger asChild disabled={disabled}>
                <TextButtonUI
                    size="xs"
                    disabled={disabled}
                    className="h-auto gap-0.5 p-0.5"
                    aria-label={
                        displayedNumber
                            ? `Choose document version, currently V${displayedNumber}`
                            : "Choose document version"
                    }
                    title={
                        disabled
                            ? "Save changes before switching versions"
                            : "Choose document version"
                    }
                >
                    {label}
                    <ChevronDown aria-hidden="true" className="h-3 w-3" />
                </TextButtonUI>
            </DropdownTrigger>
            <DropdownContent align="start">
                <DropdownRadioGroup
                    value={selectedId}
                    onValueChange={(id) => {
                        const version = versions.find((item) => item.id === id);
                        if (version && id !== selectedId && !disabled)
                            onSelect(version);
                    }}
                >
                    {versions.map((version) => (
                        <DropdownRadioItem
                            key={version.id}
                            value={version.id}
                            disabled={disabled}
                        >
                            {version.version_number
                                ? `V${version.version_number}`
                                : "Version"}
                            {version.filename && (
                                <span className="max-w-48 truncate">
                                    {version.filename}
                                </span>
                            )}
                            {version.id === result?.current_version_id && (
                                <span className="text-muted-foreground">
                                    Current
                                </span>
                            )}
                        </DropdownRadioItem>
                    ))}
                </DropdownRadioGroup>
                {allowDelete && selectedVersion && (
                    <>
                        <DropdownSeparator />
                        <DropdownItem
                            variant="destructive"
                            disabled={disabled || deleting}
                            onSelect={() => setConfirmDelete(true)}
                        >
                            <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                            {selectedVersion.version_number
                                ? `Delete V${selectedVersion.version_number}`
                                : "Delete version"}
                        </DropdownItem>
                    </>
                )}
            </DropdownContent>
            <ConfirmPopup
                open={confirmDelete}
                title={
                    selectedVersion?.version_number
                        ? `Delete V${selectedVersion.version_number}?`
                        : "Delete this version?"
                }
                message="The document keeps its other versions. A deleted version cannot be opened again."
                confirmLabel={deleting ? "Deleting..." : "Delete"}
                confirmVariant="danger"
                confirmDisabled={deleting}
                onConfirm={() => void deleteSelected()}
                onCancel={() => {
                    if (!deleting) setConfirmDelete(false);
                }}
            />
        </Dropdown>
    );
}
