// Assistant drafts: the chat assistant's edit_document writes its tracked
// changes into one open draft per document (a document_versions row with
// is_draft, never the current version). The user then replaces the document
// with the draft, saves it as a new document, or discards it.
//
// Every operation is authorized like resolving an edit: a caller who cannot
// see the document gets 404, one who can see it but not edit it gets 403.

import { randomUUID } from "node:crypto";
import { buildDownloadUrl } from "../../lib/downloadTokens";
import { DOCUMENT_EDIT_FORBIDDEN, DOCUMENT_LOCKED, can } from "../../lib/permissions";
import {
    failure,
    internalFailure,
    ok,
    type ServiceFailure,
    type ServiceResult,
} from "../../lib/serviceResult";
import { convertedPdfKey, docxToPdf } from "../../lib/convert";
import { enqueueConversion } from "../../lib/queue/conversionQueue";
import { reportError } from "../../lib/observability/sentry";
import {
    deleteFileBestEffort,
    downloadFile,
    storageKey,
    uploadFile,
    versionStorageKey,
} from "../../lib/storage";
import { contentSha256 } from "../../lib/documentVersions";
import { DOCUMENT_IN_WORD, reservedInWord } from "../../lib/wordReservations";
import { contentTypeForDocumentType, shouldConvertToPdf } from "../../lib/documentTypes";
import { ensureDocumentAccess, getDocument } from "./documents.access";
import {
    captureInlineDocumentCleanup,
    completeInlineDocumentCleanup,
} from "./documents.cleanupJobs";
import {
    activateDocumentVersion,
    createDocumentVersion,
    updateDocumentVersion,
} from "./documents.lifecycle";
import { loadActiveVersion } from "../../lib/documentVersions";
import { deleteDocumentAndVersionFiles, type Db } from "./documents.shared";

export type DraftState =
    | "draft"
    | "replaced"
    | "overwritten"
    | "saved_as_new"
    | "discarded";

export type DraftView = {
    state: DraftState;
    document_id: string;
    version_id: string;
    filename: string | null;
    download_url: string | null;
    new_document_id: string | null;
};

type DraftRow = {
    id: string;
    document_id: string;
    is_draft: boolean | null;
    deleted_at: string | null;
    draft_saved_as_document_id: string | null;
    storage_path: string | null;
    filename: string | null;
    file_type: string | null;
    size_bytes: number | null;
    content_sha256: string | null;
};

type DocRow = {
    id: string;
    user_id: string | null;
    project_id: string | null;
    org_id?: string | null;
    workflow_id?: string | null;
    folder_id?: string | null;
    library_folder_id?: string | null;
    locked_at?: string | null;
};

type Actor = {
    documentId: string;
    versionId: string;
    userId: string;
    userEmail: string | undefined;
};

const DRAFT_NOT_FOUND = "Draft not found";
const SAVED_AS_NEW = "This draft was already saved as a new document.";
const DISCARDED = "This draft was discarded.";
const ALREADY_REPLACED = "This draft has already replaced the document.";
const DOCX_TYPE =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function draftState(row: DraftRow): DraftState {
    if (row.deleted_at) {
        // Written over the current version: the draft remembers its own document.
        if (row.draft_saved_as_document_id === row.document_id) return "overwritten";
        return row.draft_saved_as_document_id ? "saved_as_new" : "discarded";
    }
    return row.is_draft ? "draft" : "replaced";
}

function toView(row: DraftRow): DraftView {
    const state = draftState(row);
    const live = state === "draft" || state === "replaced";
    return {
        state,
        document_id: row.document_id,
        version_id: row.id,
        filename: row.filename ?? null,
        download_url:
            live && row.storage_path
                ? buildDownloadUrl(
                      row.storage_path,
                      row.filename?.trim() || "Untitled document.docx",
                  )
                : null,
        new_document_id:
            row.draft_saved_as_document_id &&
            row.draft_saved_as_document_id !== row.document_id
                ? row.draft_saved_as_document_id
                : null,
    };
}

