import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tableDb } from "../../../__tests__/helpers/tableDb";
import type { Db } from "../../../lib/supabase";

// Assistant drafts end to end over an in-memory PostgREST stand-in. The
// version RPCs are simulated with the semantics of the SQL functions in
// migrations/20261205_01_assistant_edit_drafts.sql.

const objects = vi.hoisted(() => new Map<string, Buffer>());
const mocks = vi.hoisted(() => ({
  docAccess: vi.fn(),
  enqueueConversion: vi.fn(),
}));

vi.mock("../../../lib/storage", () => ({
  downloadFile: vi.fn(async (key: string) => {
    const bytes = objects.get(key);
    return bytes ? (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer) : null;
  }),
  uploadFile: vi.fn(async (key: string, body: ArrayBuffer) => {
    objects.set(key, Buffer.from(body));
  }),
  deleteFile: vi.fn(async (key: string) => void objects.delete(key)),
  deleteFileBestEffort: vi.fn(async (key: string) => void objects.delete(key)),
  storageKey: (user: string, doc: string) => `documents/${user}/${doc}/source.docx`,
  versionStorageKey: (user: string, doc: string, slug: string) => `documents/${user}/${doc}/versions/${slug}.docx`,
  extractedTextKey: (id: string) => `extracted-text/${id}.txt`,
  assertStorageConfigured: vi.fn(),
}));
vi.mock("../../../lib/dbq/enqueue", () => ({
  requestDocumentCleanupDelivery: vi.fn(async () => 0),
  enqueueStorageCleanup: vi.fn(),
  enqueueDbJob: vi.fn(),
}));
vi.mock("../documents.indexing", () => ({ processDocumentTextInline: vi.fn(async () => {}) }));
vi.mock("../../../lib/convert", () => ({
  docxToPdf: vi.fn(async () => Buffer.from("pdf")),
  convertedPdfKey: (user: string, doc: string) => `converted-pdfs/${user}/${doc}.pdf`,
}));
vi.mock("../../../lib/queue/conversionQueue", () => ({ enqueueConversion: mocks.enqueueConversion }));
vi.mock("../../../lib/downloadTokens", () => ({
  buildDownloadUrl: (path: string) => `download:${path}`,
}));
// Byte-level tracked-change work is covered by its own tests; here each
// edit appends a marker and each resolution appends the decision.
vi.mock("../../../lib/docxTrackedChanges", () => ({
  applyTrackedEdits: vi.fn(async (bytes: Buffer, edits: { find: string }[]) => ({
    bytes: Buffer.concat([bytes, Buffer.from(`+${edits.map((e) => e.find).join(",")}`)]),
    changes: edits.map((e) => ({
      id: `change-${e.find}`, delId: `del-${e.find}`, insId: `ins-${e.find}`,
      deletedText: e.find, insertedText: "new", contextBefore: "", contextAfter: "",
    })),
    errors: [],
  })),
  resolveTrackedChange: vi.fn(async (bytes: Buffer, _ids: string[], mode: string) => ({
    bytes: Buffer.concat([bytes, Buffer.from(`|${mode}`)]),
    found: true,
  })),
}));
vi.mock("../../../lib/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/access")>()),
  ensureDocAccess: mocks.docAccess,
}));

import { applyTrackedEditsToDocument } from "../documents.trackedEdits";
import { resolveEdit } from "../documents.edits";
import { listVersions } from "../documents.versions";
import { discardDraft, editedFilename, getDraft, overwriteWithDraft, replaceWithDraft, saveDraftAsNew } from "../documents.drafts";

type Row = Record<string, unknown>;
let clock = 0;
const stamp = () => new Date(Date.UTC(2026, 11, 5, 0, 0, clock++)).toISOString();

