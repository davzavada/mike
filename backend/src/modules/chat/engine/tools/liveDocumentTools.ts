/**
 * Client-executed tools for a document the user has open in the web editor.
 *
 * In the IDE the project chat sits beside an editable DOCX. Its current state
 * lives in the browser: the user may be typing in it, and autosave stores it
 * a moment later. Editing the stored copy (edit_document) would fork it from
 * what is on screen, so these tools forward the change to the open editor
 * instead, over the chat's SSE stream. The page applies each edit as a
 * tracked change authored by Mike and POSTs the outcome back; the pending-call
 * bridge in wordClientTools.ts correlates the two, as it does for the Word
 * add-in.
 */
import { randomUUID } from "node:crypto";
import type { NormalizedToolCall, OpenAIToolSchema } from "../../../../lib/llm";
import { MAX_DOCUMENT_CONTEXT_CHARS, spotlight } from "../contextBuilders";
import type { AssistantEvent, ClientToolsAdapter } from "../streaming";
import {
  CLIENT_TOOL_CANCELLED_RESULT,
  CLIENT_TOOL_RESULT_TIMEOUT_MS,
  CLIENT_TOOL_TIMEOUT_RESULT,
  submitClientToolResult,
  waitForClientToolResult,
} from "./wordClientTools";

export const EDIT_OPEN_DOCUMENT_TOOL_NAME = "edit_open_document";
export const READ_OPEN_DOCUMENT_TOOL_NAME = "read_open_document";

export const MAX_LIVE_EDITS_PER_CALL = 30;
/** A whole paragraph, which is what "rewrite this paragraph" replaces. */
const MAX_LIVE_ORIGINAL_CHARS = 4_000;
const MAX_LIVE_REPLACEMENT_CHARS = 10_000;
const MAX_REASON_CHARS = 300;
const MAX_CLIENT_ERROR_CHARS = 300;
/** The card keeps the passage it shows short; the document holds the rest. */
const MAX_EVENT_TEXT_CHARS = 500;
const MAX_CONSECUTIVE_TIMEOUTS = 2;
const CLIENT_CALL_BUDGET = 12;
const MAX_LIVE_READS_PER_TURN = 3;
const KEEP_ALIVE_INTERVAL_MS = 15_000;

export type LiveEditStatus =
  | "applied"
  | "not-found"
  | "ambiguous"
  | "refused"
  | "error"
  /** Backend-only: the page did not confirm, so the edit may be in place. */
  | "unknown";

export interface LiveEditRequest {
  original: string;
  replacement: string;
  reason?: string;
}

export interface LiveEditOutcome {
  index: number;
  status: LiveEditStatus;
  matches?: number;
  error?: string;
}

/** What the page that sent the request told us about its open document. */
export interface LiveDocument {
  documentId: string;
  filename: string;
  /** The browser tab's id, so only the tab that asked applies the edits. */
  session: string;
}