/** " (edited)" before the extension: "Lease.docx" → "Lease (edited).docx". */
export function editedFilename(filename: string | null | undefined): string {
    const resolved = filename?.trim() || "Untitled document.docx";
    const dot = resolved.lastIndexOf(".");
    if (dot <= 0) return `${resolved} (edited)`;
    return `${resolved.slice(0, dot)} (edited)${resolved.slice(dot)}`;
}

function requestedFilename(raw: unknown, fallback: string): string {
    if (typeof raw !== "string" || !raw.trim()) return fallback;
    let name = raw.trim().slice(0, 200);
    // Keep the file a .docx even when the user typed only a name.
    const ext = fallback.slice(fallback.lastIndexOf("."));
    if (ext.startsWith(".") && !name.toLowerCase().endsWith(ext.toLowerCase()))
        name = `${name}${ext}`;
    return name;
}

/** Authorize the caller and load the draft's row. */
async function loadAuthorizedDraft(
    db: Db,
    actor: Actor,
): Promise<
    | { ok: true; doc: DocRow; row: DraftRow }
    | ServiceFailure
> {
    const access = await ensureDocumentAccess(
        actor.documentId,
        actor.userId,
        actor.userEmail,
        db,
        {
            select:
                "id, user_id, project_id, org_id, workflow_id, folder_id, library_folder_id, archived_at, locked_at",
        },
    );
    if (!access.ok) {
        if (access.kind === "error") return internalFailure(access.error);
        return failure("not_found", "Document not found");
    }
    if (!can(access.projectRole, "content.edit"))
        return failure("forbidden", DOCUMENT_EDIT_FORBIDDEN);
    const row = await loadDraftRow(db, actor);
    if (!row.ok) return row;
    return { ok: true, doc: access.doc as DocRow, row: row.data };
}

async function loadDraftRow(
    db: Db,
    actor: Pick<Actor, "documentId" | "versionId">,
): Promise<ServiceResult<DraftRow>> {
    const { data, error } = await db
        .from("document_versions")
        .select(
            "id, document_id, is_draft, deleted_at, draft_saved_as_document_id, storage_path, filename, file_type, size_bytes, content_sha256",
        )
        .eq("id", actor.versionId)
        .eq("document_id", actor.documentId)
        .maybeSingle();
    if (error) return internalFailure(error);
    if (!data) return failure("not_found", DRAFT_NOT_FOUND);
    return ok(data as DraftRow);
}

export async function getDraft(
    db: Db,
    actor: Actor,
): Promise<ServiceResult<DraftView>> {
    const loaded = await loadAuthorizedDraft(db, actor);
    if (!loaded.ok) return loaded;
    return ok(toView(loaded.row));
}

/**
 * Make the draft the document's current version. The version it replaces
 * stays as an ordinary older version (a backup the user can go back to).
 */
export async function replaceWithDraft(
    db: Db,
    actor: Actor,
): Promise<ServiceResult<DraftView>> {
    const loaded = await loadAuthorizedDraft(db, actor);
    if (!loaded.ok) return loaded;
    const state = draftState(loaded.row);
    if (state === "replaced") return ok(toView(loaded.row));
    if (state === "overwritten") return failure("conflict", ALREADY_REPLACED);
    if (state === "saved_as_new") return failure("conflict", SAVED_AS_NEW);
    if (state === "discarded") return failure("conflict", DISCARDED);
    // Saving the draft as a new document and discarding it stay open.
    if (loaded.doc.locked_at) return failure("forbidden", DOCUMENT_LOCKED);
    if (await reservedInWord(db, [actor.documentId]))
        return failure("forbidden", DOCUMENT_IN_WORD);

    // activate_document_version clears is_draft in the same transaction.
    const activation = await activateDocumentVersion(
        db,
        actor.documentId,
        actor.versionId,
    );
    if (activation.error) return internalFailure(activation.error);
    const after = await loadDraftRow(db, actor);
    if (!after.ok) return after;
    const afterState = draftState(after.data);
    // Discarded or saved by someone else between the read and the activation.
    if (afterState === "saved_as_new") return failure("conflict", SAVED_AS_NEW);
    if (afterState === "discarded") return failure("conflict", DISCARDED);
    if (!activation.activated || afterState !== "replaced")
        return internalFailure(new Error("draft_activation_failed"));
    return ok(toView(after.data));
}

