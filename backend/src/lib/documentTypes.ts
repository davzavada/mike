export const ALLOWED_DOCUMENT_TYPES = new Set([
  "pdf",
  "docx",
  "doc",
  "xlsx",
  "xlsm",
  "xls",
  "pptx",
  "ppt",
  // Email files, stored as they are (lib/emailDocument.ts).
  "eml",
  "msg",
  // Plain text, Markdown and HTML, stored as they are
  // (lib/plainTextDocument.ts).
  "txt",
  "md",
  "html",
  "htm",
]);

export const ALLOWED_DOCUMENT_TYPES_LABEL =
  "pdf, docx, doc, xlsx, xlsm, xls, pptx, ppt, eml, msg, txt, md, html, htm";

// The lowercased extension of a filename, or "" when it has none. Three call
// sites spelled this out with the same semantics; the other extension readers
// in the tree differ deliberately (they keep the dot, or fall back to the whole
// name when there is none) and are left alone.
export function documentSuffix(filename: string): string {
  return filename.includes(".") ? filename.split(".").pop()!.toLowerCase() : "";
}

const WORD_TYPES = new Set(["docx", "doc"]);
const SPREADSHEET_TYPES = new Set(["xlsx", "xlsm", "xls"]);
const PRESENTATION_TYPES = new Set(["pptx", "ppt"]);
const EMAIL_TYPES = new Set(["eml", "msg"]);
const HTML_TYPES = new Set(["html", "htm"]);
const PLAIN_TEXT_TYPES = new Set(["txt", "md", ...HTML_TYPES]);

/**
 * A file read as text: plain text (.txt), Markdown (.md) or a web page
 * (.html, .htm). It is stored unchanged; its text is the file decoded (a
 * page's text without its markup) and its preview a PDF of that text
 * (lib/plainTextDocument.ts).
 */
export function isPlainTextDocumentType(fileType: string | null | undefined) {
  return PLAIN_TEXT_TYPES.has((fileType ?? "").toLowerCase());
}

/** A web page (.html, .htm), one of the plain-text types. */
export function isHtmlDocumentType(fileType: string | null | undefined) {
  return HTML_TYPES.has((fileType ?? "").toLowerCase());
}

/**
 * An email file (.eml, or Outlook's .msg). It is stored unchanged; its
 * preview is a PDF of the message followed by its attachments, and its text
 * is the message's followed by theirs (lib/emailDocument.ts).
 */
export function isEmailDocumentType(fileType: string | null | undefined) {
  return EMAIL_TYPES.has((fileType ?? "").toLowerCase());
}

export function isWordDocumentType(fileType: string | null | undefined) {
  return WORD_TYPES.has((fileType ?? "").toLowerCase());
}

export function isSpreadsheetDocumentType(fileType: string | null | undefined) {
  return SPREADSHEET_TYPES.has((fileType ?? "").toLowerCase());
}

export function isPresentationDocumentType(fileType: string | null | undefined) {
  return PRESENTATION_TYPES.has((fileType ?? "").toLowerCase());
}

export function shouldConvertToPdf(fileType: string | null | undefined) {
  const normalized = (fileType ?? "").toLowerCase();
  // Spreadsheets are intentionally excluded: they are rendered natively as a
  // grid in the frontend (Fortune-sheet) from the raw file bytes rather than a
  // PDF rendition, which clipped wide/large sheets.
  return (
    isWordDocumentType(normalized) || isPresentationDocumentType(normalized)
  );
}

/**
 * The types whose text can only be read by round-tripping the file through
 * LibreOffice. Every other allowed type has an in-process reader — docx via
 * the tracked-changes extractor (mammoth as fallback), pptx via officeText,
 * spreadsheets via SheetJS, pdf via pdfjs — so .doc and .ppt are the only
 * ones read_document pays a subprocess conversion for, and therefore the only
 * ones worth precomputing and caching.
 */
export function requiresLibreOfficeTextExtraction(
  fileType: string | null | undefined,
) {
  const normalized = (fileType ?? "").toLowerCase();
  return normalized === "doc" || normalized === "ppt";
}

export function contentTypeForDocumentType(fileType: string | null | undefined) {
  switch ((fileType ?? "").toLowerCase()) {
    case "pdf":
      return "application/pdf";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "doc":
      return "application/msword";
    case "xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case "xlsm":
      return "application/vnd.ms-excel.sheet.macroEnabled.12";
    case "xls":
      return "application/vnd.ms-excel";
    case "pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case "ppt":
      return "application/vnd.ms-powerpoint";
    case "eml":
      return "message/rfc822";
    case "msg":
      return "application/vnd.ms-outlook";
    case "txt":
      return "text/plain";
    case "md":
      return "text/markdown";
    // A page is served as its source, never as a page: nothing a stored file
    // contains should run in the browser.
    case "html":
    case "htm":
      return "text/plain";
    default:
      return "application/octet-stream";
  }
}