export const LIVE_DOCUMENT_TOOLS: OpenAIToolSchema[] = [
  {
    type: "function",
    function: {
      name: EDIT_OPEN_DOCUMENT_TOOL_NAME,
      description:
        "Change the document the user has open in the editor beside this " +
        "chat. Each edit replaces one exact passage of a single paragraph " +
        "with new text, as a tracked change the user sees at once and can " +
        "accept or reject; an empty replacement deletes the passage. Keep " +
        "each original as short as identifies the change, so the redline " +
        "shows only what changed. To rewrite a whole paragraph, use the " +
        "whole paragraph as original. Send at most " +
        `${MAX_LIVE_EDITS_PER_CALL} edits per call. The result lists each ` +
        "edit that failed: not-found means the original is not in the " +
        "document word for word, ambiguous means it occurs more than once. " +
        "Fix the original (read_open_document shows the current text) and " +
        "retry only those.",
      parameters: {
        type: "object",
        properties: {
          edits: {
            type: "array",
            minItems: 1,
            maxItems: MAX_LIVE_EDITS_PER_CALL,
            items: {
              type: "object",
              properties: {
                original: {
                  type: "string",
                  description:
                    "Exact text copied from one paragraph of the open " +
                    "document, unique in it, with no line breaks.",
                },
                replacement: {
                  type: "string",
                  description:
                    "The text to put in its place. Empty deletes the passage.",
                },
                reason: {
                  type: "string",
                  description: "One short sentence for the user on why.",
                },
              },
              required: ["original", "replacement"],
            },
          },
        },
        required: ["edits"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: READ_OPEN_DOCUMENT_TOOL_NAME,
      description:
        "Read the current text of the document open in the editor, " +
        "including the user's unsaved typing and the tracked changes made " +
        "earlier in this response. Use it before editing when you have not " +
        "read the document in this response, and to check a failed edit.",
      parameters: { type: "object", properties: {} },
    },
  },
];

const LIVE_TOOL_NAMES = new Set(
  LIVE_DOCUMENT_TOOLS.map((tool) => tool.function.name),
);

export function isLiveDocumentToolName(name: string): boolean {
  return LIVE_TOOL_NAMES.has(name);
}

/**
 * The note added to the user's message when the displayed document is open
 * for editing. The selection and the paragraph are the user's document text,
 * so they go inside the spotlight fence like any other document body.
 */
export function liveDocumentPrompt(params: {
  filename: string;
  selection?: string;
  paragraph?: string;
  nonce: string;
}): string {
  const lines = [
    `The displayed document (${params.filename}) is open in the editor beside this chat. ` +
      "Change it with edit_open_document: the tracked changes appear in front of the user at once. " +
      "Do not use edit_document for it, and do not create a draft of it. " +
      "Read its current text with read_open_document.",
  ];
  if (params.selection) {
    lines.push(
      'The user has selected this passage; "this", "this paragraph" or "the selection" means it:\n' +
        spotlight(params.selection, params.nonce),
    );
  } else if (params.paragraph) {
    lines.push(
      'The user\'s cursor is in this paragraph; "this paragraph" or "here" means it:\n' +
        spotlight(params.paragraph, params.nonce),
    );
  }
  return lines.join("\n");
}

export function parseLiveEditsInput(
  input: Record<string, unknown>,
): { ok: true; edits: LiveEditRequest[] } | { ok: false; error: string } {
  const rawEdits = input.edits;
  if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
    return { ok: false, error: "edits must be a non-empty array" };
  }
  if (rawEdits.length > MAX_LIVE_EDITS_PER_CALL) {
    return {
      ok: false,
      error: `Too many edits in one call (max ${MAX_LIVE_EDITS_PER_CALL}). Split them across calls.`,
    };
  }
  const edits: LiveEditRequest[] = [];
  for (const [index, raw] of rawEdits.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: `edits[${index}] must be an object` };
    }
    const row = raw as Record<string, unknown>;
    if (typeof row.original !== "string" || row.original.length === 0) {
      return {
        ok: false,
        error: `edits[${index}].original must be a non-empty string`,
      };
    }
    if (/[\n\r]/.test(row.original)) {
      return {
        ok: false,
        error:
          `edits[${index}].original contains a line break. Each original ` +
          "must lie within one paragraph; send one edit per paragraph.",
      };
    }
    if (row.original.length > MAX_LIVE_ORIGINAL_CHARS) {
      return {
        ok: false,
        error: `edits[${index}].original is longer than ${MAX_LIVE_ORIGINAL_CHARS} characters; use smaller edits.`,
      };
    }
    if (typeof row.replacement !== "string") {
      return {
        ok: false,
        error: `edits[${index}].replacement must be a string ("" deletes)`,
      };
    }
    if (row.replacement.length > MAX_LIVE_REPLACEMENT_CHARS) {
      return {
        ok: false,
        error: `edits[${index}].replacement is longer than ${MAX_LIVE_REPLACEMENT_CHARS} characters`,
      };
    }
    if (row.replacement === row.original) {
      return {
        ok: false,
        error: `edits[${index}] replaces a passage with the same text`,
      };
    }
    const reason =
      typeof row.reason === "string" && row.reason.trim()
        ? row.reason.trim().slice(0, MAX_REASON_CHARS)
        : undefined;
    edits.push({
      original: row.original,
      replacement: row.replacement,
      ...(reason ? { reason } : {}),
    });
  }
  return { ok: true, edits };
}

const CLIENT_STATUSES = new Set<LiveEditStatus>([
  "applied",
  "not-found",
  "ambiguous",
  "refused",
  "error",
]);

/**
 * One outcome per requested edit. A row the page did not report becomes an
 * error: the model must never hear that an edit landed unless the page said so.
 */