/**
 * Write the draft over the document's current version, so no new version is
 * added to its history, then close the draft.
 */
export async function overwriteWithDraft(
    db: Db,
    actor: Actor,
): Promise<ServiceResult<DraftView>> {
    const loaded = await loadAuthorizedDraft(db, actor);
    if (!loaded.ok) return loaded;
    const { doc, row } = loaded;
    const state = draftState(row);
    if (state === "overwritten") return ok(toView(row));
    if (state === "saved_as_new") return failure("conflict", SAVED_AS_NEW);
    if (state === "discarded") return failure("conflict", DISCARDED);
    if (state === "replaced") return failure("conflict", ALREADY_REPLACED);
    if (doc.locked_at) return failure("forbidden", DOCUMENT_LOCKED);
    if (await reservedInWord(db, [actor.documentId]))
        return failure("forbidden", DOCUMENT_IN_WORD);
    if (!row.storage_path) return failure("not_found", DRAFT_NOT_FOUND);

    const current = await loadActiveVersion(actor.documentId, db);
    if (!current?.storage_path) return failure("not_found", "Document not found");
    const raw = await downloadFile(row.storage_path);
    if (!raw) return internalFailure(new Error("draft_bytes_unavailable"));

    const fileType = row.file_type || "docx";
    const filename = current.filename?.trim() || row.filename?.trim() || "Untitled document.docx";
    // A new object: the draft's own is cleaned up when the draft closes.
    const slug = randomUUID().replace(/-/g, "");
    const key = versionStorageKey(actor.userId, actor.documentId, slug, filename);
    const pdfKey = convertedPdfKey(actor.userId, actor.documentId, slug);
    try {
        await uploadFile(key, raw, contentTypeForDocumentType(fileType) || DOCX_TYPE);
    } catch (error) {
        return internalFailure(error);
    }
    // The same rendition handling as saving the draft as a new document.
    let pdfStoragePath: string | null = null;
    const deferConversion =
        shouldConvertToPdf(fileType) &&
        process.env.ASYNC_DOCUMENT_CONVERSION === "true";
    if (shouldConvertToPdf(fileType) && !deferConversion) {
        try {
            const pdf = await docxToPdf(Buffer.from(raw));
            await uploadFile(
                pdfKey,
                pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer,
                "application/pdf",
            );
            pdfStoragePath = pdfKey;
        } catch (err) {
            reportError(err, { level: "warning", tags: { stage: "docx-to-pdf" } });
        }
    }
    const updated = await updateDocumentVersion(
        db,
        actor.documentId,
        current.id,
        {
            storage_path: key,
            pdf_storage_path: pdfStoragePath,
            file_type: fileType,
            size_bytes: raw.byteLength,
            page_count: null,
            content_sha256: contentSha256(raw),
        },
        { expectedStoragePath: current.storage_path },
    );
    if (updated.error || !updated.data) {
        if (updated.error) return internalFailure(updated.error);
        await deleteFileBestEffort(key, "draft-overwrite-conflict");
        if (pdfStoragePath) await deleteFileBestEffort(pdfStoragePath, "draft-overwrite-conflict");
        return failure("conflict", "The document changed. Open it again and retry.");
    }
    if (deferConversion) {
        try {
            await enqueueConversion({
                documentId: actor.documentId,
                versionId: current.id,
                userId: actor.userId,
                storagePath: key,
                fileType,
                pdfKey,
                finalizeDocumentStatus: false,
            });
        } catch (err) {
            reportError(err, { level: "warning", tags: { stage: "conversion-enqueue" } });
        }
    }

    const closed = await closeDraft(db, actor, actor.documentId);
    if (!closed.ok) return closed;
    const after = await loadDraftRow(db, actor);
    if (!after.ok) return after;
    return ok(toView(after.data));
}

