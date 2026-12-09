// Reading an email file (.eml, or Outlook's .msg) into the parts Mike keeps:
// its headers, its body as plain text, and its attachments.
//
// An email is stored as the file it is. lib/emailDocument.ts builds what the
// rest of Mike shows and reads from these parts: a PDF of the message
// followed by its attachments, and their text.
//
// The body is always taken as text. An HTML body is reduced to its text
// rather than rendered: rendering it would let the message decide what the
// converter fetches (tracking pixels, remote stylesheets) and what the PDF
// shows.
import path from "node:path";

import MsgReader from "@kenjiuno/msgreader";
import { convert } from "html-to-text";

import { AppError } from "./appError";
import {
  ALLOWED_DOCUMENT_TYPES,
  documentSuffix,
  isEmailDocumentType,
} from "./documentTypes";

/** The file is not an email this reader understands. */
export class EmailFileError extends AppError {
  constructor(options?: { cause?: unknown }) {
    super("email.unreadable", "The email file could not be read.", options);
  }
}

export type EmailAttachment = {
  filename: string;
  content: Buffer;
};

export type ParsedEmail = {
  subject: string;
  from: string;
  to: string;
  cc: string;
  /** Only an .eml the sender kept (a sent item) or an Outlook draft has one. */
  bcc: string;
  replyTo: string;
  /** The Message-ID header without its angle brackets; "" when it has none. */
  messageId: string;
  /** As the message states it, formatted for reading; "" when it has none. */
  date: string;
  text: string;
  /** Attachments of a type Mike can store as documents. */
  attachments: EmailAttachment[];
  /**
   * Messages attached to this one (forwarded as an attachment), as .eml
   * files. Read only as separate documents: inside this message's own text
   * they would be this whole conversion again, to any depth.
   */
  attachedMessages: EmailAttachment[];
  /** Names of the attachments that are left out (images, archives, …). */
  skippedAttachments: string[];
};

const MAX_ATTACHMENTS = 50;

function formatDate(value: Date | string | undefined): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return typeof value === "string" ? value : "";
  return `${date.toISOString().replace("T", " ").slice(0, 16)} UTC`;
}

/**
 * An HTML-only body as text: every named and numeric entity decoded, a link's
 * address kept after its text (it is often the evidence: which document, which
 * portal), table cells kept apart, images and scripts left out.
 */
export function htmlToPlainText(html: string): string {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: "img", format: "skip" },
      // Headings keep their case: a court's or a party's name in capitals
      // reads as a different string to search and quote.
      ...["h1", "h2", "h3", "h4", "h5", "h6"].map((selector) => ({
        selector,
        options: { uppercase: false },
      })),
      {
        selector: "a",
        options: { hideLinkHrefIfSameAsText: true, linkBrackets: ["<", ">"] },
      },
      // Layout tables are the norm in mail: cells read as separate lines
      // rather than as a grid that wraps unpredictably.
      { selector: "table", format: "block" },
      ...["tr", "td", "th"].map((selector) => ({
        selector,
        format: "block",
        options: { leadingLineBreaks: 1, trailingLineBreaks: 1 },
      })),
    ],
  })
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** File extensions for the attachment types Mike keeps, by MIME type. */
const EXTENSION_BY_CONTENT_TYPE: Record<string, string> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.ms-excel.sheet.macroenabled.12": "xlsm",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "message/rfc822": "eml",
};

type AttachmentCandidate = {
  filename: string | undefined;
  contentType?: string;
  content: () => Buffer;
};

/**
 * Sort a message's attachments into the ones kept as documents, the attached
 * messages, and the ones only named. A name is reduced to its last path
 * segment: it becomes part of a filename. A part without a name is named
 * after its position and type rather than dropped: a scanned contract sent by
 * some scanners and mobile clients arrives exactly like that.
 */
function sortAttachments(
  candidates: AttachmentCandidate[],
): Pick<ParsedEmail, "attachments" | "attachedMessages" | "skippedAttachments"> {
  const attachments: EmailAttachment[] = [];
  const attachedMessages: EmailAttachment[] = [];
  const skippedAttachments: string[] = [];
  for (const [index, candidate] of candidates.entries()) {
    let filename = path
      .basename((candidate.filename ?? "").replace(/\\/g, "/"))
      .replace(/[\u0000-\u001f]/g, "")
      .trim();
    if (!filename) {
      const extension =
        EXTENSION_BY_CONTENT_TYPE[
          (candidate.contentType ?? "").split(";")[0].trim().toLowerCase()
        ];
      filename = `attachment-${index + 1}${extension ? `.${extension}` : ""}`;
    }
    const type = documentSuffix(filename);
    const kept = attachments.length + attachedMessages.length;
    if (!ALLOWED_DOCUMENT_TYPES.has(type) || kept >= MAX_ATTACHMENTS) {
      skippedAttachments.push(filename);
    } else if (type === "eml") {
      attachedMessages.push({ filename, content: candidate.content() });
    } else if (isEmailDocumentType(type)) {
      // An attached .msg arrives as its Outlook storage, not as a file Mike
      // could store; it is named only.
      skippedAttachments.push(filename);
    } else {
      attachments.push({ filename, content: candidate.content() });
    }
  }
  return { attachments, attachedMessages, skippedAttachments };
}

