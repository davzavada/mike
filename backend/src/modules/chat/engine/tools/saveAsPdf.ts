// save_as_pdf: store a project document's current version as a PDF beside it,
// and on request delete the original so the PDF replaces it.
//
// The PDF is the document's stored rendition (the same PDF Mike shows in its
// viewer) or, when there is none yet, a fresh LibreOffice conversion. It is
// stored through the uploads module like any uploaded PDF, in the original's
// folder. The original is deleted only after the PDF was stored, and only
// when the model asks for it (the user asked to replace the file).

import { docxToPdf } from "../../../../lib/convert";
import {
  loadActiveVersion,
  loadOpenDraftVersion,
} from "../../../../lib/documentVersions";
import {
  downloadFile,
  downloadFileIfAvailable,
} from "../../../../lib/storage";
import type { Db } from "../../../../lib/supabase";
import { deleteDocument } from "../../../documents/documents.service";
import { uploadServerFilesToProject } from "../../../uploads/uploads.service";

export const SAVE_AS_PDF_TOOL = {
  type: "function",
  function: {
    name: "save_as_pdf",
    description:
      "Save a project document (Word, Excel, PowerPoint) as a PDF in the same project folder, from its current saved version. Use it when the user asks to convert, export or save a document as PDF. Set replace_original to true only when the user asked to replace the original or delete it after converting; the original is then deleted for good once the PDF is stored. Unsaved draft edits are not included: if the document has an open draft, the tool refuses and the user must first save the draft or use it to replace the original. Only available in a project chat.",
    parameters: {
      type: "object",
      properties: {
        doc_id: {
          type: "string",
          description: "Chat-local ID of the project document to convert.",
        },
        new_filename: {
          type: "string",
          description:
            "Optional name for the PDF. Defaults to the original's name; the extension is always .pdf.",
        },
        replace_original: {
          type: "boolean",
          description:
            "Delete the original document after the PDF is stored. Only when the user asked for it. Defaults to false.",
        },
      },
      required: ["doc_id"],
    },
  },
} as const;

/** The PDF's filename: the given or original stem, made safe, with .pdf. */
export function pdfFilename(name: string): string {
  const clean = name
    .replace(/[\u0000-\u001f\u007f/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.(docx?|xlsx?|xlsm|pptx?|odt|rtf|pdf)$/i, "")
    .slice(0, 200)
    .replace(/[. ]+$/, "");
  return `${clean || "Document"}.pdf`;
}

const CONVERTIBLE = new Set(["docx", "doc"]);

export type SaveAsPdfResult =
  | {
      ok: true;
      file: { filename: string; document_id: string };
      original_deleted: boolean;
      warning?: string;
    }
  | { ok: false; error: string };

export async function saveDocumentAsPdf(
  db: Db,
  args: {
    userId: string;
    userEmail: string | undefined;
    projectId: string;
    documentId: string;
    filename: string;
    newFilename?: string | null;
    replaceOriginal: boolean;
  },
): Promise<SaveAsPdfResult> {
  const { data: doc, error: docError } = await db
    .from("documents")
    .select("id, project_id, folder_id")
    .eq("id", args.documentId)
    .maybeSingle();
  if (docError) throw docError;
  if (!doc || doc.project_id !== args.projectId)
    return {
      ok: false,
      error: "Only documents of this chat's project can be saved as PDF.",
    };

  if (await loadOpenDraftVersion(args.documentId, db))
    return {
      ok: false,
      error:
        "This document has unsaved draft edits. Ask the user to save the draft or use it to replace the original first, then convert again.",
    };

  const active = await loadActiveVersion(args.documentId, db);
  if (!active)
    return { ok: false, error: "The document's current version could not be found." };
  const fileType = (
    active.file_type ??
    /\.([^./\\]+)$/.exec(active.filename ?? args.filename)?.[1] ??
    ""
  ).toLowerCase();
  if (fileType === "pdf")
    return { ok: false, error: "This document is already a PDF." };

  let pdf: Buffer | null = null;
  if (active.pdf_storage_path) {
    const rendition = await downloadFileIfAvailable(active.pdf_storage_path);
    if (rendition) pdf = Buffer.from(rendition);
  }
  if (!pdf) {
    if (!CONVERTIBLE.has(fileType))
      return {
        ok: false,
        error:
          "This document has no PDF version yet; wait until it finishes processing and try again.",
      };
    const raw = await downloadFile(active.storage_path);
    if (!raw)
      return { ok: false, error: "Could not read the document from storage." };
    pdf = await docxToPdf(Buffer.from(raw));
  }

  const uploaded = await uploadServerFilesToProject(db, {
    userId: args.userId,
    userEmail: args.userEmail,
    projectId: args.projectId,
    folderId: (doc.folder_id as string | null) ?? null,
    files: [
      {
        filename: pdfFilename(
          args.newFilename?.trim() || active.filename || args.filename,
        ),
        bytes: pdf,
      },
    ],
  });
  if (!uploaded.ok) {
    if (uploaded.kind === "internal") throw uploaded.error;
    const detail = uploaded.body.detail;
    return {
      ok: false,
      error:
        typeof detail === "string" ? detail : "The PDF could not be stored.",
    };
  }
  const file = uploaded.data.files[0];

  if (!args.replaceOriginal) return { ok: true, file, original_deleted: false };
  const deleted = await deleteDocument(
    args.documentId,
    args.userId,
    db,
    args.userEmail,
  );
  if (deleted.ok) return { ok: true, file, original_deleted: true };
  return {
    ok: true,
    file,
    original_deleted: false,
    warning:
      "kind" in deleted && deleted.kind === "forbidden"
        ? deleted.detail
        : "The PDF was stored, but the original could not be deleted.",
  };
}