/**
 * Discard the draft: a soft delete whose objects the version trigger queues
 * for cleanup, exactly like deleting a version. The active version is never
 * touched.
 */
export async function discardDraft(
    db: Db,
    actor: Actor,
): Promise<ServiceResult<DraftView>> {
    const loaded = await loadAuthorizedDraft(db, actor);
    if (!loaded.ok) return loaded;
    const state = draftState(loaded.row);
    if (state === "discarded" || state === "saved_as_new")
        return ok(toView(loaded.row));
    if (state === "overwritten") return failure("conflict", ALREADY_REPLACED);
    if (state === "replaced") return failure("conflict", ALREADY_REPLACED);

    const closed = await closeDraft(db, actor, null);
    if (!closed.ok) return closed;
    const after = await loadDraftRow(db, actor);
    if (!after.ok) return after;
    if (draftState(after.data) === "replaced")
        return failure("conflict", ALREADY_REPLACED);
    return ok(toView(after.data));
}

async function closeDraft(
    db: Db,
    actor: Actor,
    savedAsDocumentId: string | null,
): Promise<ServiceResult<{ kind: string; saved_as_document_id: string | null }>> {
    const keys = await captureInlineDocumentCleanup(db, {
        versionIds: [actor.versionId],
    });
    const { data, error } = await db.rpc("discard_document_draft", {
        p_document_id: actor.documentId,
        p_version_id: actor.versionId,
        p_actor_id: actor.userId,
        p_saved_as_document_id: savedAsDocumentId,
    });
    if (error) return internalFailure(error);
    const result = data as { kind?: string; saved_as_document_id?: string | null } | null;
    if (result?.kind === "doc_not_found" || result?.kind === "version_not_found")
        return failure("not_found", DRAFT_NOT_FOUND);
    if (result?.kind === "discarded") await completeInlineDocumentCleanup(db, keys);
    return ok({
        kind: result?.kind ?? "unknown",
        saved_as_document_id: result?.saved_as_document_id ?? null,
    });
}

/**
 * Save the draft as a NEW document next to the original: the same project
 * and folder, or for a standalone document a standalone document owned by
 * the caller. The draft is then closed and remembers the new document.
 */
export async function saveDraftAsNew(
    db: Db,
    actor: Actor & { filename?: unknown },
): Promise<
    ServiceResult<DraftView & { document?: Record<string, unknown> }>
