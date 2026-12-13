import { beforeEach, expect, it, vi } from "vitest";
import type { Db } from "../../../../lib/supabase";

const { runEditDocument } = vi.hoisted(() => ({ runEditDocument: vi.fn() }));
vi.mock("../tools/documentOps", async (original) => ({
  ...(await original<typeof import("../tools/documentOps")>()),
  runEditDocument,
}));

import { runToolCalls } from "../tools/toolDispatcher";

beforeEach(() => {
  runEditDocument.mockReset();
  runEditDocument.mockImplementation(async ({ asDraft }) => ({
    ok: true,
    version_id: "draft-1",
    version_number: 2,
    storage_path: "draft-path",
    download_url: "",
    annotations: [{ kind: "edit", edit_id: "e1", document_id: "d1", version_id: "draft-1", draft: asDraft === true }],
    errors: [],
    draft: asDraft === true,
  }));
});

const edit = (editsAsDrafts: boolean, turnEditState = new Map()) =>
  runToolCalls(
    [{ id: "call-1", function: { name: "edit_document", arguments: JSON.stringify({ doc_id: "doc-0", edits: [{ find: "a", replace: "b" }] }) } }],
    new Map([["doc-0", { filename: "Lease.docx", file_type: "docx", storage_path: "active" }]]) as never,
    "u1",
    {} as Db,
    vi.fn(),
    undefined,
    undefined,
    { "doc-0": { document_id: "d1", version_id: "v1", version_number: 1 } } as never,
    turnEditState,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { editsAsDrafts },
  );

it("asks for a draft from the web chats and tells the model the original is unchanged", async () => {
  const turnEditState = new Map();
  const result = await edit(true, turnEditState);
  const [args] = runEditDocument.mock.calls[0];
  expect(args.asDraft).toBe(true);
  expect(args.reuseVersion).toBeUndefined();
  // A draft collapses edits itself; the turn's version reuse is not used.
  expect(turnEditState.size).toBe(0);
  const content = JSON.parse((result.toolResults[0] as { content: string }).content);
  expect(content).toMatchObject({ ok: true, draft: true, version_id: "draft-1" });
  expect(content.draft_notice).toMatch(/draft/);
  expect(content.draft_notice).toMatch(/original document is unchanged/);
  expect(content.next_required_action).toMatch(/save as a new document, as a new version, over the current version, or download/);
  expect(result.docsEdited[0].annotations[0]).toMatchObject({ draft: true, version_id: "draft-1" });
});

it("keeps publishing versions for surfaces that do not use drafts", async () => {
  const turnEditState = new Map();
  const result = await edit(false, turnEditState);
  const [args] = runEditDocument.mock.calls[0];
  expect(args.asDraft).toBeUndefined();
  expect(turnEditState.get("d1")).toMatchObject({ versionId: "draft-1" });
  const content = JSON.parse((result.toolResults[0] as { content: string }).content);
  expect(content.draft).toBeUndefined();
});
