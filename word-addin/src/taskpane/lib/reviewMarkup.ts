// The review markup already in a Word document: pending tracked changes and
// comments, typically a counterparty's. The model gets it after the document
// text so it can summarise, answer or accept the other side's points
// ("summarise their changes", "reply to the comments").
//
// It is an appendix, never document text: edit blocks and citations quote
// the body verbatim (lib/documentMarkdown.ts), so the header says plainly
// that nothing below it may be quoted as an edit's original.

export type ReviewChange = {
  type: string;
  author?: string | null;
  text?: string | null;
};

export type ReviewComment = {
  author?: string | null;
  content?: string | null;
  anchor?: string | null;
  resolved?: boolean | null;
};

/** At most this many of each kind, each cut to MAX_TEXT characters. */
export const MAX_ITEMS = 150;
const MAX_TEXT = 400;

export const REVIEW_MARKUP_HEADER =
  "[Word review markup: the pending tracked changes and comments in this document. " +
  "This is not part of the document text above; never quote it as an edit's original text.]";

function clip(value: string | null | undefined): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

const CHANGE_VERBS: Record<string, string> = {
  added: "Inserted",
  deleted: "Deleted",
  formatted: "Formatting changed",
  none: "Changed",
};

function changeLine(change: ReviewChange): string | null {
  const text = clip(change.text);
  const verb = CHANGE_VERBS[change.type.toLowerCase()] ?? "Changed";
  if (!text && verb !== "Formatting changed") return null;
  const by = clip(change.author) ? ` by ${clip(change.author)}` : "";
  return text ? `${verb}${by}: "${text}"` : `${verb}${by}`;
}

function commentLine(comment: ReviewComment): string | null {
  const content = clip(comment.content);
  if (!content) return null;
  const author = clip(comment.author) || "Someone";
  const anchor = clip(comment.anchor);
  const on = anchor ? ` on "${anchor}"` : "";
  const resolved = comment.resolved ? " (resolved)" : "";
  return `${author}${on}: ${content}${resolved}`;
}

function numbered(lines: string[], total: number): string[] {
  const shown = lines.slice(0, MAX_ITEMS).map((line, i) => `${i + 1}. ${line}`);
  if (total > shown.length) shown.push(`…and ${total - shown.length} more.`);
  return shown;
}

/** The appendix for these changes and comments, or "" when there are none. */
export function renderReviewMarkup(
  changes: ReviewChange[],
  comments: ReviewComment[],
): string {
  const changeLines = changes.map(changeLine).filter((l): l is string => !!l);
  const commentLines = comments.map(commentLine).filter((l): l is string => !!l);
  if (changeLines.length === 0 && commentLines.length === 0) return "";
  const parts = ["---", REVIEW_MARKUP_HEADER];
  if (changeLines.length > 0) {
    parts.push("", "## Pending tracked changes", ...numbered(changeLines, changeLines.length));
  }
  if (commentLines.length > 0) {
    parts.push("", "## Comments", ...numbered(commentLines, commentLines.length));
  }
  return parts.join("\n");
}