async function parseEml(bytes: Buffer): Promise<ParsedEmail> {
  const { simpleParser } = await import("mailparser");
  const mail = await simpleParser(bytes, {
    skipImageLinks: true,
    skipTextToHtml: true,
  });
  const addresses = (
    value: { text: string } | Array<{ text: string }> | undefined,
  ) =>
    (Array.isArray(value) ? value : value ? [value] : [])
      .map((entry) => entry.text)
      .filter(Boolean)
      .join(", ");
  // The parser accepts any bytes. A file with no sender, recipient, subject,
  // date, body or attachment is not an email, whatever its name.
  if (
    !mail.from &&
    !mail.to &&
    !mail.subject &&
    !mail.date &&
    !mail.text?.trim() &&
    !mail.html &&
    mail.attachments.length === 0
  ) {
    throw new EmailFileError();
  }
  return {
    subject: mail.subject ?? "",
    from: addresses(mail.from),
    to: addresses(mail.to),
    cc: addresses(mail.cc),
    bcc: addresses(mail.bcc),
    replyTo: addresses(mail.replyTo),
    messageId: (mail.messageId ?? "").replace(/^<|>$/g, ""),
    // As the message states it, time zone included: the header is evidence.
    date:
      mail.headerLines
        ?.find((header) => header.key === "date")
        ?.line.replace(/^date:\s*/i, "")
        .replace(/\s+/g, " ")
        .trim() || formatDate(mail.date),
    text: mail.text?.trim() || (mail.html ? htmlToPlainText(mail.html) : ""),
    ...sortAttachments(
      mail.attachments
        // Images a message shows inline are part of its HTML body.
        .filter((attachment) => !attachment.related)
        .map((attachment) => ({
          filename: attachment.filename,
          contentType: attachment.contentType,
          content: () => attachment.content,
        })),
    ),
  };
}

function parseMsg(bytes: Buffer): ParsedEmail {
  const reader = new MsgReader(
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  );
  const message = reader.getFileData();
  if ((message as { error?: string }).error) throw new EmailFileError();
  const person = (name?: string, email?: string) =>
    name && email && name !== email ? `${name} <${email}>` : (email ?? name ?? "");
  const recipients = (kind: "to" | "cc" | "bcc") =>
    (message.recipients ?? [])
      .filter((recipient) => (recipient.recipType ?? "to") === kind)
      .map((recipient) =>
        person(recipient.name, recipient.smtpAddress ?? recipient.email),
      )
      .filter(Boolean)
      .join(", ");
  const html =
    message.bodyHtml ??
    (message.html ? Buffer.from(message.html).toString("utf8") : "");
  return {
    subject: message.subject ?? "",
    from: person(
      message.senderName,
      message.senderSmtpAddress ?? message.senderEmail,
    ),
    to: recipients("to"),
    cc: recipients("cc"),
    bcc: recipients("bcc"),
    replyTo: "",
    messageId: (message.messageId ?? "").replace(/^<|>$/g, ""),
    date: formatDate(message.messageDeliveryTime ?? message.clientSubmitTime),
    text: message.body?.trim() || (html ? htmlToPlainText(html) : ""),
    ...sortAttachments(
      (message.attachments ?? [])
        // Hidden attachments are the message's inline images.
        .filter((attachment) => !attachment.attachmentHidden)
        .map((attachment) => ({
          // An embedded Outlook item has no file of its own; its name says
          // what it is so the message can list it.
          filename: attachment.innerMsgContent
            ? `${(attachment.name ?? attachment.fileName ?? "message").replace(/\.msg$/i, "")}.msg`
            : (attachment.fileName ?? attachment.name),
          contentType: attachment.attachMimeTag,
          content: () => Buffer.from(reader.getAttachment(attachment).content),
        })),
    ),
  };
}

/** Read an email file by its extension. Throws EmailFileError when it is not one. */
export async function parseEmailFile(
  filename: string,
  bytes: Buffer,
): Promise<ParsedEmail> {
  try {
    return documentSuffix(filename) === "msg"
      ? parseMsg(bytes)
      : await parseEml(bytes);
  } catch (error) {
    if (error instanceof EmailFileError) throw error;
    throw new EmailFileError({ cause: error });
  }
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/**
 * The message as a self-contained page for the PDF converter: a header block
 * and the body text, every value escaped, and nothing that names a resource.
 * `notShown` names the attachments whose pages do not follow the message.
 */
export function emailToHtml(
  email: ParsedEmail,
  notShown: readonly string[] = [
    ...email.attachedMessages.map((message) => message.filename),
    ...email.skippedAttachments,
  ],
): string {
  const hidden = new Set(notShown);
  const attachments = [
    ...email.attachments.map((attachment) => attachment.filename),
    ...email.attachedMessages.map((message) => message.filename),
    ...email.skippedAttachments,
  ]
    .map((name) => (hidden.has(name) ? `${name} (not shown)` : name))
    .join(", ");
  const rows = [
    ["From", email.from],
    ["To", email.to],
    ["Cc", email.cc],
    ["Bcc", email.bcc],
    ["Reply-To", email.replyTo],
    ["Date", email.date],
    ["Attachments", attachments],
  ]
    .filter(([, value]) => value)
    .map(
      ([label, value]) =>
        `<tr><td class="l">${label}:</td><td>${escapeHtml(value)}</td></tr>`,
    )
    .join("");
  // The subject is the table's first row, not a heading above it: LibreOffice
  // drops a leading heading or paragraph from an HTML page and leaves an
  // empty first page in its place.
  const subject = `<tr><td colspan="2" class="s">${escapeHtml(
    email.subject || "(no subject)",
  )}</td></tr>`;
  const body = email.text
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>
body { font-family: "Liberation Sans", Arial, sans-serif; font-size: 11pt; }
td { padding: 1pt 8pt 1pt 0; vertical-align: top; }
td.s { font-size: 15pt; font-weight: bold; padding-bottom: 6pt; }
td.l { font-weight: bold; white-space: nowrap; }
p { margin: 0 0 8pt 0; }
</style></head>
<body>
<table>${subject}${rows}</table>
<hr>
${body}
</body></html>
`;
}