function arrange() {
  objects.clear();
  objects.set("docs/v1.docx", Buffer.from("original"));
  const tables: Record<string, Row[]> = {
    documents: [{
      id: "doc-1", user_id: "user-1", project_id: "project-1", org_id: null, workflow_id: null,
      folder_id: "folder-1", library_kind: "file", library_folder_id: null,
      current_version_id: "v1", status: "ready", archived_at: null,
    }],
    document_versions: [{
      id: "v1", document_id: "doc-1", storage_path: "docs/v1.docx", pdf_storage_path: "docs/v1.pdf",
      source: "upload", version_number: 1, filename: "Lease.docx", file_type: "docx",
      is_draft: false, deleted_at: null, draft_saved_as_document_id: null, created_at: stamp(),
    }],
    document_edits: [],
    user_profiles: [],
  };
  const fake = tableDb(tables);
  const versions = () => tables.document_versions;
  const doc = (id: string) => tables.documents.find((d) => d.id === id);
  const rpc = vi.fn(async (name: string, p: Record<string, unknown>) => {
    if (name === "create_document_version") {
      const v = p.p_version as Row;
      const draft = v.is_draft === true;
      if (draft && versions().some((r) => r.document_id === p.p_document_id && r.is_draft && !r.deleted_at))
        return { data: null, error: { code: "23505", message: "duplicate" } };
      const number = (v.version_number as number | undefined) ??
        Math.max(1, ...versions().filter((r) => r.document_id === p.p_document_id).map((r) => (r.version_number as number) ?? 0)) + 1;
      const row = {
        pdf_storage_path: null, ...v, id: randomUUID(), document_id: p.p_document_id,
        version_number: number, is_draft: draft, deleted_at: null, draft_saved_as_document_id: null, created_at: stamp(),
      };
      versions().push(row);
      if (p.p_activate && !draft) doc(p.p_document_id as string)!.current_version_id = row.id;
      return { data: { ...row }, error: null };
    }
    if (name === "activate_document_version") {
      const row = versions().find((r) => r.id === p.p_version_id && r.document_id === p.p_document_id && !r.deleted_at);
      if (!row) return { data: false, error: null };
      if (row.is_draft) {
        const max = Math.max(0, ...versions().filter((r) => r.document_id === p.p_document_id && r !== row).map((r) => r.version_number as number));
        row.is_draft = false;
        if (max >= (row.version_number as number)) row.version_number = max + 1;
      }
      doc(p.p_document_id as string)!.current_version_id = row.id;
      return { data: true, error: null };
    }
    if (name === "discard_document_draft") {
      const row = versions().find((r) => r.id === p.p_version_id && r.document_id === p.p_document_id);
      if (!row) return { data: { kind: "version_not_found" }, error: null };
      if (row.deleted_at) return { data: { kind: "already_closed", saved_as_document_id: row.draft_saved_as_document_id }, error: null };
      if (!row.is_draft) return { data: { kind: "not_draft" }, error: null };
      Object.assign(row, {
        storage_path: null, pdf_storage_path: null, deleted_at: stamp(), deleted_by: p.p_actor_id,
        draft_saved_as_document_id: p.p_saved_as_document_id ?? null,
      });
      return { data: { kind: "discarded", saved_as_document_id: p.p_saved_as_document_id ?? null }, error: null };
    }
    throw new Error(`unexpected rpc ${name}`);
  });
  const db = { ...fake.db, rpc } as unknown as Db;
  return { db, tables, rpc, doc, versions };
}

const editor = { ok: true, isCreator: true, orgRole: null, projectRole: "editor" };
const actor = (versionId: string) => ({ documentId: "doc-1", versionId, userId: "user-1", userEmail: "u@example.test" });
const edit = (db: Db, find: string, asDraft = true) =>
  applyTrackedEditsToDocument({
    documentId: "doc-1", userId: "user-1", userEmail: "u@example.test", db, asDraft,
    edits: [{ find, replace: "new", context_before: "", context_after: "" }],
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.docAccess.mockResolvedValue(editor);
});

