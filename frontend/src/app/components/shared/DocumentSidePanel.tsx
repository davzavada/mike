"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
    AlertCircle,
    AlertTriangle,
    Check,
    Download,
    Eye,
    FilePlus2,
    Loader2,
    Lock,
    LockOpen,
    Pencil,
    Plus,
    Save,
    Signature,
    SquarePen,
    Trash2,
    Upload,
} from "lucide-react";
import { ConfirmPopup } from "@/app/components/popups/ConfirmPopup";
import { DeleteVersionConfirm } from "./DeleteVersionConfirm";
import { FileTypeIcon } from "@/app/components/shared/FileTypeIcon";
import { DocumentPaneTitle } from "@/app/components/shared/DocumentPaneTitle";
import { LockedMark } from "@/app/components/shared/LockedMark";
import { PdfView } from "@/app/components/shared/views/PdfView";
import { DocxView } from "@/app/components/shared/views/DocxView";
import type { DocxSaveState } from "@/app/components/shared/views/DocxRenderer.types";
import { invalidateDocxBytes } from "@/app/hooks/useFetchDocxBytes";
import { SpreadsheetView } from "@/app/components/shared/views/SpreadsheetView";
import { CloseButton, PillButtonUI } from "@mike/ui";
import type { Document } from "@/app/components/shared/types";
import type { DocumentVersion } from "@/app/lib/mikeApi";
import { cn } from "@/app/lib/utils";
import { reportFault,
    UserVisibleError,
    notifyError,
} from "@/app/lib/userFacingError";
import { resolveDocumentViewType } from "@/app/lib/documentViewType";
import { textLayerWarning } from "@/app/lib/textLayerWarning";
import {
    LIQUID_FLOAT_PANEL_SURFACE_CLASS,
    LIQUID_GLASS_FLAT_CLASS,
    LIQUID_GLASS_HOVER_CLASS,
    LIQUID_GLASS_SUBTLE_CLASS,
} from "@/app/components/ui/liquid-surface";
import { formatBytes } from "@/app/components/projects/ProjectPageParts";
import {
    EmailLinksSection,
    hasEmailLinks,
} from "@/app/components/documents/EmailLinksSection";
import { SignatureDetailsSection } from "@/app/components/signing/SignatureDetailsSection";

const MIN_DOC_COLUMN_WIDTH = 420;
const MIN_DATA_COLUMN_WIDTH = 280;
const DEFAULT_DATA_COLUMN_WIDTH = 340;
const RESIZER_WIDTH = 0;
const MAX_PANEL_WIDTH = 1180;
/** A footer row whose buttons are equally wide, however many there are. */
const FOOTER_ROW_CLASS = "grid auto-cols-fr grid-flow-col gap-2";
/** A footer button that fills its share of the row. */
const FOOTER_BUTTON_CLASS = "min-w-0 flex-1 whitespace-nowrap";
const DOCX_MIME =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

interface DocumentSidePanelProps {
    doc: Document | null;
    displayUrl?: string | null;
    readOnly?: boolean;
    versionId?: string | null;
    currentVersionId?: string | null;
    versions: DocumentVersion[];
    versionsLoading: boolean;
    onClose: () => void;
    onLoadVersions: (docId: string) => Promise<void> | void;
    onSelectVersion: (versionId: string, label: string) => void;
    onDownloadDocument: (docId: string) => Promise<void> | void;
    onDownloadVersion: (
        docId: string,
        versionId: string,
        filename: string,
    ) => Promise<void> | void;
    onRenameVersion: (
        docId: string,
        versionId: string,
        filename: string,
    ) => Promise<void> | void;
    onDeleteVersion: (docId: string, versionId: string) => Promise<void> | void;
    /** Resolves false when the host refused and has said why itself. */
    onUploadNewVersion: (
        doc: Document,
        file: File,
        filename: string,
    ) => Promise<boolean | void>;
    /** Resolves false when the host refused and has said why itself. */
    onReplaceVersion: (
        docId: string,
        versionId: string,
        file: File,
        filename: string,
    ) => Promise<boolean | void> | void;
    canDelete?: boolean;
    onOwnerOnlyAction?: (action: string) => void;
    onDelete: (doc: Document) => Promise<void> | void;
    /** Read-only panels only: copies the document into the caller's collection. */
    onAdd?: (doc: Document) => void;
    addLabel?: string;
    /**
     * Opens another document in this panel: an email's attachment, or the
     * email an attachment came from. Without it those links are not shown.
     */
    onOpenDocument?: (documentId: string) => void;
    /** Opens the Sign dialog for the document. Without it Sign is not offered. */
    onSign?: (doc: Document) => void;
    /** Opens a Word document with editing already on, as the row's Edit does. */
    startEditing?: boolean;
    /** Edit the Word document somewhere else instead of in this popup. */
    onEdit?: (doc: Document) => void;
    /**
     * Locks the document against changes, or unlocks it. Without it the
     * padlock button is not offered; a locked document is read-only here
     * either way.
     */
    onToggleLock?: (doc: Document) => void;
}

