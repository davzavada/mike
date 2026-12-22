// What the signing module needs from a document: its current content as a
// PDF, and a way to store the signed PDF as the document's next version.
//
// Signing itself (certificates, CMS, timestamps) lives in modules/signing;
// this file keeps the version lifecycle and its access checks here, where
// every other version is created.

import { docxToPdf } from "../../lib/convert";
import {
    contentSha256,
    loadActiveVersion,
    loadOpenDraftVersion,
} from "../../lib/documentVersions";
import { DOCUMENT_EDIT_FORBIDDEN, DOCUMENT_LOCKED, can } from "../../lib/permissions";
import {
    failure,
    internalFailure,
    ok,
    type ServiceResult,
} from "../../lib/serviceResult";
import {
    downloadFile,
    downloadFileIfAvailable,
    uploadFile,
    versionStorageKey,
} from "../../lib/storage";
import type { Db } from "../../lib/supabase";
import { DOCUMENT_IN_WORD, reservedInWord } from "../../lib/wordReservations";
import { ensureDocumentAccess } from "./documents.access";
import { createDocumentVersion } from "./documents.lifecycle";
import { recordVersionSignatures } from "./documents.signatures";

export type PdfForSigning = {
    document_id: string;
    /** The version the PDF was read from. */
    version_id: string;
    filename: string;
    pdf: Buffer;
    /**
     * The stored file is itself a PDF, so a signed copy can become the
     * document's next version. A Word document's PDF is only a rendition:
     * its signed form has to be stored as a separate document.
     */
    is_pdf: boolean;
    can_edit: boolean;
    /** Locked against changes: it can be signed only as a separate copy. */
    locked: boolean;
    project_id: string | null;
    folder_id: string | null;
    org_id: string | null;
};

const SIGNING_SELECT =
    "id, user_id, project_id, org_id, workflow_id, folder_id, current_version_id, archived_at, locked_at";
const CONVERTIBLE = new Set(["docx", "doc"]);
const OPEN_DRAFT_DETAIL =
    "This document has unsaved draft edits. Save or discard the draft first.";

function toArrayBuffer(bytes: Buffer): ArrayBuffer {
    return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
}

export async function loadPdfForSigning(
    db: Db,
    params: { documentId: string; userId: string; userEmail: string | undefined },
): Promise<ServiceResult<PdfForSigning>> {
    const access = await ensureDocumentAccess(
        params.documentId,
        params.userId,
        params.userEmail,
        db,
        { select: SIGNING_SELECT },
    );
    if (!access.ok) {
        if (access.kind === "error") return internalFailure(access.error);
        return failure("not_found", "Document not found");
    }
    if (await loadOpenDraftVersion(params.documentId, db))
        return failure("conflict", OPEN_DRAFT_DETAIL);

    const active = await loadActiveVersion(params.documentId, db);
    if (!active) return failure("not_found", "Document not found");
    const filename = active.filename?.trim() || "Document";
    const fileType = (
        active.file_type ??
        /\.([^./\\]+)$/.exec(filename)?.[1] ??
        ""
    ).toLowerCase();

    let pdf: Buffer | null = null;
    if (fileType === "pdf") {
        const raw = await downloadFile(active.storage_path);
        if (raw) pdf = Buffer.from(raw);
    } else {
        if (active.pdf_storage_path) {
            const rendition = await downloadFileIfAvailable(
                active.pdf_storage_path,
            );
            if (rendition) pdf = Buffer.from(rendition);
        }
        if (!pdf && CONVERTIBLE.has(fileType)) {
            const raw = await downloadFile(active.storage_path);
            if (raw) pdf = await docxToPdf(Buffer.from(raw));
        }
        if (!pdf)
            return failure(
                "conflict",
                "This document has no PDF version to sign yet. Wait until it finishes processing and try again.",
            );
    }
    if (!pdf)
        return failure("unavailable", "The document could not be read from storage.");

    const doc = access.doc as typeof access.doc & { folder_id?: string | null };
    return ok({
        document_id: params.documentId,
        version_id: active.id,
        filename,
        pdf,
        is_pdf: fileType === "pdf",
        can_edit: can(access.projectRole, "content.edit"),
        locked: !!access.doc.locked_at,
        project_id: doc.project_id ?? null,
        folder_id: doc.folder_id ?? null,
        org_id: doc.org_id ?? null,
    });
}