> {
    const loaded = await loadAuthorizedDraft(db, actor);
    if (!loaded.ok) return loaded;
    const { doc, row } = loaded;
    const state = draftState(row);
    if (state === "saved_as_new") return ok(await withNewDocument(db, actor, toView(row)));
    if (state === "discarded") return failure("conflict", DISCARDED);
    if (state === "replaced" || state === "overwritten") return failure("conflict", ALREADY_REPLACED);
    if (!row.storage_path) return failure("not_found", DRAFT_NOT_FOUND);

    const filename = requestedFilename(actor.filename, editedFilename(row.filename));
    const fileType = row.file_type || "docx";
    const raw = await downloadFile(row.storage_path);
    if (!raw) return internalFailure(new Error("draft_bytes_unavailable"));

    const newDocumentId = randomUUID();
    const key = storageKey(actor.userId, newDocumentId, filename);
    const pdfKey = convertedPdfKey(actor.userId, newDocumentId);
    try {
        await uploadFile(key, raw, contentTypeForDocumentType(fileType) || DOCX_TYPE);
    } catch (error) {
        return internalFailure(error);
    }

    // The same rendition handling a generated .docx gets: inline LibreOffice,
    // or the conversion queue when it owns that work.
    let pdfStoragePath: string | null = null;
    const deferConversion =
        shouldConvertToPdf(fileType) &&
        process.env.ASYNC_DOCUMENT_CONVERSION === "true";
    if (shouldConvertToPdf(fileType) && !deferConversion) {
        try {
            const pdf = await docxToPdf(Buffer.from(raw));
            await uploadFile(
                pdfKey,
                pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer,
                "application/pdf",
            );
            pdfStoragePath = pdfKey;
        } catch (err) {
            // Non-fatal: the new document is usable from its source bytes.
            reportError(err, {
                level: "warning",
                tags: { stage: "docx-to-pdf" },
            });
        }
    }

    const rollback = async () => {
        await deleteFileBestEffort(key, "draft-save-rollback");
        if (pdfStoragePath) await deleteFileBestEffort(pdfStoragePath, "draft-save-rollback");
    };

    const inProject = !!doc.project_id;
    const { error: docError } = await db.from("documents").insert({
        id: newDocumentId,
        project_id: inProject ? doc.project_id : null,
        folder_id: inProject ? (doc.folder_id ?? null) : null,
        org_id: doc.org_id ?? null,
        user_id: actor.userId,
        status: "ready",
        library_kind: "file",
        library_folder_id:
            !inProject && !doc.workflow_id && doc.user_id === actor.userId
                ? (doc.library_folder_id ?? null)
                : null,
    });
    if (docError) {
        await rollback();
        return internalFailure(docError);
    }

    const { data: version, error: versionError } = await createDocumentVersion(db, {
        document_id: newDocumentId,
        storage_path: key,
        pdf_storage_path: pdfStoragePath,
        source: "upload",
        version_number: 1,
        filename,
        file_type: fileType,
        size_bytes: raw.byteLength,
        page_count: null,
        content_sha256: contentSha256(raw),
    });
    if (versionError || !version) {
        await deleteDocumentAndVersionFiles(db, newDocumentId);
        await rollback();
        return internalFailure(versionError ?? new Error("version_insert_returned_no_data"));
    }

    if (deferConversion) {
        try {
            await enqueueConversion({
                documentId: newDocumentId,
                versionId: version.id,
                userId: actor.userId,
                storagePath: key,
                fileType,
                pdfKey,
                finalizeDocumentStatus: false,
            });
        } catch (err) {
            reportError(err, { level: "warning", tags: { stage: "conversion-enqueue" } });
        }
    }

    const closed = await closeDraft(db, actor, newDocumentId);
    if (!closed.ok || closed.data.kind !== "discarded") {
        // Another request closed or replaced the draft first: this copy is
        // not the one the draft points at, so it must not linger.
        await deleteDocumentAndVersionFiles(db, newDocumentId);
        if (!closed.ok) return closed;
        const current = await loadDraftRow(db, actor);
        if (!current.ok) return current;
        const now = draftState(current.data);
        if (now === "saved_as_new") return ok(await withNewDocument(db, actor, toView(current.data)));
        if (now === "replaced") return failure("conflict", ALREADY_REPLACED);
        return failure("conflict", DISCARDED);
    }
    const after = await loadDraftRow(db, actor);
    if (!after.ok) return after;
    return ok(await withNewDocument(db, actor, toView(after.data)));
}

/** Attach the new document in the documents-list shape, when still readable. */
async function withNewDocument(
    db: Db,
    actor: Actor,
    view: DraftView,
): Promise<DraftView & { document?: Record<string, unknown> }> {
    if (!view.new_document_id) return view;
    const result = await getDocument(view.new_document_id, actor.userId, actor.userEmail, db);
    return result.ok ? { ...view, document: result.doc } : view;
}