describe("assistant edits as drafts", () => {
  it("writes the first edit into a new draft and leaves the active version untouched", async () => {
    const { db, tables, doc, rpc } = arrange();
    const result = await edit(db, "rent");
    if (!result.ok) throw new Error(result.error);

    expect(result.draft).toBe(true);
    expect(doc("doc-1")!.current_version_id).toBe("v1");
    expect(objects.get("docs/v1.docx")!.toString()).toBe("original");
    const draft = tables.document_versions.find((r) => r.id === result.version_id)!;
    expect(draft).toMatchObject({ is_draft: true, source: "assistant_edit", filename: "Lease.docx", deleted_at: null });
    expect(objects.get(draft.storage_path as string)!.toString()).toBe("original+rent");
    expect(tables.document_edits).toEqual([expect.objectContaining({ version_id: result.version_id, status: "pending" })]);
    expect(result.annotations).toEqual([expect.objectContaining({ draft: true, version_id: result.version_id })]);
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("activate_document_version");
    // Drafts stay out of the document's version history.
    const listed = await listVersions("doc-1", "user-1", "u@example.test", db);
    expect(listed.ok && listed.versions.map((v) => (v as Row).id)).toEqual(["v1"]);
  });

  it("applies a later edit on top of the open draft and updates the same row", async () => {
    const { db, tables } = arrange();
    const first = await edit(db, "rent");
    const second = await edit(db, "term");
    if (!first.ok || !second.ok) throw new Error("edit failed");

    expect(second.version_id).toBe(first.version_id);
    expect(tables.document_versions.filter((r) => r.is_draft)).toHaveLength(1);
    expect(tables.document_versions).toHaveLength(2);
    const draft = tables.document_versions.find((r) => r.id === first.version_id)!;
    expect(draft.storage_path).toBe(second.storage_path);
    expect(second.storage_path).not.toBe(first.storage_path);
    expect(objects.get(second.storage_path)!.toString()).toBe("original+rent+term");
    expect(tables.documents[0].current_version_id).toBe("v1");
  });

  it("keeps publishing an active version for callers that do not ask for a draft", async () => {
    const { db, tables } = arrange();
    const result = await edit(db, "rent", false);
    if (!result.ok) throw new Error(result.error);
    expect(result.draft).toBe(false);
    expect(tables.documents[0].current_version_id).toBe(result.version_id);
    expect(result.annotations[0].draft).toBeUndefined();
  });

  it("resolves a draft's edit in the draft, not in the active version", async () => {
    const { db, tables } = arrange();
    const result = await edit(db, "rent");
    if (!result.ok) throw new Error(result.error);
    const editId = tables.document_edits[0].id as string;

    const resolved = await resolveEdit("accept", "doc-1", editId, "user-1", "u@example.test", db);
    expect(resolved).toMatchObject({ ok: true, body: { version_id: result.version_id } });
    const draft = tables.document_versions.find((r) => r.id === result.version_id)!;
    expect(objects.get(draft.storage_path as string)!.toString()).toBe("original+rent|accept");
    expect(tables.document_versions[0].storage_path).toBe("docs/v1.docx");
    expect(objects.get("docs/v1.docx")!.toString()).toBe("original");
    expect(tables.document_edits[0].status).toBe("accepted");
  });

  it("refuses to resolve an edit of a draft that was discarded", async () => {
    const { db, tables } = arrange();
    const result = await edit(db, "rent");
    if (!result.ok) throw new Error(result.error);
    await discardDraft(db, actor(result.version_id));
    const resolved = await resolveEdit("reject", "doc-1", tables.document_edits[0].id as string, "user-1", undefined, db);
    expect(resolved).toMatchObject({ ok: false, status: 409 });
  });
});