export type StoredPdf = {
    /** The version that was read: the one asked for, or the current one. */
    version_id: string;
    /** The stored file, or null when it is not a PDF or too large to check. */
    pdf: Buffer | null;
};

const MAX_READABLE_PDF_BYTES = 100 * 1024 * 1024;

/**
 * The stored bytes of a version, for reading the signatures they carry.
 * Unlike `loadPdfForSigning` this never renders a PDF from another format:
 * a rendition made here carries no signatures.
 */
export async function loadStoredPdf(
    db: Db,
    params: {
        documentId: string;
        userId: string;
        userEmail: string | undefined;
        /** Null for the document's current version. */
        versionId: string | null;
    },
): Promise<ServiceResult<StoredPdf>> {
    const access = await ensureDocumentAccess(
        params.documentId,
        params.userId,
        params.userEmail,
        db,
    );
    if (!access.ok) {
        if (access.kind === "error") return internalFailure(access.error);
        return failure("not_found", "Document not found");
    }
    const version = await loadActiveVersion(params.documentId, db, params.versionId);
    if (!version) return failure("not_found", "Document not found");
    const fileType = (
        version.file_type ??
        /\.([^./\\]+)$/.exec(version.filename ?? "")?.[1] ??
        ""
    ).toLowerCase();
    if (
        fileType !== "pdf" ||
        (version.size_bytes ?? 0) > MAX_READABLE_PDF_BYTES
    )
        return ok({ version_id: version.id, pdf: null });
    const raw = await downloadFile(version.storage_path);
    if (!raw)
        return failure("unavailable", "The document could not be read from storage.");
    return ok({
        version_id: version.id,
        pdf: raw.byteLength > MAX_READABLE_PDF_BYTES ? null : Buffer.from(raw),
    });
}

export type SignedVersion = {
    id: string;
    version_number: number;
    filename: string;
};

/**
 * Stores a signed PDF as the document's next version. `expectedVersionId`
 * is the version that was signed: if the document has moved on since, the
 * signature belongs to content that is no longer current and nothing is
 * stored.
 */
export async function saveSignedPdfVersion(
    db: Db,
    params: {
        documentId: string;
        userId: string;
        userEmail: string | undefined;
        expectedVersionId: string;
        pdf: Buffer;
    },
): Promise<ServiceResult<SignedVersion>> {
    const access = await ensureDocumentAccess(
        params.documentId,
        params.userId,
        params.userEmail,
        db,
        { select: SIGNING_SELECT },
    );
    if (!access.ok) {
        if (access.kind === "error") return internalFailure(access.error);
        return failure("not_found", "Document not found");
    }
    if (!can(access.projectRole, "content.edit"))
        return failure("forbidden", DOCUMENT_EDIT_FORBIDDEN);
    // A signed copy stored as a separate document does not come through here.
    if (access.doc.locked_at) return failure("forbidden", DOCUMENT_LOCKED);
    if (await reservedInWord(db, [params.documentId]))
        return failure("forbidden", DOCUMENT_IN_WORD);
    if (await loadOpenDraftVersion(params.documentId, db))
        return failure("conflict", OPEN_DRAFT_DETAIL);

    const active = await loadActiveVersion(params.documentId, db);
    if (!active) return failure("not_found", "Document not found");
    if (active.id !== params.expectedVersionId)
        return failure(
            "conflict",
            "The document changed while it was being signed. Open it again and sign the current version.",
        );
    const filename = active.filename?.trim() || "Document.pdf";

    const key = versionStorageKey(
        params.userId,
        params.documentId,
        crypto.randomUUID().replace(/-/g, ""),
        filename,
    );
    try {
        await uploadFile(key, toArrayBuffer(params.pdf), "application/pdf");
    } catch (error) {
        return internalFailure(error);
    }
    const { data: version, error } = await createDocumentVersion(db, {
        document_id: params.documentId,
        storage_path: key,
        pdf_storage_path: key,
        source: "signed",
        filename,
        file_type: "pdf",
        size_bytes: params.pdf.byteLength,
        page_count: active.page_count,
        textless_page_count: active.textless_page_count,
        content_sha256: contentSha256(params.pdf),
    });
    if (error || !version)
        return internalFailure(
            error ?? new Error("version_insert_returned_no_data"),
        );
    // The files list marks the document as signed from this row. The text
    // extraction job counts again later; storing it now shows the mark at once.
    await recordVersionSignatures(db, version.id, params.pdf);
    return ok({
        id: version.id,
        version_number: version.version_number,
        filename: version.filename,
    });
}
