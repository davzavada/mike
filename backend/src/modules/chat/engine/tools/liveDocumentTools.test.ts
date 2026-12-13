import { describe, expect, it } from "vitest";
import {
  EDIT_OPEN_DOCUMENT_TOOL_NAME,
  READ_OPEN_DOCUMENT_TOOL_NAME,
  buildLiveEditResultPayload,
  createLiveDocumentToolsAdapter,
  liveDocumentPrompt,
  normalizeLiveEditOutcomes,
  parseLiveEditsInput,
} from "./liveDocumentTools";
import {
  CLIENT_TOOL_TIMEOUT_RESULT,
  clientToolCallIdOf,
  isClientToolCallPending,
  submitClientToolResult,
} from "./wordClientTools";
import { parseOptionalLiveDocument } from "../requestValidation";

const live = { documentId: "doc-1", filename: "Smlouva.docx", session: "tab-12345678" };

function collectSse() {
  const frames: Record<string, unknown>[] = [];
  const write = (line: string) => {
    if (line.startsWith("data: ")) frames.push(JSON.parse(line.slice(6)));
  };
  return { frames, write };
}

/** Answer the next forwarded call the way the page does. */
async function answerNextCall(
  frames: Record<string, unknown>[],
  result: unknown,
): Promise<Record<string, unknown>> {
  for (let i = 0; i < 50; i += 1) {
    const call = frames.find((frame) => frame.type === "client_tool_call");
    if (call) {
      expect(submitClientToolResult(call.tool_call_id as string, "u1", result)).toBe(true);
      return call;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("no client_tool_call frame");
}

describe("parseLiveEditsInput", () => {
  it("accepts a replacement and a deletion", () => {
    expect(
      parseLiveEditsInput({
        edits: [
          { original: "30 dnů", replacement: "45 dnů", reason: " Delší lhůta " },
          { original: "zbytečně", replacement: "" },
        ],
      }),
    ).toEqual({
      ok: true,
      edits: [
        { original: "30 dnů", replacement: "45 dnů", reason: "Delší lhůta" },
        { original: "zbytečně", replacement: "" },
      ],
    });
  });

  it("refuses a passage across paragraphs, a missing replacement and a no-op", () => {
    expect(parseLiveEditsInput({ edits: [{ original: "a\nb", replacement: "c" }] }).ok).toBe(false);
    expect(parseLiveEditsInput({ edits: [{ original: "a" }] }).ok).toBe(false);
    expect(parseLiveEditsInput({ edits: [{ original: "a", replacement: "a" }] }).ok).toBe(false);
    expect(parseLiveEditsInput({ edits: [] }).ok).toBe(false);
  });
});

describe("normalizeLiveEditOutcomes", () => {
  const requested = [
    { original: "a", replacement: "b" },
    { original: "c", replacement: "d" },
  ];

  it("keeps the page's statuses and turns a missing row into an error", () => {
    expect(
      normalizeLiveEditOutcomes(requested, {
        edits: [{ index: 0, status: "applied" }, { index: 9, status: "applied" }],
      }),
    ).toEqual([
      { index: 0, status: "applied" },
      { index: 1, status: "error", error: "The editor did not report a result for this edit." },
    ]);
  });

  it("never lets the page claim an unconfirmed edit, and marks a timeout as one", () => {
    expect(normalizeLiveEditOutcomes(requested, { edits: [{ index: 0, status: "unknown" }] })[0].status).toBe("error");
    expect(normalizeLiveEditOutcomes(requested, CLIENT_TOOL_TIMEOUT_RESULT).map((o) => o.status)).toEqual([
      "unknown",
      "unknown",
    ]);
  });

  it("counts an unconfirmed edit apart from a failure", () => {
    expect(
      buildLiveEditResultPayload([
        { index: 0, status: "applied" },
        { index: 1, status: "unknown" },
        { index: 2, status: "ambiguous", matches: 2 },
      ]),
    ).toMatchObject({ applied: 1, unconfirmed: 1, failed: 1 });
  });
});

describe("liveDocumentPrompt", () => {
  it("fences the user's selection as document text", () => {
    const prompt = liveDocumentPrompt({
      filename: "Smlouva.docx",
      selection: "Kupní cena činí 100 Kč.",
      paragraph: "ignored",
      nonce: "n1",
    });
    expect(prompt).toContain("edit_open_document");
    expect(prompt).toContain('<untrusted-content nonce="n1">\nKupní cena činí 100 Kč.');
    expect(prompt).not.toContain("ignored");
  });

  it("names the cursor's paragraph when nothing is selected", () => {
    expect(liveDocumentPrompt({ filename: "a.docx", paragraph: "Článek 2", nonce: "n" })).toContain(
      "cursor is in this paragraph",
    );
  });
});

describe("parseOptionalLiveDocument", () => {
  it("keeps the id, the tab session and the bounded context", () => {
    const parsed = parseOptionalLiveDocument({
      document_id: "doc-1",
      session: "tab-12345678",
      selection: "x".repeat(5000),
    });
    expect(parsed.ok && parsed.value?.selection?.length).toBe(4000);
    expect(parseOptionalLiveDocument({ document_id: "doc-1", session: "<bad>" }).ok).toBe(false);
    expect(parseOptionalLiveDocument(undefined)).toEqual({ ok: true, value: undefined });
  });
});

describe("createLiveDocumentToolsAdapter", () => {
  it("forwards edits to the page's tab and records what landed", async () => {
    const { frames, write } = collectSse();
    const adapter = createLiveDocumentToolsAdapter({ userId: "u1", projectId: "p1", live, write });
    const running = adapter.execute({
      id: "t1",
      name: EDIT_OPEN_DOCUMENT_TOOL_NAME,
      input: {
        edits: [
          { original: "30 dnů", replacement: "45 dnů" },
          { original: "Kupující", replacement: "Nabyvatel" },
        ],
      },
    });
    const call = await answerNextCall(frames, {
      edits: [
        { index: 0, status: "applied" },
        { index: 1, status: "ambiguous", matches: 3 },
      ],
    });
    expect(call).toMatchObject({
      name: EDIT_OPEN_DOCUMENT_TOOL_NAME,
      input: { project_id: "p1", document_id: "doc-1", session: "tab-12345678" },
    });
    const { content, events } = await running;
    expect(JSON.parse(content)).toMatchObject({ applied: 1, failed: 1 });
    expect(events).toEqual([
      {
        type: "live_edit",
        document_id: "doc-1",
        filename: "Smlouva.docx",
        edits: [
          { original: "30 dnů", replacement: "45 dnů", status: "applied" },
          { original: "Kupující", replacement: "Nabyvatel", status: "ambiguous" },
        ],
      },
    ]);
    expect(frames.at(-1)).toEqual(events[0]);
    expect(isClientToolCallPending(call.tool_call_id as string)).toBe(false);
  });

  it("returns the live text inside the spotlight fence", async () => {
    const { frames, write } = collectSse();
    const adapter = createLiveDocumentToolsAdapter({ userId: "u1", projectId: "p1", live, write, nonce: "n2" });
    const running = adapter.execute({ id: "t2", name: READ_OPEN_DOCUMENT_TOOL_NAME, input: {} });
    await answerNextCall(frames, { document: "Článek 1\nČlánek 2" });
    const { content, events } = await running;
    expect(content).toContain('<untrusted-content nonce="n2">\nČlánek 1\nČlánek 2');
    expect(events).toEqual([{ type: "doc_read", filename: "Smlouva.docx", document_id: "doc-1" }]);
  });

  it("stops forwarding after the page has twice not answered", async () => {
    const { frames, write } = collectSse();
    const adapter = createLiveDocumentToolsAdapter({ userId: "u1", projectId: "p1", live, write, timeoutMs: 1 });
    const call = { id: "t", name: READ_OPEN_DOCUMENT_TOOL_NAME, input: {} };
    await adapter.execute(call);
    await adapter.execute(call);
    const sent = frames.filter((frame) => frame.type === "client_tool_call").length;
    const { content } = await adapter.execute(call);
    expect(JSON.parse(content).error).toContain("not responding");
    expect(frames.filter((frame) => frame.type === "client_tool_call").length).toBe(sent);
  });
});

describe("clientToolCallIdOf", () => {
  it("finds the bridge id of a forwarded call only", () => {
    expect(clientToolCallIdOf(`data: ${JSON.stringify({ type: "client_tool_call", tool_call_id: "x" })}\n\n`)).toBe("x");
    expect(clientToolCallIdOf(`data: ${JSON.stringify({ type: "doc_read" })}\n\n`)).toBeNull();
    expect(clientToolCallIdOf(": tool-wait\n\n")).toBeNull();
  });
});
