// save_as_pdf: store a project document's current version as a PDF beside it.
//
// The PDF is the document's stored rendition (the same PDF Mike shows in its
// viewer) or, when there is none yet, a fresh LibreOffice conversion. It is
// stored through the uploads module like any uploaded PDF, in the original's
// folder. Nothing is deleted here: the chat card for the new PDF offers to
// replace the original, which deletes it only once the user confirms.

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
import { uploadServerFilesToProject } from "../../../uploads/uploads.service";

export const SAVE_AS_PDF_TOOL = {
  type: "function",
  function: {
    name: "save_as_pdf",
    description:
      "Save a project document (Word, Excel, PowerPoint) as a PDF in the same project folder, from its current saved version. Use it when the user asks to convert, export or save a document as PDF, including when they ask to replace the original with the PDF. The original is never deleted by this tool: the PDF's card in the chat has a Replace original button that deletes the original after the user confirms. If the user asked to replace the original, tell them to click it. Unsaved draft edits are not included: if the document has an open draft, the tool refuses and the user must first save the draft or use it to replace the original. Only available in a project chat.",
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
      file: { filename: string; document_id: string; version_id: string };
      /** The converted document, for the card's Replace original. */
      original: { document_id: string; filename: string };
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
  return {
    ok: true,
    file: uploaded.data.files[0],
    original: {
      document_id: args.documentId,
      filename: active.filename || args.filename,
    },
  };
}
