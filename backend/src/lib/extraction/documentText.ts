import { extractDocxBodyText } from "../docxTrackedChanges";
import { extractPdfTextForIndex } from "../pdfText";
import { docxToPdf } from "../convert";
import { extractPresentationText } from "../officeText";
import { spreadsheetToLLMText } from "../spreadsheet";
import {
  documentSuffix,
  isEmailDocumentType,
  isPlainTextDocumentType,
  isSpreadsheetDocumentType,
  requiresLibreOfficeTextExtraction,
} from "../documentTypes";
import { parseEmailFile } from "../emailFile";
import { plainTextDocumentText } from "../plainTextDocument";

type ExtractedText = { text: string; textlessPageCount: number | null };

function emailHeader(
  email: Awaited<ReturnType<typeof parseEmailFile>>,
  attachments: string,
) {
  return [
    ["Subject", email.subject],
    ["From", email.from],
    ["To", email.to],
    ["Cc", email.cc],
    ["Bcc", email.bcc],
    ["Reply-To", email.replyTo],
    ["Date", email.date],
    ["Attachments", attachments],
  ]
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`)
    .join("\n");
}

/**
 * An email whose attachments are documents of their own: its headers and
 * body, with the attachments named. The model reads each attachment by
 * opening that document, where its pages and OCR state are its own.
 */
async function extractEmailMessageText(
  raw: ArrayBuffer,
  type: string,
): Promise<ExtractedText> {
  const email = await parseEmailFile(`message.${type}`, Buffer.from(raw));
  const separate = [
    ...email.attachments.map((attachment) => attachment.filename),
    ...email.attachedMessages.map((message) => message.filename),
  ];
  const attachments = [
    ...(separate.length
      ? [`${separate.join(", ")} (each a separate document)`]
      : []),
    ...email.skippedAttachments.map((name) => `${name} (not read)`),
  ].join(", ");
  return {
    text: `${emailHeader(email, attachments)}\n\n${email.text}`.trim(),
    textlessPageCount: null,
  };
}

/**
 * An older email's text: its headers and body, then the text of each
 * attachment under a line naming it. The order matches the email's preview
 * (lib/emailDocument.ts), which shows the same parts as pages. A PDF
 * attachment's pages without a text layer count toward the email's own
 * textless pages, and its section says so, so a scan is flagged rather than
 * read as empty.
 */
async function extractEmailText(
  raw: ArrayBuffer,
  type: string,
): Promise<ExtractedText> {
  const email = await parseEmailFile(`message.${type}`, Buffer.from(raw));
  const attachments = [
    ...email.attachments.map((attachment) => attachment.filename),
    ...[
      ...email.attachedMessages.map((message) => message.filename),
      ...email.skippedAttachments,
    ].map((name) => `${name} (not read)`),
  ].join(", ");
  const sections = [`${emailHeader(email, attachments)}\n\n${email.text}`.trim()];
  let textlessPages: number | null = null;
  for (const attachment of email.attachments) {
    const content = attachment.content;
    try {
      const extracted: ExtractedText = await extractDocumentText(
        content.buffer.slice(
          content.byteOffset,
          content.byteOffset + content.byteLength,
        ) as ArrayBuffer,
        documentSuffix(attachment.filename),
      );
      const scanned = extracted.textlessPageCount ?? 0;
      if (scanned > 0) textlessPages = (textlessPages ?? 0) + scanned;
      const note =
        scanned > 0
          ? `\n(Pages of this attachment without a text layer, so scanned and not read: ${scanned}.)`
          : "";
      sections.push(
        `--- Attachment: ${attachment.filename} ---\n${extracted.text.trim()}${note}`,
      );
    } catch {
      // One unreadable attachment must not cost the message and the rest.
      sections.push(
        `--- Attachment: ${attachment.filename} ---\n(This attachment could not be read.)`,
      );
    }
  }
  return { text: sections.join("\n\n"), textlessPageCount: textlessPages };
}

/** The text of an email whose attachments are separate documents. */
export async function extractEmailMessageDocumentText(
  raw: ArrayBuffer,
  fileType: string,
): Promise<ExtractedText> {
  const type = fileType.toLowerCase();
  if (!isEmailDocumentType(type)) return extractDocumentText(raw, type);
  return extractEmailMessageText(raw, type);
}

/** Complete text, using the same accepted DOCX view as the edit matcher. */
export async function extractDocumentText(
  raw: ArrayBuffer,
  fileType: string,
): Promise<ExtractedText> {
  const type = fileType.toLowerCase();
  if (type === "pdf") return extractPdfTextForIndex(raw);
  if (isEmailDocumentType(type)) return extractEmailText(raw, type);
  if (isPlainTextDocumentType(type)) {
    return { text: plainTextDocumentText(raw, type), textlessPageCount: null };
  }
  if (requiresLibreOfficeTextExtraction(type)) {
    const pdf = await docxToPdf(Buffer.from(raw));
    return extractPdfTextForIndex(Uint8Array.from(pdf).buffer);
  }
  let text: string;
  if (type === "docx") {
    text = await extractDocxBodyText(Buffer.from(raw));
    if (!text) text = (await (await import("mammoth")).extractRawText({ buffer: Buffer.from(raw) })).value;
  } else if (isSpreadsheetDocumentType(type)) {
    text = spreadsheetToLLMText(Buffer.from(raw));
  } else if (type === "pptx") {
    text = await extractPresentationText(Buffer.from(raw));
  } else {
    throw new Error("document_text_unsupported_format");
  }
  return { text, textlessPageCount: null };
}