export function normalizeLiveEditOutcomes(
  requested: LiveEditRequest[],
  clientResult: unknown,
): LiveEditOutcome[] {
  if (
    clientResult === CLIENT_TOOL_TIMEOUT_RESULT ||
    clientResult === CLIENT_TOOL_CANCELLED_RESULT
  ) {
    return requested.map((_, index) => ({
      index,
      status: "unknown",
      error: "The editor did not confirm this edit.",
    }));
  }
  const record =
    clientResult && typeof clientResult === "object" && !Array.isArray(clientResult)
      ? (clientResult as Record<string, unknown>)
      : {};
  if (typeof record.error === "string" && record.error) {
    const error = record.error.slice(0, MAX_CLIENT_ERROR_CHARS);
    return requested.map((_, index) => ({ index, status: "error", error }));
  }
  const rows = (Array.isArray(record.edits) ? record.edits : []).slice(
    0,
    MAX_LIVE_EDITS_PER_CALL,
  );
  const byIndex = new Map<number, Record<string, unknown>>();
  for (const raw of rows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    if (
      typeof row.index === "number" &&
      Number.isInteger(row.index) &&
      row.index >= 0 &&
      row.index < requested.length
    ) {
      byIndex.set(row.index, row);
    }
  }
  return requested.map((_, index) => {
    const row = byIndex.get(index);
    const status = row?.status;
    if (typeof status === "string" && CLIENT_STATUSES.has(status as LiveEditStatus)) {
      return {
        index,
        status: status as LiveEditStatus,
        ...(typeof row?.matches === "number" ? { matches: row.matches } : {}),
        ...(typeof row?.error === "string" && row.error
          ? { error: row.error.slice(0, MAX_CLIENT_ERROR_CHARS) }
          : {}),
      };
    }
    return {
      index,
      status: "error",
      error: "The editor did not report a result for this edit.",
    };
  });
}

const HINTS: Partial<Record<LiveEditStatus, string>> = {
  "not-found":
    "The original is not in the document word for word. Call read_open_document and copy the passage exactly.",
  ambiguous:
    "The original occurs more than once. Extend it with neighbouring words until it is unique.",
  refused:
    "The editor would not change this passage, usually because it already holds a tracked change. Leave it, or edit text outside that change.",
  unknown:
    "The editor did not confirm. Call read_open_document and check before retrying, or the change is made twice.",
};

export function buildLiveEditResultPayload(
  outcomes: LiveEditOutcome[],
): Record<string, unknown> {
  const applied = outcomes.filter((o) => o.status === "applied").length;
  const unknown = outcomes.filter((o) => o.status === "unknown").length;
  const failedRows = outcomes.filter((o) => o.status !== "applied");
  const hints: Record<string, string> = {};
  for (const outcome of failedRows) {
    const hint = HINTS[outcome.status];
    if (hint) hints[outcome.status] = hint;
  }
  return {
    applied,
    ...(unknown ? { unconfirmed: unknown } : {}),
    failed: outcomes.length - applied - unknown,
    ...(failedRows.length
      ? {
          edits: failedRows.map((o) => ({
            index: o.index,
            status: o.status,
            ...(o.matches !== undefined ? { matches: o.matches } : {}),
            ...(o.error ? { error: o.error } : {}),
          })),
        }
      : {}),
    ...(Object.keys(hints).length ? { hints } : {}),
  };
}

function clip(text: string): string {
  return text.length > MAX_EVENT_TEXT_CHARS
    ? `${text.slice(0, MAX_EVENT_TEXT_CHARS - 1)}…`
    : text;
}

/**
 * Build the runLLMStream adapter for one project-chat request whose page has
 * `live` open. `write` must keep a `client_tool_call` frame out of replays once
 * the call has settled (see the project chat route).
 */
