import { beforeEach, expect, it, vi } from "vitest";
import type { DocIndex, DocStore } from "../../types";
import type { Db } from "../../../../../lib/supabase";
const mocks = vi.hoisted(() => ({ rename: vi.fn() }));
vi.mock("../../../../documents/documents.service", async (load) => ({
  ...await load<typeof import("../../../../documents/documents.service")>(), renameDocument: mocks.rename,
}));
import { runToolCalls } from "../toolDispatcher";
import { isDocumentMutatingTool } from "../toolSchemas";

function setup() {
  const store: DocStore = new Map([["doc-0", { filename: "message_396819.eml", file_type: "eml", storage_path: "x" }]]);
  const index: DocIndex = { "doc-0": { document_id: "document-1", filename: "message_396819.eml" } };
  const frames: string[] = [];
  return { store, index, frames, write: (line: string) => void frames.push(line) };
}

function rename(args: Record<string, unknown>, ctx: ReturnType<typeof setup>, projectId: string | null = "project-1") {
  return runToolCalls(
    [{ id: "call", function: { name: "rename_document", arguments: JSON.stringify(args) } }],
    ctx.store, "actor", {} as Db, ctx.write, undefined, undefined, ctx.index, undefined, undefined, projectId,
    undefined, undefined, undefined, { userEmail: "actor@example.test" },
  );
}

beforeEach(() => vi.resetAllMocks());

it("renames a project document through the documents module and records it", async () => {
  mocks.rename.mockResolvedValue({ ok: true, data: { id: "document-1", filename: "Unicare – návrh smlouvy.eml" } });
  const ctx = setup();
  const result = await rename({ doc_id: "doc-0", new_filename: "Unicare – návrh smlouvy" }, ctx);
  expect(mocks.rename).toHaveBeenCalledWith(expect.anything(), {
    userId: "actor",
    userEmail: "actor@example.test",
    documentId: "document-1",
    scope: { kind: "project", projectId: "project-1" },
    filename: "Unicare – návrh smlouvy",
  });
  const renamed = { document_id: "document-1", old_filename: "message_396819.eml", filename: "Unicare – návrh smlouvy.eml" };
  expect(result.docsRenamed).toEqual([renamed]);
  expect(ctx.frames).toContain(`data: ${JSON.stringify({ type: "doc_renamed", ...renamed })}\n\n`);
  expect(JSON.parse((result.toolResults[0] as { content: string }).content)).toEqual({ ok: true, filename: renamed.filename });
  // Later calls in the turn use the new name.
  expect(ctx.store.get("doc-0")?.filename).toBe(renamed.filename);
  expect(ctx.index["doc-0"].filename).toBe(renamed.filename);
});

it("passes on a refusal and renames nothing outside a project", async () => {
  mocks.rename.mockResolvedValue({ ok: false, kind: "forbidden", detail: "This document is locked." });
  const ctx = setup();
  const refused = await rename({ doc_id: "doc-0", new_filename: "x" }, ctx);
  expect(JSON.parse((refused.toolResults[0] as { content: string }).content)).toEqual({ ok: false, error: "This document is locked." });
  expect(refused.docsRenamed).toEqual([]);

  mocks.rename.mockClear();
  const outside = await rename({ doc_id: "doc-0", new_filename: "x" }, setup(), null);
  expect(mocks.rename).not.toHaveBeenCalled();
  expect(JSON.parse((outside.toolResults[0] as { content: string }).content).ok).toBe(false);
});

it("is a document-writing tool, so read-only collaborators do not get it", () => {
  expect(isDocumentMutatingTool("rename_document")).toBe(true);
});