export function DocumentSidePanel({
    doc,
    displayUrl,
    readOnly = false,
    versionId,
    currentVersionId,
    versions: allVersions,
    versionsLoading,
    onClose,
    onLoadVersions,
    onSelectVersion,
    onDownloadDocument,
    onDownloadVersion,
    onRenameVersion,
    onDeleteVersion,
    onUploadNewVersion,
    onReplaceVersion,
    canDelete = true,
    onOwnerOnlyAction,
    onDelete,
    onAdd,
    addLabel = "Add",
    onOpenDocument,
    onSign,
    startEditing = false,
    onEdit,
    onToggleLock,
}: DocumentSidePanelProps) {
    const [mounted, setMounted] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [uploadError, setUploadError] = useState<string | null>(null);
    const [editingName, setEditingName] = useState(false);
    const [nameDraft, setNameDraft] = useState("");
    const [savingName, setSavingName] = useState(false);
    const [nameError, setNameError] = useState<string | null>(null);
    const [deletingVersionId, setDeletingVersionId] = useState<string | null>(
        null,
    );
    const [replaceTargetVersion, setReplaceTargetVersion] =
        useState<DocumentVersion | null>(null);
    const [replaceFile, setReplaceFile] = useState<File | null>(null);
    const [replaceConfirmOpen, setReplaceConfirmOpen] = useState(false);
    const [replacingVersionId, setReplacingVersionId] = useState<string | null>(
        null,
    );
    const [confirmDeleteVersion, setConfirmDeleteVersion] =
        useState<DocumentVersion | null>(null);
    const [deletingDocument, setDeletingDocument] = useState(false);
    const [confirmDeleteDocumentOpen, setConfirmDeleteDocumentOpen] =
        useState(false);
    const [deleteDocumentStatus, setDeleteDocumentStatus] = useState<
        "idle" | "deleting" | "deleted"
    >("idle");
    const [dataColumnWidth, setDataColumnWidth] = useState(
        DEFAULT_DATA_COLUMN_WIDTH,
    );
    const [isMobile, setIsMobile] = useState(false);
    const [mobilePane, setMobilePane] = useState<"document" | "details">(
        "document",
    );
    // Editing a Word file here never saves on its own: the person chooses
    // between this version and a new one, so nothing is overwritten unasked.
    const [editing, setEditing] = useState(startEditing);
    const [unsavedEdits, setUnsavedEdits] = useState(false);
    const [savingEdits, setSavingEdits] = useState<
        "version" | "replace" | null
    >(null);
    // Remounts the viewer, which is how edits are dropped or re-read.
    const [viewerRevision, setViewerRevision] = useState(0);
    // What to do once the person agrees to lose their unsaved edits.
    const [discardThen, setDiscardThen] = useState<(() => void) | null>(null);
    const exportDocx = useRef<(() => Promise<ArrayBuffer>) | null>(null);
    const handleExportReady = useCallback(
        (read: (() => Promise<ArrayBuffer>) | null) => {
            exportDocx.current = read;
        },
        [],
    );
    const handleSaveState = useCallback(
        (_documentId: string, state: DocxSaveState | null) =>
            setUnsavedEdits(state?.dirty ?? false),
        [],
    );
    const hasUnsavedEdits = editing && unsavedEdits;
    const panelRef = useRef<HTMLDivElement>(null);
    // Menus and popups opened from the panel portal outside its DOM, but their
    // events still propagate through the panel's React tree.
    const panelEvents = useRef(new WeakSet<Event>());
    const fileInputRef = useRef<HTMLInputElement>(null);
    const replaceFileInputRef = useRef<HTMLInputElement>(null);
    const dragStartX = useRef(0);
    const dragStartDataWidth = useRef(DEFAULT_DATA_COLUMN_WIDTH);

    useEffect(() => setMounted(true), []);

    useEffect(() => {
        if (!mounted) return;
        function handleWindowResize() {
            setIsMobile(window.innerWidth < 768);
        }
        handleWindowResize();
        window.addEventListener("resize", handleWindowResize);
        return () => window.removeEventListener("resize", handleWindowResize);
    }, [mounted]);

    useEffect(() => {
        if (!doc) return;
        setUploadError(null);
        if (!readOnly) void onLoadVersions(doc.id);
        // The selected document is the fetch identity; callers commonly pass
        // an inline adapter for onLoadVersions.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [doc?.id, readOnly]);

    useEffect(() => {
        setEditing(startEditing);
        setUnsavedEdits(false);
        setDiscardThen(null);
        // Opening another document decides this; `startEditing` is read then.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [doc?.id]);

    useEffect(() => {
        setEditingName(false);
        setNameDraft("");
        setNameError(null);
        setReplaceTargetVersion(null);
        setReplaceFile(null);
        setReplaceConfirmOpen(false);
        setMobilePane("document");
    }, [doc?.id, versionId, currentVersionId]);

    useEffect(() => {
        if (!mounted || !doc) return;

        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (
                !(target instanceof Node) ||
                panelRef.current?.contains(target) ||
                panelEvents.current.has(event)
            ) {
                return;
            }

            if (
                event
                    .composedPath()
                    .some(
                        (node) =>
                            node instanceof HTMLElement &&
                            node.hasAttribute("data-document-row"),
                    )
            ) {
                return;
            }

            // A failure notice for this panel (Retry, Contact support) renders
            // outside it; clicking one must not close the panel underneath.
            if (
                target instanceof Element &&
                target.closest('[aria-label="Notifications"]')
            ) {
                return;
            }

            if (
                replaceConfirmOpen ||
                confirmDeleteDocumentOpen ||
                confirmDeleteVersion ||
                discardThen
            ) {
                return;
            }

            if (hasUnsavedEdits) {
                setDiscardThen(() => onClose);
                return;
            }
            onClose();
        };

        document.addEventListener("pointerdown", handleOutsidePointerDown);
        return () =>
            document.removeEventListener(
                "pointerdown",
                handleOutsidePointerDown,
            );
    }, [
        confirmDeleteDocumentOpen,
        confirmDeleteVersion,
        discardThen,
        doc,
        hasUnsavedEdits,
        mounted,
        onClose,
        replaceConfirmOpen,
    ]);

    if (!mounted || !doc) return null;

    const activeDoc = doc;
    const documentId = activeDoc.id;
    const newVersionAccept = ".pdf,.docx,.doc,.xlsx,.xlsm,.xls,.pptx,.ppt";
    // A deleted version is gone for the person looking: it is not listed,
    // counted or selectable. The server keeps its row for the audit trail.
    const versions = allVersions.filter(
        (version) => version.deleted_at == null,
    );
    // Latest first: by version number, then by upload time.
    const orderedVersions = [...versions].sort(
        (a, b) =>
            (b.version_number ?? -Infinity) -
                (a.version_number ?? -Infinity) ||
            b.created_at.localeCompare(a.created_at),
    );
    const activeVersionCount = versions.length;
    const selectedVersion =
        versions.find((version) => version.id === versionId) ??
        versions.find((version) => version.id === currentVersionId) ??
        orderedVersions[0] ??
        null;
    const selectedVersionId = selectedVersion?.id ?? versionId ?? null;
    // The document's signature counts describe its current version.
    const selectedIsCurrent =
        !selectedVersionId ||
        !currentVersionId ||
        selectedVersionId === currentVersionId;
    const selectedFilename = selectedVersion?.filename?.trim() || doc.filename;
    const selectedFileType =
        selectedVersion != null
            ? fileTypeForVersion(selectedVersion, doc.file_type)
            : doc.file_type;
    const selectedViewType = resolveDocumentViewType({
        filename: selectedFilename,
        fileType: selectedFileType,
    });
    const selectedSizeBytes =
        selectedVersion?.size_bytes === undefined
            ? doc.size_bytes
            : selectedVersion.size_bytes;
    const selectedPageCount =
        selectedVersion?.page_count === undefined
            ? doc.page_count
            : selectedVersion.page_count;
    const selectedTextLayerWarning = textLayerWarning(
        selectedPageCount,
        selectedVersion?.textless_page_count === undefined
            ? doc.textless_page_count
            : selectedVersion.textless_page_count,
    );
    const selectedVersionNumber =
        selectedVersion?.version_number ?? doc.active_version_number ?? null;
    const selectedUploadedAt = selectedVersion?.created_at ?? doc.created_at;
    const selectedExtension = filenameExtension(selectedFilename);
    const replaceFileType = replaceTargetVersion
        ? fileTypeForVersion(replaceTargetVersion, selectedFileType)
        : selectedFileType;
    const replaceVersionAccept =
        replaceFileType === "pdf" ? ".pdf" : ".docx,.doc";
    const ownerLabel =
        doc.owner_display_name?.trim() || doc.owner_email?.trim() || "—";
    // A locked document is read-only here until somebody unlocks it.
    const locked = !!doc.locked_at;
    // Only a stored .docx can be edited; a .doc is shown through a conversion.
    const editableDocx =
        !readOnly &&
        !displayUrl &&
        selectedViewType === "docx" &&
        /\.docx$/i.test(selectedFilename);
    const canEditDocx = editableDocx && !locked;
    // The viewer remounts once the version list names the version on screen,
    // so editing waits for it rather than lose what was typed before.
    const editingDocx = editing && canEditDocx && selectedVersionId != null;
    const viewerKey = `${selectedVersionId ?? "current"}:${selectedUploadedAt ?? ""}:${selectedSizeBytes ?? ""}:${viewerRevision}`;

    /** Runs `action` now, or after the person agrees to lose unsaved edits. */
    function leaveEdits(action: () => void) {
        if (hasUnsavedEdits) setDiscardThen(() => action);
        else action();
    }

    function stopEditing() {
        setEditing(false);
        setUnsavedEdits(false);
        // Put the stored file back on screen in place of the edited one.
        setViewerRevision((revision) => revision + 1);
    }

    async function saveEdits(target: "version" | "replace") {
        const read = exportDocx.current;
        if (!read || savingEdits || !hasUnsavedEdits) return;
        if (target === "replace" && !selectedVersionId) return;
        setUploadError(null);
        setSavingEdits(target);
        try {
            const file = new File([await read()], selectedFilename, {
                type: DOCX_MIME,
            });
            const saved =
                target === "version"
                    ? await onUploadNewVersion(
                          activeDoc,
                          file,
                          selectedFilename,
                      )
                    : await onReplaceVersion(
                          documentId,
                          selectedVersionId!,
                          file,
                          selectedFilename,
                      );
            // Refused, and the host said why: the edits stay open.
            if (saved === false) return;
            invalidateDocxBytes(documentId);
            stopEditing();
        } catch (err) {
            setUploadError(
                reportFault(err, {
                    action: "save your changes",
                    fallback:
                        "Your changes could not be saved. They are still open; try again.",
                    operation: "documents.upload",
                }).message,
            );
        } finally {
            setSavingEdits(null);
        }
    }

    async function handleSaveName() {
        if (!selectedVersionId) return;
        const trimmed = nameDraft.trim();
        if (!trimmed) {
            setNameError("Name is required.");
            return;
        }
        if (hasExtensionChange(selectedFilename, trimmed)) {
            notifyError(
                new UserVisibleError(
                    selectedExtension
                        ? `File extensions cannot be changed here. Keep ${selectedExtension} at the end of the name.`
                        : "File extensions cannot be changed here.",
                    { kind: "validation" },
                ),
                { action: "rename this version" },
            );
            return;
        }
        if (trimmed === selectedFilename) {
            setEditingName(false);
            setNameError(null);
            return;
        }

        setSavingName(true);
        setNameError(null);
        try {
            await onRenameVersion(documentId, selectedVersionId, trimmed);
            setEditingName(false);
        } catch (err) {
            setNameError(
                reportFault(err, {
                    action: "rename this version",
                    fallback: "Could not save the new name. Try again.",
                    operation: "documents.edit",
                }).message,
            );
        } finally {
            setSavingName(false);
        }
    }

    async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0] ?? null;
        if (fileInputRef.current) fileInputRef.current.value = "";
        if (!file || !doc) return;
        setUploadError(null);
        setUploading(true);
        try {
            await onUploadNewVersion(doc, file, file.name);
        } catch (err) {
            setUploadError(
                reportFault(err, {
                    action: "upload a new version",
                    fallback:
                        "The new version could not be uploaded. Try again.",
                    operation: "documents.upload",
                }).message,
            );
        } finally {
            setUploading(false);
        }
    }

    /** A version's file is gone for good once deleted, so ask first. */
    function requestDeleteVersion(version: DocumentVersion) {
        if (!canDelete) {
            onOwnerOnlyAction?.("delete this document version");
            return;
        }
        setConfirmDeleteVersion(version);
    }

    async function handleDeleteVersion(versionIdToDelete: string) {
        setDeletingVersionId(versionIdToDelete);
        try {
            await onDeleteVersion(documentId, versionIdToDelete);
            setConfirmDeleteVersion(null);
        } catch (err) {
            setConfirmDeleteVersion(null);
            notifyError(err, {
                action: "delete this version",
                operation: "documents.edit",
                onRetry: () => void handleDeleteVersion(versionIdToDelete),
                supportNote: `Document: ${selectedFilename}`,
            });
        } finally {
            setDeletingVersionId(null);
        }
    }

    function requestReplaceVersion(version: DocumentVersion) {
        setUploadError(null);
        setReplaceTargetVersion(version);
        setReplaceFile(null);
        window.setTimeout(() => replaceFileInputRef.current?.click(), 0);
    }

    function handleReplaceFileInputChange(
        e: React.ChangeEvent<HTMLInputElement>,
    ) {
        const file = e.target.files?.[0] ?? null;
        e.target.value = "";
        if (!file || !replaceTargetVersion) return;
        setReplaceFile(file);
        setReplaceConfirmOpen(true);
    }

    async function handleConfirmReplaceVersion() {
        if (!replaceTargetVersion || !replaceFile) return;
        const targetId = replaceTargetVersion.id;
        setReplacingVersionId(targetId);
        setUploadError(null);
        try {
            await onReplaceVersion(
                documentId,
                targetId,
                replaceFile,
                replaceFile.name,
            );
            setReplaceConfirmOpen(false);
            setReplaceTargetVersion(null);
            setReplaceFile(null);
        } catch (err) {
            setUploadError(
                reportFault(err, {
                    action: "replace this version",
                    fallback: "This version could not be replaced. Try again.",
                    operation: "documents.upload",
                }).message,
            );
        } finally {
            setReplacingVersionId(null);
        }
    }

    async function handleDeleteDocument() {
        if (deleteDocumentStatus === "deleting") return;
        setDeleteDocumentStatus("deleting");
        setDeletingDocument(true);
        try {
            await onDelete(activeDoc);
            setDeleteDocumentStatus("deleted");
            window.setTimeout(() => {
                setConfirmDeleteDocumentOpen(false);
                setDeleteDocumentStatus("idle");
                onClose();
            }, 650);
        } catch (err) {
            setDeleteDocumentStatus("idle");
            notifyError(err, {
                action: "delete this document",
                operation: "documents.edit",
                onRetry: requestDeleteDocument,
                supportNote: `Document: ${selectedFilename}`,
            });
        } finally {
            setDeletingDocument(false);
        }
    }

    function requestDeleteDocument() {
        if (!canDelete) {
            onOwnerOnlyAction?.("delete this document");
            return;
        }
        if (versions.length > 1) {
            setDeleteDocumentStatus("idle");
            setConfirmDeleteDocumentOpen(true);
            return;
        }
        void handleDeleteDocument();
    }

    function handleResizeMouseDown(e: React.MouseEvent<HTMLDivElement>) {
        e.preventDefault();
        dragStartX.current = e.clientX;
        dragStartDataWidth.current = dataColumnWidth;

        const handleMouseMove = (event: MouseEvent) => {
            const panelWidth =
                panelRef.current?.clientWidth ?? window.innerWidth;
            const maxDataWidth = Math.max(
                MIN_DATA_COLUMN_WIDTH,
                panelWidth - MIN_DOC_COLUMN_WIDTH - RESIZER_WIDTH,
            );
            const nextWidth =
                dragStartDataWidth.current +
                (dragStartX.current - event.clientX);
            setDataColumnWidth(
                Math.min(
                    maxDataWidth,
                    Math.max(MIN_DATA_COLUMN_WIDTH, nextWidth),
                ),
            );
        };

        const handleMouseUp = () => {
            document.removeEventListener("mousemove", handleMouseMove);
            document.removeEventListener("mouseup", handleMouseUp);
            document.body.style.cursor = "";
            document.body.style.userSelect = "";
        };

        document.addEventListener("mousemove", handleMouseMove);
        document.addEventListener("mouseup", handleMouseUp);
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
    }

    // A popup in the middle of the screen over a dimmed page, as Legora shows
    // a file; a click on the dimmed page closes it.
    return createPortal(
        <>
        <div
            aria-hidden="true"
            className="fixed inset-0 z-[189] bg-black/30"
        />
        <div
            ref={panelRef}
            role="dialog"
            aria-label={doc.filename}
            onPointerDownCapture={(event) =>
                panelEvents.current.add(event.nativeEvent)
            }
            className={cn(
                "fixed z-[190] flex flex-col",
                LIQUID_FLOAT_PANEL_SURFACE_CLASS,
                "inset-3 overflow-hidden md:inset-x-0 md:top-6 md:bottom-6 md:mx-auto md:shadow-2xl",
            )}
            style={
                isMobile
                    ? undefined
                    : { width: `min(${MAX_PANEL_WIDTH}px, calc(100vw - 3rem))` }
            }
        >
            <div className="flex shrink-0 justify-end px-3 py-2 md:absolute md:right-3 md:top-3 md:z-20 md:p-0">
                <div className="flex shrink-0 items-center gap-1.5">
                    <div className="flex h-7 items-center rounded-full bg-gray-200/70 p-0.5 md:hidden">
                        <button
                            type="button"
                            onClick={() => setMobilePane("document")}
                            className={cn(
                                "h-6 rounded-full px-2 text-[11px] font-medium transition-colors",
                                mobilePane === "document"
                                    ? `${LIQUID_GLASS_SUBTLE_CLASS} text-gray-900`
                                    : "text-gray-500 hover:text-gray-800",
                            )}
                        >
                            Document
                        </button>
                        <button
                            type="button"
                            onClick={() => setMobilePane("details")}
                            className={cn(
                                "h-6 rounded-full px-2 text-[11px] font-medium transition-colors",
                                mobilePane === "details"
                                    ? `${LIQUID_GLASS_SUBTLE_CLASS} text-gray-900`
                                    : "text-gray-500 hover:text-gray-800",
                            )}
                        >
                            Details
                        </button>
                    </div>
                    <CloseButton
                        onClick={() => leaveEdits(onClose)}
                        label="Close panel"
                    />
                </div>
            </div>

            <div
                className="grid min-h-0 flex-1"
                style={{
                    gridTemplateColumns: isMobile
                        ? "minmax(0, 1fr)"
                        : `minmax(${MIN_DOC_COLUMN_WIDTH}px, 1fr) ${RESIZER_WIDTH}px ${dataColumnWidth}px`,
                }}
            >
                <section
                    className={cn(
                        "min-h-0 min-w-0 flex-col md:flex",
                        mobilePane === "document" ? "flex" : "hidden",
                    )}
                >
                    <DocumentPaneTitle
                        filename={selectedFilename}
                        fileType={selectedFileType}
                        versionNumber={selectedVersionNumber}
                    />
                    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                        {selectedViewType === "spreadsheet" ? (
                            <SpreadsheetView
                                rounded="top-right"
                                key={viewerKey}
                                documentId={doc.id}
                                versionId={selectedVersionId}
                                displayUrl={displayUrl}
                            />
                        ) : selectedViewType === "docx" ? (
                            <DocxView
                                rounded="top-right"
                                // A preview until Edit is chosen: the
                                // EigenPal toolbar shows only while editing.
                                toolbarVisible={editingDocx}
                                canEdit={canEditDocx}
                                defaultMode={canEditDocx ? "edit" : "view"}
                                autosave={false}
                                onExportReady={handleExportReady}
                                onSaveStateChange={handleSaveState}
                                onSaveRequest={() => void saveEdits("replace")}
                                filename={selectedFilename}
                                key={viewerKey}
                                documentId={doc.id}
                                versionId={selectedVersionId}
                                displayUrl={displayUrl}
                            />
                        ) : (
                            <PdfView
                                rounded="top-right"
                                key={viewerKey}
                                doc={{
                                    document_id: doc.id,
                                    version_id: selectedVersionId,
                                }}
                                displayUrl={displayUrl}
                            />
                        )}
                    </div>
                </section>

                <div
                    onMouseDown={handleResizeMouseDown}
                    className={cn(
                        "relative z-10 hidden w-1.5 -translate-x-1/2 cursor-col-resize transition-colors md:block",
                        "bg-transparent hover:bg-blue-600/60 active:bg-blue-600",
                    )}
                    title="Resize document panel"
                />

                <aside
                    className={cn(
                        "mt-2 mr-3 ml-5 min-h-0 flex-col md:mt-11",
                        mobilePane === "details" ? "flex" : "hidden md:flex",
                    )}
                >
                    <div className="mb-4 shrink-0">
                        <div className="mb-3 text-xs font-medium text-gray-900">
                            Name
                        </div>
                        {editingName ? (
                            <div className="space-y-1.5">
                                <div className="flex min-h-6 items-center gap-2">
                                    <input
                                        value={nameDraft}
                                        onChange={(e) => {
                                            setNameDraft(e.target.value);
                                            setNameError(null);
                                        }}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault();
                                                void handleSaveName();
                                            }
                                            if (e.key === "Escape") {
                                                setEditingName(false);
                                                setNameError(null);
                                            }
                                        }}
                                        className="h-6 min-w-0 flex-1 border-0 border-b border-gray-300 bg-transparent px-0 text-xs leading-6 text-gray-900 outline-none transition-colors focus:border-gray-500"
                                        autoFocus
                                    />
                                    <button
                                        type="button"
                                        onClick={() => void handleSaveName()}
                                        disabled={savingName}
                                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-white/65 hover:text-gray-900 disabled:cursor-not-allowed disabled:opacity-40"
                                        title="Save name"
                                    >
                                        {savingName ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        ) : (
                                            <Check className="h-3.5 w-3.5" />
                                        )}
                                    </button>
                                </div>
                                {nameError && (
                                    <div className="text-xs text-red-600">
                                        {nameError}
                                    </div>
                                )}
                            </div>
                        ) : (
                            <div className="flex min-h-6 items-center gap-2">
                                <div className="min-w-0 flex-1 truncate text-xs leading-6 text-gray-800">
                                    {selectedFilename}
                                </div>
                                <LockedMark lockedAt={doc.locked_at} />
                                {selectedVersionId && !readOnly && !locked && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setNameDraft(selectedFilename);
                                            setEditingName(true);
                                            setNameError(null);
                                        }}
                                        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-white/65 hover:text-gray-900"
                                        title="Edit name"
                                    >
                                        <Pencil className="h-3.5 w-3.5" />
                                    </button>
                                )}
                            </div>
                        )}
                    </div>

                    <div className="mb-3 shrink-0 text-xs font-medium text-gray-900">
                        Document Data
                    </div>
                    <div className="shrink-0 rounded-xl py-2">
                        <div className="space-y-1.5">
                            <DataRow
                                label="Type"
                                value={selectedFileType ?? "—"}
                            />
                            <DataRow
                                label="Size"
                                value={
                                    selectedSizeBytes != null
                                        ? formatBytes(selectedSizeBytes)
                                        : "—"
                                }
                            />
                            <DataRow
                                label="Version"
                                value={
                                    selectedVersionNumber != null
                                        ? String(selectedVersionNumber)
                                        : "—"
                                }
                            />
                            <DataRow label="Uploaded by" value={ownerLabel} />
                            <DataRow
                                label="Uploaded"
                                value={
                                    selectedUploadedAt
                                        ? formatDateTime(selectedUploadedAt)
                                        : "—"
                                }
                            />
                            {selectedTextLayerWarning && (
                                <p className="flex items-start gap-1.5 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800">
                                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                                    {selectedTextLayerWarning}
                                </p>
                            )}
                        </div>
                        {onOpenDocument && hasEmailLinks(doc) && (
                            <EmailLinksSection
                                doc={doc}
                                onOpenDocument={onOpenDocument}
                            />
                        )}
                    </div>

                    {selectedFileType?.toLowerCase() === "pdf" && (
                        <SignatureDetailsSection
                            documentId={doc.id}
                            versionId={selectedVersionId}
                            expectSignatures={
                                selectedIsCurrent &&
                                (doc.signature_count ?? 0) +
                                    (doc.timestamp_count ?? 0) >
                                    0
                            }
                        />
                    )}

                    {!readOnly && (
                        <>
                            <div className="mb-2 mt-4 shrink-0 text-xs font-medium text-gray-900">
                                Versions
                            </div>
                    <div className="-mx-2 min-h-24 flex-1 overflow-y-auto px-2 py-2">
                            {versionsLoading && versions.length === 0 ? (
                                <div className="space-y-1.5">
                                    {Array.from({
                                        length: versionSkeletonCount(
                                            doc.active_version_number,
                                        ),
                                    }).map((_, index) => (
                                        <VersionUploadSkeleton
                                            key={`version-skeleton-${index}`}
                                        />
                                    ))}
                                </div>
                            ) : orderedVersions.length === 0 ? (
                                <div className="py-2 text-xs text-gray-400">
                                    No version history.
                                </div>
                            ) : (
                                    <div className="space-y-1.5">
                                        {uploading && <VersionUploadSkeleton />}
                                        {orderedVersions.map((version) => {
                                            const title =
                                                versionTitleFor(version);
                                            const filename =
                                                versionFilenameFor(version);
                                            const selected =
                                                selectedVersionId ===
                                                version.id;
                                            const deleted =
                                                version.deleted_at != null;
                                            const versionDeleting =
                                                deletingVersionId ===
                                                version.id;
                                            const versionReplacing =
                                                replacingVersionId ===
                                                version.id;
                                            return (
                                                <div
                                                    key={version.id}
                                                role="button"
                                                tabIndex={0}
                                                onClick={() => {
                                                    if (deleted) return;
                                                    leaveEdits(() => {
                                                        setEditing(false);
                                                        setUnsavedEdits(false);
                                                        onSelectVersion(
                                                            version.id,
                                                            filename,
                                                        );
                                                    });
                                                }}
                                                    onKeyDown={(event) => {
                                                        if (deleted) return;
                                                        if (
                                                            event.key !==
                                                                "Enter" &&
                                                            event.key !== " "
                                                        )
                                                            return;
                                                    event.preventDefault();
                                                    leaveEdits(() => {
                                                        setEditing(false);
                                                        setUnsavedEdits(false);
                                                        onSelectVersion(
                                                            version.id,
                                                            filename,
                                                        );
                                                    });
                                                }}
                                                aria-disabled={deleted}
                                                className={cn(
                                                    `group relative flex w-full flex-col overflow-hidden rounded-lg px-3 py-2 ${LIQUID_GLASS_FLAT_CLASS} ${LIQUID_GLASS_HOVER_CLASS} transition-all`,
                                                    deleted
                                                        ? "cursor-not-allowed opacity-55"
                                                        : "cursor-pointer",
                                                )}
                                            >
                                                <div className="flex min-w-0 items-center gap-1.5">
                                                    <FileTypeIcon
                                                        fileType={filename}
                                                        className="h-3 w-3 shrink-0"
                                                    />
                                                    <div
                                                        className={cn(
                                                            "min-w-0 flex-1 truncate text-xs font-medium text-gray-950",
                                                        )}
                                                    >
                                                        {filename}
                                                    </div>
                                                    <span
                                                        className={cn(
                                                            "inline-flex shrink-0 items-center gap-1 text-[11px] font-normal",
                                                            deleted
                                                                ? "text-gray-300"
                                                                : selected
                                                                  ? "text-blue-500"
                                                                  : "text-gray-400",
                                                        )}
                                                    >
                                                        {selected &&
                                                            !deleted && (
                                                                <Eye className="h-3 w-3" />
                                                            )}
                                                        {title}
                                                    </span>
                                                </div>
                                                <div className="flex min-w-0 items-center gap-2">
                                                    <div className="min-w-0 flex-1 truncate text-[11px] text-gray-400">
                                                        {version.created_at
                                                            ? new Date(
                                                                  version.created_at,
                                                              ).toLocaleString()
                                                            : "—"}
                                                    </div>
                                                        <div
                                                            className={cn(
                                                                "flex h-5 shrink-0 items-center gap-0.5 transition-opacity",
                                                                deleted ||
                                                                    selected
                                                                    ? "opacity-100"
                                                                    : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                                                            )}
                                                    >
                                                        {deleted ? (
                                                            <span className="text-[11px] font-medium text-gray-800">
                                                                Deleted
                                                            </span>
                                                        ) : (
                                                            <>
                                                                <button
                                                                    type="button"
                                                                    onClick={(
                                                                        event,
                                                                    ) => {
                                                                        event.stopPropagation();
                                                                        requestReplaceVersion(
                                                                            version,
                                                                        );
                                                                    }}
                                                                    disabled={
                                                                        locked ||
                                                                        replacingVersionId !=
                                                                            null ||
                                                                        deletingVersionId !=
                                                                            null
                                                                    }
                                                                    className="inline-flex h-5 w-5 items-center justify-center rounded-full text-blue-500 transition-colors hover:bg-blue-50 hover:text-blue-600 disabled:cursor-not-allowed disabled:opacity-40"
                                                                    aria-label={`Replace ${title}`}
                                                                    title="Replace version file"
                                                                >
                                                                    {versionReplacing ? (
                                                                        <Loader2 className="h-3 w-3 animate-spin" />
                                                                    ) : (
                                                                        <Upload className="h-3 w-3" />
                                                                    )}
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={(
                                                                        event,
                                                                    ) => {
                                                                        event.stopPropagation();
                                                                        void onDownloadVersion(
                                                                            doc.id,
                                                                            version.id,
                                                                            filename,
                                                                        );
                                                                    }}
                                                                    className="inline-flex h-5 w-5 items-center justify-center rounded-full text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900"
                                                                    aria-label={`Download ${title}`}
                                                                    title="Download version"
                                                                >
                                                                    <Download className="h-3 w-3" />
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={(
                                                                        event,
                                                                    ) => {
                                                                        event.stopPropagation();
                                                                        requestDeleteVersion(
                                                                            version,
                                                                        );
                                                                    }}
                                                                    disabled={
                                                                        locked ||
                                                                        (canDelete &&
                                                                            activeVersionCount <=
                                                                                1) ||
                                                                        deletingVersionId !=
                                                                            null
                                                                    }
                                                                    className={cn(
                                                                        "inline-flex h-5 w-5 items-center justify-center rounded-full text-red-500 transition-colors hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-40",
                                                                        !canDelete &&
                                                                            "cursor-not-allowed opacity-40 hover:bg-transparent hover:text-red-500",
                                                                    )}
                                                                    aria-label={`Delete ${title}`}
                                                                    title={
                                                                        canDelete
                                                                            ? "Delete version"
                                                                            : "Only the person who uploaded this document can delete its versions"
                                                                    }
                                                                >
                                                                    {versionDeleting ? (
                                                                        <Loader2 className="h-3 w-3 animate-spin" />
                                                                    ) : (
                                                                        <Trash2 className="h-3 w-3" />
                                                                    )}
                                                                </button>
                                                            </>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                    </div>
                                )}
                            </div>
                        </>
                    )}

                    {uploadError && (
                        <div className="mx-4 mb-2 flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-gray-900">
                            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-red-600" />
                            <span>{uploadError}</span>
                        </div>
                    )}

                    {readOnly ? (
                        // No versions list fills the column, so the actions
                        // are pinned to the bottom themselves.
                        <div className="mt-auto flex shrink-0 items-center justify-between gap-2 py-3">
                            <PillButtonUI
                                tone="white"
                                size="normal"
                                onClick={() => void onDownloadDocument(doc.id)}
                                className={onAdd ? undefined : "ml-auto"}
                            >
                                <Download className="h-3.5 w-3.5 shrink-0" />
                                Download
                            </PillButtonUI>
                            {onAdd && (
                                <PillButtonUI
                                    tone="blue"
                                    size="normal"
                                    onClick={() => onAdd(doc)}
                                >
                                    <Plus className="h-3.5 w-3.5 shrink-0" />
                                    {addLabel}
                                </PillButtonUI>
                            )}
                        </div>
                    ) : (
                        // Two rows of full-width buttons: the column is too
                        // narrow for every action side by side, and a row
                        // that wraps on its own leaves them misaligned.
                        <div className="flex shrink-0 flex-col gap-2 py-3">
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept={newVersionAccept}
                                className="hidden"
                                onChange={handleUpload}
                            />
                            <input
                                ref={replaceFileInputRef}
                                type="file"
                                accept={replaceVersionAccept}
                                className="hidden"
                                onChange={handleReplaceFileInputChange}
                            />
                            {editingDocx ? (
                                <>
                                    <div className={FOOTER_ROW_CLASS}>
                                        <PillButtonUI
                                            tone="white"
                                            size="normal"
                                            className={FOOTER_BUTTON_CLASS}
                                            onClick={() =>
                                                leaveEdits(stopEditing)
                                            }
                                            disabled={savingEdits != null}
                                        >
                                            Cancel
                                        </PillButtonUI>
                                        <PillButtonUI
                                            tone="white"
                                            size="normal"
                                            className={FOOTER_BUTTON_CLASS}
                                            onClick={() =>
                                                void saveEdits("replace")
                                            }
                                            disabled={
                                                !unsavedEdits ||
                                                savingEdits != null
                                            }
                                            loading={savingEdits === "replace"}
                                            title="Save the changes to this version"
                                        >
                                            <Save className="h-3.5 w-3.5 shrink-0" />
                                            Save
                                        </PillButtonUI>
                                    </div>
                                    <PillButtonUI
                                        tone="blue"
                                        size="normal"
                                        className="w-full"
                                        onClick={() => void saveEdits("version")}
                                        disabled={
                                            !unsavedEdits || savingEdits != null
                                        }
                                        loading={savingEdits === "version"}
                                    >
                                        <FilePlus2 className="h-3.5 w-3.5 shrink-0" />
                                        Save as new version
                                    </PillButtonUI>
                                </>
                            ) : (
                                <>
                                    {(editableDocx || onSign) && (
                                        <div className={FOOTER_ROW_CLASS}>
                                            {editableDocx && (
                                                <PillButtonUI
                                                    tone="white"
                                                    size="normal"
                                                    className={
                                                        FOOTER_BUTTON_CLASS
                                                    }
                                                    onClick={() =>
                                                        onEdit
                                                            ? onEdit(doc)
                                                            : setEditing(true)
                                                    }
                                                    disabled={
                                                        locked ||
                                                        selectedVersionId ==
                                                            null
                                                    }
                                                >
                                                    <SquarePen className="h-3.5 w-3.5 shrink-0" />
                                                    Edit
                                                </PillButtonUI>
                                            )}
                                            {onSign && (
                                                <PillButtonUI
                                                    tone="white"
                                                    size="normal"
                                                    className={
                                                        FOOTER_BUTTON_CLASS
                                                    }
                                                    onClick={() => onSign(doc)}
                                                >
                                                    <Signature className="h-3.5 w-3.5 shrink-0" />
                                                    Sign
                                                </PillButtonUI>
                                            )}
                                        </div>
                                    )}
                                    <div className="flex gap-2">
                                        <PillButtonUI
                                            tone="white"
                                            size="normal"
                                            aria-label="Delete"
                                            onClick={requestDeleteDocument}
                                            disabled={deletingDocument || locked}
                                            loading={deletingDocument}
                                            className={cn(
                                                "w-8 shrink-0 px-0 text-red-600 has-[svg]:pl-0",
                                                !canDelete &&
                                                    "cursor-not-allowed opacity-45 active:scale-100",
                                            )}
                                            title={
                                                locked
                                                    ? "Unlock the document to delete it"
                                                    : canDelete
                                                      ? "Delete document"
                                                      : "Only the person who uploaded this document can delete it"
                                            }
                                        >
                                            <Trash2
                                                aria-hidden="true"
                                                className="h-3.5 w-3.5 shrink-0"
                                            />
                                        </PillButtonUI>
                                        {onToggleLock && (
                                            <PillButtonUI
                                                tone="white"
                                                size="normal"
                                                aria-label={
                                                    locked ? "Unlock" : "Lock"
                                                }
                                                aria-pressed={locked}
                                                onClick={() => onToggleLock(doc)}
                                                className="w-8 shrink-0 px-0 has-[svg]:pl-0"
                                                title={
                                                    locked
                                                        ? "Unlock the document"
                                                        : "Lock the document against changes"
                                                }
                                            >
                                                {locked ? (
                                                    <Lock
                                                        aria-hidden="true"
                                                        className="h-3.5 w-3.5 shrink-0"
                                                    />
                                                ) : (
                                                    <LockOpen
                                                        aria-hidden="true"
                                                        className="h-3.5 w-3.5 shrink-0"
                                                    />
                                                )}
                                            </PillButtonUI>
                                        )}
                                        <PillButtonUI
                                            tone="blue"
                                            size="normal"
                                            className={FOOTER_BUTTON_CLASS}
                                            onClick={() =>
                                                fileInputRef.current?.click()
                                            }
                                            disabled={uploading || locked}
                                            loading={uploading}
                                        >
                                            <Upload className="h-3.5 w-3.5 shrink-0" />
                                            Upload new version
                                        </PillButtonUI>
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                </aside>
            </div>
            <ConfirmPopup
                open={replaceConfirmOpen}
                title="Replace version?"
                message={`This will wipe ${versionTitleFor(replaceTargetVersion)} and replace it with ${replaceFile?.name ?? "the selected file"}. Save as a new version instead if you want to keep both copies.`}
                confirmLabel="Replace"
                confirmStatus={replacingVersionId != null ? "loading" : "idle"}
                cancelLabel="Cancel"
                onCancel={() => {
                    if (replacingVersionId != null) return;
                    setReplaceConfirmOpen(false);
                    setReplaceTargetVersion(null);
                    setReplaceFile(null);
                }}
                onConfirm={() => void handleConfirmReplaceVersion()}
            />
            <ConfirmPopup
                open={discardThen != null}
                title="Discard changes?"
                message="Your changes to this document have not been saved."
                confirmLabel="Discard"
                confirmVariant="danger"
                cancelLabel="Keep editing"
                onCancel={() => setDiscardThen(null)}
                onConfirm={() => {
                    const then = discardThen;
                    setDiscardThen(null);
                    then?.();
                }}
            />
            <DeleteVersionConfirm
                version={confirmDeleteVersion}
                busy={deletingVersionId != null}
                onConfirm={() => {
                    if (confirmDeleteVersion)
                        void handleDeleteVersion(confirmDeleteVersion.id);
                }}
                onCancel={() => setConfirmDeleteVersion(null)}
            />
            <ConfirmPopup
                open={confirmDeleteDocumentOpen}
                title="Delete document?"
                message={`${selectedFilename} has ${versions.length} versions. Deleting this document will delete all of its versions.`}
                confirmLabel="Delete"
                confirmVariant="danger"
                confirmStatus={
                    deleteDocumentStatus === "deleting"
                        ? "loading"
                        : deleteDocumentStatus === "deleted"
                          ? "complete"
                          : "idle"
                }
                cancelLabel="Cancel"
                onCancel={() => {
                    if (deleteDocumentStatus === "deleting") return;
                    setConfirmDeleteDocumentOpen(false);
                    setDeleteDocumentStatus("idle");
                }}
                onConfirm={() => void handleDeleteDocument()}
            />
        </div>
        </>,
        document.body,
    );
}

function DataRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-2 text-xs">
            <span className="text-gray-600">{label}</span>
            <span className="truncate text-gray-800">{value}</span>
        </div>
    );
}

function VersionUploadSkeleton() {
    return (
        <div className={`rounded-lg px-3 py-2 ${LIQUID_GLASS_FLAT_CLASS}`}>
            <div className="animate-pulse space-y-2">
                <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        <div className="h-3 w-3 shrink-0 rounded bg-gray-200" />
                        <div className="h-3 w-3/5 rounded-full bg-gray-200" />
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        <div className="h-3 w-3 rounded bg-gray-200" />
                        <div className="h-[11px] w-12 rounded-full bg-gray-200" />
                    </div>
                </div>
                <div className="h-2.5 w-2/5 rounded-full bg-gray-200" />
            </div>
        </div>
    );
}

function versionSkeletonCount(activeVersionNumber: number | null | undefined) {
    if (
        typeof activeVersionNumber === "number" &&
        Number.isFinite(activeVersionNumber) &&
        activeVersionNumber > 0
    ) {
        return Math.min(activeVersionNumber, 8);
    }
    return 2;
}

function versionTitleFor(version: DocumentVersion | null) {
    if (!version) return "this version";
    if (
        typeof version.version_number === "number" &&
        version.version_number >= 1
    ) {
        return `Version ${version.version_number}`;
    }
    return "Version";
}

function versionFilenameFor(version: DocumentVersion) {
    if (version.filename?.trim()) return version.filename.trim();
    return version.source === "upload" ? "Original" : "—";
}

function fileTypeForVersion(version: DocumentVersion, fallback: string | null) {
    const name = version.filename?.trim().toLowerCase() ?? "";
    if (name.endsWith(".pdf")) return "pdf";
    if (name.endsWith(".doc") || name.endsWith(".docx")) return "docx";
    return fallback;
}

function filenameExtension(filename: string) {
    const trimmed = filename.trim();
    const dotIndex = trimmed.lastIndexOf(".");
    if (dotIndex <= 0 || dotIndex === trimmed.length - 1) return null;
    return trimmed.slice(dotIndex);
}

function hasExtensionChange(previous: string, next: string) {
    const previousExtension = filenameExtension(previous);
    if (previousExtension == null) return false;
    return (
        filenameExtension(next)?.toLowerCase() !==
        previousExtension.toLowerCase()
    );
}

function formatDateTime(iso: string) {
    return new Date(iso).toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
    });
}