export function createLiveDocumentToolsAdapter(params: {
  userId: string;
  projectId: string;
  live: LiveDocument;
  write: (s: string) => void;
  signal?: AbortSignal;
  nonce?: string;
  /** Test seam. */
  timeoutMs?: number;
}): ClientToolsAdapter {
  const { userId, projectId, live, write, signal, nonce, timeoutMs } = params;
  let consecutiveTimeouts = 0;
  let clientCallsUsed = 0;
  let liveReadsUsed = 0;
  let lastReadText: string | null = null;

  const forwardCall = async (
    name: string,
    input: Record<string, unknown>,
    callTimeoutMs: number,
  ): Promise<unknown> => {
    const bridgeId = randomUUID();
    const pending = waitForClientToolResult({
      callId: bridgeId,
      userId,
      signal,
      timeoutMs: timeoutMs ?? callTimeoutMs,
    });
    let keepAlive: NodeJS.Timeout | null = null;
    try {
      write(
        `data: ${JSON.stringify({
          type: "client_tool_call",
          tool_call_id: bridgeId,
          name,
          input: {
            ...input,
            project_id: projectId,
            document_id: live.documentId,
            session: live.session,
          },
        })}\n\n`,
      );
      keepAlive = setInterval(() => write(": tool-wait\n\n"), KEEP_ALIVE_INTERVAL_MS);
      const result = await pending;
      consecutiveTimeouts =
        result === CLIENT_TOOL_TIMEOUT_RESULT ? consecutiveTimeouts + 1 : 0;
      return result;
    } catch (error) {
      submitClientToolResult(bridgeId, userId, CLIENT_TOOL_CANCELLED_RESULT);
      pending.catch(() => {});
      throw error;
    } finally {
      if (keepAlive) clearInterval(keepAlive);
    }
  };

  const executeEdits = async (
    call: NormalizedToolCall,
  ): Promise<{ content: string; events: AssistantEvent[] }> => {
    const parsed = parseLiveEditsInput(call.input);
    if (!parsed.ok) {
      return { content: JSON.stringify({ error: parsed.error }), events: [] };
    }
    const clientResult = await forwardCall(
      EDIT_OPEN_DOCUMENT_TOOL_NAME,
      { edits: parsed.edits },
      CLIENT_TOOL_RESULT_TIMEOUT_MS,
    );
    const outcomes = normalizeLiveEditOutcomes(parsed.edits, clientResult);
    if (outcomes.some((o) => o.status === "applied" || o.status === "unknown")) {
      lastReadText = null;
    }
    const event: AssistantEvent = {
      type: "live_edit",
      document_id: live.documentId,
      filename: live.filename,
      edits: parsed.edits.map((edit, index) => ({
        original: clip(edit.original),
        replacement: clip(edit.replacement),
        status: outcomes[index].status,
        ...(edit.reason ? { reason: edit.reason } : {}),
      })),
    };
    write(`data: ${JSON.stringify(event)}\n\n`);
    return {
      content: JSON.stringify(buildLiveEditResultPayload(outcomes)),
      events: [event],
    };
  };

  const executeRead = async (): Promise<{
    content: string;
    events: AssistantEvent[];
  }> => {
    if (liveReadsUsed >= MAX_LIVE_READS_PER_TURN) {
      return {
        content: JSON.stringify({
          error: `Already read the open document ${MAX_LIVE_READS_PER_TURN} times in this response. Work from the last read.`,
        }),
        events: [],
      };
    }
    liveReadsUsed += 1;
    write(
      `data: ${JSON.stringify({
        type: "doc_read_start",
        filename: live.filename,
        document_id: live.documentId,
      })}\n\n`,
    );
    const clientResult = await forwardCall(
      READ_OPEN_DOCUMENT_TOOL_NAME,
      {},
      CLIENT_TOOL_RESULT_TIMEOUT_MS,
    );
    const record =
      clientResult && typeof clientResult === "object" && !Array.isArray(clientResult)
        ? (clientResult as Record<string, unknown>)
        : {};
    const readEvent: AssistantEvent = {
      type: "doc_read",
      filename: live.filename,
      document_id: live.documentId,
    };
    write(`data: ${JSON.stringify(readEvent)}\n\n`);
    if (typeof record.document !== "string") {
      const error =
        typeof record.error === "string" && record.error
          ? record.error.slice(0, MAX_CLIENT_ERROR_CHARS)
          : "The editor could not read the document.";
      return { content: JSON.stringify({ error }), events: [readEvent] };
    }
    if (record.document === lastReadText) {
      return {
        content: JSON.stringify({
          unchanged: true,
          note: "The text is the same as your previous read. Work from that.",
        }),
        events: [readEvent],
      };
    }
    lastReadText = record.document;
    const truncated = record.document.length > MAX_DOCUMENT_CONTEXT_CHARS;
    const text = truncated
      ? record.document.slice(0, MAX_DOCUMENT_CONTEXT_CHARS)
      : record.document;
    const body = nonce ? spotlight(text, nonce) : text;
    return {
      content: truncated
        ? `${body}\n\n[Document truncated at ${MAX_DOCUMENT_CONTEXT_CHARS} characters.]`
        : body,
      events: [readEvent],
    };
  };

  return {
    schemas: LIVE_DOCUMENT_TOOLS,
    owns: isLiveDocumentToolName,
    execute: async (call) => {
      if (consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS) {
        return {
          content: JSON.stringify({
            error:
              "The editor is not responding. Stop calling edit_open_document " +
              "and read_open_document and tell the user what happened.",
          }),
          events: [],
        };
      }
      clientCallsUsed += 1;
      if (clientCallsUsed > CLIENT_CALL_BUDGET) {
        return {
          content: JSON.stringify({
            error:
              "Too many editor calls in this response. Finish with what is " +
              "done and tell the user what is left.",
          }),
          events: [],
        };
      }
      return call.name === EDIT_OPEN_DOCUMENT_TOOL_NAME
        ? executeEdits(call)
        : executeRead();
    },
  };
}