describe("draft routes' services", () => {
  it("reports a draft's state with its download link", async () => {
    const { db } = arrange();
    const result = await edit(db, "rent");
    if (!result.ok) throw new Error(result.error);
    expect(await getDraft(db, actor(result.version_id))).toEqual({
      ok: true,
      data: {
        state: "draft", document_id: "doc-1", version_id: result.version_id, filename: "Lease.docx",
        download_url: `download:${result.storage_path}`, new_document_id: null,
      },
    });
  });

  it("replaces the document with the draft and keeps the old version as a backup", async () => {
    const { db, tables } = arrange();
    const result = await edit(db, "rent");
    if (!result.ok) throw new Error(result.error);

    const replaced = await replaceWithDraft(db, actor(result.version_id));
    expect(replaced).toMatchObject({ ok: true, data: { state: "replaced", version_id: result.version_id } });
    expect(tables.documents[0].current_version_id).toBe(result.version_id);
    expect(tables.document_versions.find((r) => r.id === "v1")).toMatchObject({ deleted_at: null, storage_path: "docs/v1.docx" });
    expect(tables.document_versions.find((r) => r.id === result.version_id)).toMatchObject({ is_draft: false });
    // Idempotent, and now an ordinary version in the history.
    expect(await replaceWithDraft(db, actor(result.version_id))).toMatchObject({ ok: true, data: { state: "replaced" } });
    const listed = await listVersions("doc-1", "user-1", undefined, db);
    expect(listed.ok && listed.versions.map((v) => (v as Row).id)).toEqual(["v1", result.version_id]);
    // A later edit starts a fresh draft from the new active version.
    const next = await edit(db, "term");
    expect(next.ok && next.version_id).not.toBe(result.version_id);
  });

  it("writes the draft over the current version without adding a version", async () => {
    const { db, tables } = arrange();
    const result = await edit(db, "rent");
    if (!result.ok) throw new Error(result.error);

    const overwritten = await overwriteWithDraft(db, actor(result.version_id));
    expect(overwritten).toMatchObject({ ok: true, data: { state: "overwritten", new_document_id: null } });
    expect(tables.documents[0].current_version_id).toBe("v1");
    const current = tables.document_versions.find((r) => r.id === "v1")!;
    expect(current).toMatchObject({ deleted_at: null, version_number: 1, filename: "Lease.docx" });
    expect(current.storage_path).not.toBe("docs/v1.docx");
    expect(objects.get(current.storage_path as string)!.toString()).toBe("original+rent");
    expect(tables.document_versions.find((r) => r.id === result.version_id)).toMatchObject({
      deleted_at: expect.any(String), storage_path: null, draft_saved_as_document_id: "doc-1",
    });
    const listed = await listVersions("doc-1", "user-1", undefined, db);
    expect(listed.ok && listed.versions.map((v) => (v as Row).id)).toEqual(["v1"]);
    // Idempotent; the other ways to save are closed.
    expect(await overwriteWithDraft(db, actor(result.version_id))).toMatchObject({ ok: true, data: { state: "overwritten" } });
    expect(await replaceWithDraft(db, actor(result.version_id))).toMatchObject({ ok: false, kind: "conflict" });
    expect(await saveDraftAsNew(db, actor(result.version_id))).toMatchObject({ ok: false, kind: "conflict" });
  });

  it("does not write a draft over a locked document", async () => {
    const { db, tables } = arrange();
    const result = await edit(db, "rent");
    if (!result.ok) throw new Error(result.error);
    tables.documents[0].locked_at = stamp();
    expect(await overwriteWithDraft(db, actor(result.version_id))).toMatchObject({ ok: false, kind: "forbidden" });
    expect(tables.document_versions.find((r) => r.id === "v1")).toMatchObject({ storage_path: "docs/v1.docx" });
  });

  it("saves the draft as a new document next to the original and closes the draft", async () => {
    const { db, tables } = arrange();
    const result = await edit(db, "rent");
    if (!result.ok) throw new Error(result.error);

    const saved = await saveDraftAsNew(db, actor(result.version_id));
    if (!saved.ok) throw new Error("save failed");
    const newId = saved.data.new_document_id!;
    expect(saved.data).toMatchObject({ state: "saved_as_new", download_url: null, document: { id: newId, filename: "Lease (edited).docx" } });
    expect(tables.documents.find((d) => d.id === newId)).toMatchObject({
      project_id: "project-1", folder_id: "folder-1", user_id: "user-1", status: "ready",
    });
    const copy = tables.document_versions.find((r) => r.document_id === newId)!;
    expect(copy).toMatchObject({ version_number: 1, is_draft: false, filename: "Lease (edited).docx", pdf_storage_path: expect.any(String) });
    expect(objects.get(copy.storage_path as string)!.toString()).toBe("original+rent");
    expect(tables.documents.find((d) => d.id === newId)!.current_version_id).toBe(copy.id);
    expect(tables.document_versions.find((r) => r.id === result.version_id)).toMatchObject({
      draft_saved_as_document_id: newId, deleted_at: expect.any(String), storage_path: null,
    });
    expect(tables.documents[0].current_version_id).toBe("v1");

    // Idempotent: the same document, not a second copy.
    const again = await saveDraftAsNew(db, actor(result.version_id));
    expect(again).toMatchObject({ ok: true, data: { new_document_id: newId } });
    expect(tables.documents).toHaveLength(2);
    expect(await replaceWithDraft(db, actor(result.version_id))).toMatchObject({ ok: false, kind: "conflict" });
  });

  it("uses a requested filename, keeping the extension", async () => {
    const { db } = arrange();
    const result = await edit(db, "rent");
    if (!result.ok) throw new Error(result.error);
    const saved = await saveDraftAsNew(db, { ...actor(result.version_id), filename: "Lease v2" });
    expect(saved).toMatchObject({ ok: true, data: { document: { filename: "Lease v2.docx" } } });
    expect(editedFilename("Contract.final.docx")).toBe("Contract.final (edited).docx");
  });

  it("discards the draft without touching the active version", async () => {
    const { db, tables } = arrange();
    const result = await edit(db, "rent");
    if (!result.ok) throw new Error(result.error);

    const discarded = await discardDraft(db, actor(result.version_id));
    expect(discarded).toMatchObject({ ok: true, data: { state: "discarded", download_url: null, new_document_id: null } });
    expect(tables.document_versions.find((r) => r.id === result.version_id)).toMatchObject({ deleted_at: expect.any(String), storage_path: null });
    expect(tables.documents[0].current_version_id).toBe("v1");
    expect(await discardDraft(db, actor(result.version_id))).toMatchObject({ ok: true, data: { state: "discarded" } });
    expect(await getDraft(db, actor(result.version_id))).toMatchObject({ ok: true, data: { state: "discarded" } });
    expect(await replaceWithDraft(db, actor(result.version_id))).toMatchObject({ ok: false, kind: "conflict", detail: "This draft was discarded." });
    // The next edit opens a new draft.
    const next = await edit(db, "term");
    expect(next.ok && next.version_id).not.toBe(result.version_id);
  });

  it("refuses a viewer by name and hides the draft from a stranger", async () => {
    const { db, tables } = arrange();
    const result = await edit(db, "rent");
    if (!result.ok) throw new Error(result.error);

    mocks.docAccess.mockResolvedValue({ ...editor, isCreator: false, projectRole: "viewer" });
    for (const op of [getDraft, replaceWithDraft, saveDraftAsNew, discardDraft])
      expect(await op(db, actor(result.version_id))).toMatchObject({ ok: false, kind: "forbidden" });
    mocks.docAccess.mockResolvedValue({ ok: false });
    for (const op of [getDraft, replaceWithDraft, saveDraftAsNew, discardDraft])
      expect(await op(db, actor(result.version_id))).toMatchObject({ ok: false, kind: "not_found" });
    expect(tables.documents).toHaveLength(1);
    expect(tables.document_versions.find((r) => r.id === result.version_id)).toMatchObject({ is_draft: true, deleted_at: null });
  });

  it("answers 404 for a version of another document", async () => {
    const { db } = arrange();
    expect(await getDraft(db, { ...actor("missing") })).toMatchObject({ ok: false, kind: "not_found" });
  });
});
