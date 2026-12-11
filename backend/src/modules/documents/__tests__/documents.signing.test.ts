import { beforeEach, describe, expect, it, vi } from "vitest";
import { signedPdfBytes } from "../../../__tests__/helpers/signedPdfBytes";
import { tableDb } from "../../../__tests__/helpers/tableDb";

const mocks = vi.hoisted(() => ({
    ensureDocumentAccess: vi.fn(),
    loadActiveVersion: vi.fn(),
    loadOpenDraftVersion: vi.fn(),
    downloadFile: vi.fn(),
    downloadFileIfAvailable: vi.fn(),
    uploadFile: vi.fn(),
    docxToPdf: vi.fn(),
    createDocumentVersion: vi.fn(),
}));

vi.mock("../documents.access", () => ({
    ensureDocumentAccess: mocks.ensureDocumentAccess,
}));
vi.mock("../documents.lifecycle", () => ({
    createDocumentVersion: mocks.createDocumentVersion,
}));
vi.mock("../../../lib/documentVersions", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../../lib/documentVersions")>()),
    loadActiveVersion: mocks.loadActiveVersion,
    loadOpenDraftVersion: mocks.loadOpenDraftVersion,
}));
vi.mock("../../../lib/storage", () => ({
    downloadFile: mocks.downloadFile,
    downloadFileIfAvailable: mocks.downloadFileIfAvailable,
    uploadFile: mocks.uploadFile,
    versionStorageKey: (userId: string, documentId: string, slug: string) =>
        `documents/${userId}/${documentId}/versions/${slug}.pdf`,
}));
vi.mock("../../../lib/convert", () => ({ docxToPdf: mocks.docxToPdf }));

import {
    loadPdfForSigning,
    loadStoredPdf,
    saveSignedPdfVersion,
} from "../documents.signing";

// The one table this code writes itself; everything else goes through the
// mocked helpers above.
const store = tableDb({ document_version_signatures: [] });
const db = store.db;
const params = { documentId: "doc-1", userId: "user-1", userEmail: "a@example.com" };
const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

function access(projectRole: "owner" | "editor" | "viewer" = "editor") {
    return {
        ok: true,
        isCreator: true,
        projectRole,
        doc: {
            id: "doc-1",
            user_id: "user-1",
            project_id: "project-1",
            org_id: "org-1",
            folder_id: "folder-1",
        },
    };
}

function version(patch: Record<string, unknown> = {}) {
    return {
        id: "version-1",
        storage_path: "stored/original.pdf",
        pdf_storage_path: "stored/original.pdf",
        filename: "Smlouva.pdf",
        file_type: "pdf",
        page_count: 3,
        textless_page_count: 0,
        ...patch,
    };
}

beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.ensureDocumentAccess.mockResolvedValue(access());
    mocks.loadOpenDraftVersion.mockResolvedValue(null);
    mocks.loadActiveVersion.mockResolvedValue(version());
    mocks.downloadFile.mockResolvedValue(bytes("%PDF-original"));
    mocks.uploadFile.mockResolvedValue(undefined);
    mocks.createDocumentVersion.mockResolvedValue({
        data: { id: "version-2", version_number: 2, filename: "Smlouva.pdf" },
        error: null,
    });
});

