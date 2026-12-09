// Plain-text documents (.txt, Markdown .md, web pages .html/.htm): stored as
// they are. Their text is the file itself, decoded (a page's text without its
// markup, scripts and styles); their preview is a PDF of that text, built the
// way an email's message page is (HTML through LibreOffice), so the viewer,
// quotes and page references work as for any other converted document. A
// page is never rendered as it is: its own markup could fetch or run anything.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { officeFileToPdf } from "./convert";
import { isHtmlDocumentType } from "./documentTypes";
import { htmlToPlainText } from "./emailFile";

/** Convert one file on disk to PDF; injectable so tests need no LibreOffice. */
export type ToPdf = (inputPath: string, outputDirectory: string) => Promise<string>;

/**
 * The file's text. UTF-8 (with or without a byte-order mark, or UTF-16 with
 * one) is read as such; bytes that are not valid UTF-8 are read as
 * Windows-1250, the usual encoding of older Czech text files.
 */
export function decodePlainText(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view[0] === 0xff && view[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(view.subarray(2));
  }
  if (view[0] === 0xfe && view[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(view.subarray(2));
  }
  const body =
    view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf
      ? view.subarray(3)
      : view;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    text = new TextDecoder("windows-1250").decode(body);
  }
  return text.replace(/\r\n?/g, "\n");
}

/** The document's text: the file decoded, and a web page read as text. */
export function plainTextDocumentText(
  bytes: ArrayBuffer | Uint8Array,
  fileType: string | null | undefined,
): string {
  const text = decodePlainText(bytes);
  return isHtmlDocumentType(fileType) ? htmlToPlainText(text) : text;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** The page the preview is printed from: the text as written, wrapped. */
export function plainTextToHtml(text: string): string {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
@page { margin: 2cm; }
body { margin: 0; }
pre { font-family: "DejaVu Sans Mono", "Liberation Mono", monospace; font-size: 10pt; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
</style></head><body><pre>${escapeHtml(text)}</pre></body></html>`;
}

export async function plainTextToPdf(
  bytes: Buffer,
  toPdf: ToPdf = officeFileToPdf,
  fileType: string | null = null,
): Promise<Buffer> {
  const directory = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), "mike-text-"),
  );
  try {
    const input = path.join(directory, "document.html");
    await fs.promises.writeFile(
      input,
      plainTextToHtml(plainTextDocumentText(bytes, fileType)),
      "utf8",
    );
    return await fs.promises.readFile(
      await toPdf(input, path.join(directory, "out")),
    );
  } finally {
    await fs.promises.rm(directory, { recursive: true, force: true });
  }
}
