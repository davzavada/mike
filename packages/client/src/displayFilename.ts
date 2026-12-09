// A file's name as people read it: the type icon beside it already says it
// is a Word file or a PDF, so a known document extension is left off. The
// stored filename (and every download) keeps it.

const DOCUMENT_EXTENSIONS = new Set([
    "doc", "docx", "dotx", "odt", "rtf",
    "pdf",
    "xls", "xlsx", "xlsm", "csv", "ods",
    "ppt", "pptx", "odp",
    "txt", "md", "html", "htm",
    "eml", "msg",
]);

/** The filename without a known document extension ("Smlouva.docx" → "Smlouva"). */
export function displayFilename(filename: string | null | undefined): string {
    const name = filename ?? "";
    const dot = name.lastIndexOf(".");
    if (dot <= 0) return name;
    const extension = name.slice(dot + 1).toLowerCase();
    if (!DOCUMENT_EXTENSIONS.has(extension)) return name;
    const stem = name.slice(0, dot).trimEnd();
    return stem || name;
}