describe("loadPdfForSigning", () => {
    it("returns a PDF document's own bytes", async () => {
        const result = await loadPdfForSigning(db, params);
        expect(result).toMatchObject({
            ok: true,
            data: {
                document_id: "doc-1",
                version_id: "version-1",
                filename: "Smlouva.pdf",
                is_pdf: true,
                can_edit: true,
                project_id: "project-1",
                folder_id: "folder-1",
                org_id: "org-1",
            },
        });
        expect(result.ok && result.data.pdf.toString()).toBe("%PDF-original");
        expect(mocks.downloadFile).toHaveBeenCalledWith("stored/original.pdf");
    });

    it("returns a Word document's PDF rendition, converting when there is none", async () => {
        mocks.loadActiveVersion.mockResolvedValue(
            version({
                storage_path: "stored/original.docx",
                pdf_storage_path: "stored/rendition.pdf",
                filename: "Smlouva.docx",
                file_type: "docx",
            }),
        );
        mocks.downloadFileIfAvailable.mockResolvedValue(bytes("%PDF-rendition"));
        const rendition = await loadPdfForSigning(db, params);
        expect(rendition).toMatchObject({ ok: true, data: { is_pdf: false } });
        expect(rendition.ok && rendition.data.pdf.toString()).toBe("%PDF-rendition");

        mocks.downloadFileIfAvailable.mockResolvedValue(null);
        mocks.downloadFile.mockResolvedValue(bytes("docx bytes"));
        mocks.docxToPdf.mockResolvedValue(Buffer.from("%PDF-converted"));
        const converted = await loadPdfForSigning(db, params);
        expect(converted.ok && converted.data.pdf.toString()).toBe("%PDF-converted");
    });

    it("tells a reader they cannot edit, without hiding the document", async () => {
        mocks.ensureDocumentAccess.mockResolvedValue(access("viewer"));
        expect(await loadPdfForSigning(db, params)).toMatchObject({
            ok: true,
            data: { can_edit: false },
        });
    });

    it.each([
        ["a document the caller cannot see", () => mocks.ensureDocumentAccess.mockResolvedValue({ ok: false, kind: "forbidden" }), "not_found"],
        ["an open draft", () => mocks.loadOpenDraftVersion.mockResolvedValue(version()), "conflict"],
        ["a missing version", () => mocks.loadActiveVersion.mockResolvedValue(null), "not_found"],
        ["bytes missing from storage", () => mocks.downloadFile.mockResolvedValue(null), "unavailable"],
        [
            "a file with no PDF form",
            () => {
                mocks.loadActiveVersion.mockResolvedValue(
                    version({ file_type: "xlsx", filename: "Tabulka.xlsx", pdf_storage_path: null }),
                );
            },
            "conflict",
        ],
    ])("refuses %s", async (_name, arrange, kind) => {
        arrange();
        expect(await loadPdfForSigning(db, params)).toMatchObject({ ok: false, kind });
    });
});

describe("saveSignedPdfVersion", () => {
    const save = (patch: Record<string, unknown> = {}) =>
        saveSignedPdfVersion(db, {
            ...params,
            expectedVersionId: "version-1",
            pdf: Buffer.from("%PDF-signed"),
            ...patch,
        });

    it("refuses a locked document before anything is stored", async () => {
        const locked = access();
        mocks.ensureDocumentAccess.mockResolvedValue({
            ...locked,
            doc: { ...locked.doc, locked_at: "2026-12-10T10:00:00.000Z" },
        });
        expect(await save()).toEqual({
            ok: false,
            kind: "forbidden",
            detail: "This document is locked. Unlock it before changing it.",
        });
        expect(mocks.uploadFile).not.toHaveBeenCalled();
        expect(mocks.createDocumentVersion).not.toHaveBeenCalled();
    });

    it("stores the signed bytes as the next version", async () => {
        expect(await save()).toEqual({
            ok: true,
            data: { id: "version-2", version_number: 2, filename: "Smlouva.pdf" },
        });
        const [key, stored, contentType] = mocks.uploadFile.mock.calls[0];
        expect(key).toMatch(/^documents\/user-1\/doc-1\/versions\/[0-9a-f]{32}\.pdf$/);
        expect(Buffer.from(stored).toString()).toBe("%PDF-signed");
        expect(contentType).toBe("application/pdf");
        expect(mocks.createDocumentVersion).toHaveBeenCalledWith(
            db,
            expect.objectContaining({
                document_id: "doc-1",
                storage_path: key,
                pdf_storage_path: key,
                source: "signed",
                filename: "Smlouva.pdf",
                file_type: "pdf",
                size_bytes: 11,
                page_count: 3,
            }),
        );
    });

    it("notes the signatures the stored file carries, for the files list", async () => {
        store.tables.document_version_signatures.length = 0;
        await save({ pdf: signedPdfBytes(["ETSI.CAdES.detached", "ETSI.RFC3161"]) });
        expect(store.tables.document_version_signatures).toMatchObject([
            { version_id: "version-2", signature_count: 1, timestamp_count: 1 },
        ]);
    });

    it.each([
        ["a reader", () => mocks.ensureDocumentAccess.mockResolvedValue(access("viewer")), "forbidden"],
        ["a document that moved on since it was signed", () => mocks.loadActiveVersion.mockResolvedValue(version({ id: "version-9" })), "conflict"],
        ["an open draft", () => mocks.loadOpenDraftVersion.mockResolvedValue(version()), "conflict"],
        ["a document the caller cannot see", () => mocks.ensureDocumentAccess.mockResolvedValue({ ok: false, kind: "not_found" }), "not_found"],
    ])("stores nothing for %s", async (_name, arrange, kind) => {
        arrange();
        expect(await save()).toMatchObject({ ok: false, kind });
        expect(mocks.uploadFile).not.toHaveBeenCalled();
        expect(mocks.createDocumentVersion).not.toHaveBeenCalled();
    });

    it("reports a failed insert", async () => {
        mocks.createDocumentVersion.mockResolvedValue({
            data: null,
            error: { message: "insert failed" },
        });
        expect(await save()).toMatchObject({ ok: false, kind: "error" });
    });
});

