import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadActiveVersion: vi.fn(),
  loadOpenDraftVersion: vi.fn(),
  downloadFile: vi.fn(),
  downloadFileIfAvailable: vi.fn(),
  docxToPdf: vi.fn(),
  uploadServerFilesToProject: vi.fn(),
  deleteDocument: vi.fn(),
}));

vi.mock("../../../../lib/documentVersions", () => ({
  loadActiveVersion: mocks.loadActiveVersion,
  loadOpenDraftVersion: mocks.loadOpenDraftVersion,
}));
vi.mock("../../../../lib/storage", () => ({
  downloadFile: mocks.downloadFile,
  downloadFileIfAvailable: mocks.downloadFileIfAvailable,
}));
vi.mock("../../../../lib/convert", () => ({ docxToPdf: mocks.docxToPdf }));
vi.mock("../../../uploads/uploads.service", () => ({
  uploadServerFilesToProject: mocks.uploadServerFilesToProject,
}));
vi.mock("../../../documents/documents.service", () => ({
  deleteDocument: mocks.deleteDocument,
}));

import { pdfFilename, saveDocumentAsPdf } from "./saveAsPdf";
import type { Db } from "../../../../lib/supabase";

function dbWith(doc: Record<string, unknown> | null): Db {
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: doc, error: null }),
  };
  return { from: () => chain } as unknown as Db;
}

const ARGS = {
  userId: "user-1",
  userEmail: "user@example.test",
  projectId: "project-1",
  documentId: "doc-1",
  filename: "Term sheet - WhatsApp.docx",
  replaceOriginal: false,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.loadOpenDraftVersion.mockResolvedValue(null);
  mocks.loadActiveVersion.mockResolvedValue({
    id: "v-1",
    storage_path: "u/doc-1/source.docx",
    pdf_storage_path: "u/doc-1/rendition.pdf",
    filename: "Term sheet - WhatsApp.docx",
    file_type: "docx",
  });
  mocks.downloadFileIfAvailable.mockResolvedValue(
    new TextEncoder().encode("%PDF-rendition").buffer,
  );
  mocks.uploadServerFilesToProject.mockResolvedValue({
    ok: true,
    data: {
      session_id: "s-1",
      files: [{ filename: "Term sheet - WhatsApp.pdf", document_id: "doc-2" }],
    },
  });
  mocks.deleteDocument.mockResolvedValue({ ok: true });
});

describe("pdfFilename", () => {
  it("swaps the extension for .pdf and keeps the name", () => {
    expect(pdfFilename("Term sheet - WhatsApp.docx")).toBe(
      "Term sheet - WhatsApp.pdf",
    );
    expect(pdfFilename("Memo")).toBe("Memo.pdf");
    expect(pdfFilename("a/b\\c.pdf")).toBe("a b c.pdf");
    expect(pdfFilename("  ")).toBe("Document.pdf");
  });
});

describe("saveDocumentAsPdf", () => {
  it("stores the rendition beside the original and keeps the original", async () => {
    const result = await saveDocumentAsPdf(
      dbWith({ id: "doc-1", project_id: "project-1", folder_id: "folder-1" }),
      ARGS,
    );
    expect(result).toEqual({
      ok: true,
      file: { filename: "Term sheet - WhatsApp.pdf", document_id: "doc-2" },
      original_deleted: false,
    });
    const upload = mocks.uploadServerFilesToProject.mock.calls[0][1];
    expect(upload).toMatchObject({ projectId: "project-1", folderId: "folder-1" });
    expect(upload.files[0].filename).toBe("Term sheet - WhatsApp.pdf");
    expect(upload.files[0].bytes.toString()).toBe("%PDF-rendition");
    expect(mocks.docxToPdf).not.toHaveBeenCalled();
    expect(mocks.deleteDocument).not.toHaveBeenCalled();
  });

  it("converts when there is no rendition and deletes the original on request", async () => {
    mocks.downloadFileIfAvailable.mockResolvedValue(null);
    mocks.downloadFile.mockResolvedValue(new TextEncoder().encode("docx").buffer);
    mocks.docxToPdf.mockResolvedValue(Buffer.from("%PDF-converted"));
    const result = await saveDocumentAsPdf(
      dbWith({ id: "doc-1", project_id: "project-1", folder_id: null }),
      { ...ARGS, replaceOriginal: true },
    );
    expect(result).toMatchObject({ ok: true, original_deleted: true });
    expect(mocks.docxToPdf).toHaveBeenCalled();
    expect(mocks.deleteDocument).toHaveBeenCalledWith(
      "doc-1",
      "user-1",
      expect.anything(),
      "user@example.test",
    );
    // The original is deleted only after the PDF was stored.
    expect(mocks.uploadServerFilesToProject.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.deleteDocument.mock.invocationCallOrder[0],
    );
  });

  it("keeps the original when the PDF could not be stored", async () => {
    mocks.uploadServerFilesToProject.mockResolvedValue({
      ok: false,
      kind: "http",
      status: 403,
      body: { detail: "You cannot upload to this project." },
    });
    const result = await saveDocumentAsPdf(
      dbWith({ id: "doc-1", project_id: "project-1", folder_id: null }),
      { ...ARGS, replaceOriginal: true },
    );
    expect(result).toEqual({ ok: false, error: "You cannot upload to this project." });
    expect(mocks.deleteDocument).not.toHaveBeenCalled();
  });

  it("refuses documents outside the project, open drafts and PDFs", async () => {
    expect(
      await saveDocumentAsPdf(
        dbWith({ id: "doc-1", project_id: "other", folder_id: null }),
        ARGS,
      ),
    ).toMatchObject({ ok: false });

    mocks.loadOpenDraftVersion.mockResolvedValueOnce({ id: "draft" });
    expect(
      await saveDocumentAsPdf(
        dbWith({ id: "doc-1", project_id: "project-1", folder_id: null }),
        ARGS,
      ),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/draft/) });

    mocks.loadActiveVersion.mockResolvedValueOnce({
      id: "v-1",
      storage_path: "x.pdf",
      pdf_storage_path: null,
      filename: "x.pdf",
      file_type: "pdf",
    });
    expect(
      await saveDocumentAsPdf(
        dbWith({ id: "doc-1", project_id: "project-1", folder_id: null }),
        ARGS,
      ),
    ).toMatchObject({ ok: false, error: expect.stringMatching(/already a PDF/) });
    expect(mocks.uploadServerFilesToProject).not.toHaveBeenCalled();
  });
});