describe("loadStoredPdf", () => {
    const wanted = { ...params, versionId: "version-7" };

    it("returns the stored bytes of the version asked for, to anyone who may read it", async () => {
        mocks.ensureDocumentAccess.mockResolvedValue(access("viewer"));
        mocks.loadActiveVersion.mockResolvedValue(version({ id: "version-7" }));
        const result = await loadStoredPdf(db, wanted);
        expect(result.ok && result.data.version_id).toBe("version-7");
        expect(result.ok && result.data.pdf?.toString()).toBe("%PDF-original");
        expect(mocks.loadActiveVersion).toHaveBeenCalledWith("doc-1", db, "version-7");
        // An open draft does not stand in the way of reading signatures.
        expect(mocks.loadOpenDraftVersion).not.toHaveBeenCalled();
    });

    it("reads the current version when none is named", async () => {
        await loadStoredPdf(db, { ...params, versionId: null });
        expect(mocks.loadActiveVersion).toHaveBeenCalledWith("doc-1", db, null);
    });

    it("returns no bytes for another format or an oversized file, without rendering a PDF", async () => {
        mocks.loadActiveVersion.mockResolvedValue(
            version({
                storage_path: "stored/original.docx",
                pdf_storage_path: "stored/rendition.pdf",
                filename: "Smlouva.docx",
                file_type: "docx",
            }),
        );
        expect(await loadStoredPdf(db, wanted)).toEqual({
            ok: true,
            data: { version_id: "version-1", pdf: null },
        });
        mocks.loadActiveVersion.mockResolvedValue(version({ size_bytes: 200 * 1024 * 1024 }));
        expect(await loadStoredPdf(db, wanted)).toMatchObject({ ok: true, data: { pdf: null } });
        expect(mocks.downloadFile).not.toHaveBeenCalled();
        expect(mocks.downloadFileIfAvailable).not.toHaveBeenCalled();
        expect(mocks.docxToPdf).not.toHaveBeenCalled();
    });

    it("goes by the extension when the version records no type", async () => {
        mocks.loadActiveVersion.mockResolvedValue(
            version({ file_type: null, filename: "Plná moc.PDF" }),
        );
        const result = await loadStoredPdf(db, wanted);
        expect(result.ok && result.data.pdf).not.toBeNull();
    });

    it("hides a document the caller cannot read, and a version that is not its own", async () => {
        mocks.ensureDocumentAccess.mockResolvedValue({ ok: false, kind: "forbidden" });
        expect(await loadStoredPdf(db, wanted)).toEqual({
            ok: false,
            kind: "not_found",
            detail: "Document not found",
        });
        expect(mocks.loadActiveVersion).not.toHaveBeenCalled();

        mocks.ensureDocumentAccess.mockResolvedValue(access());
        mocks.loadActiveVersion.mockResolvedValue(null);
        expect(await loadStoredPdf(db, wanted)).toMatchObject({ ok: false, kind: "not_found" });
    });

    it("reports storage that does not have the file", async () => {
        mocks.downloadFile.mockResolvedValue(null);
        expect(await loadStoredPdf(db, wanted)).toMatchObject({
            ok: false,
            kind: "unavailable",
        });
    });
});
