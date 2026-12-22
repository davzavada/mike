import { beforeEach, describe, expect, it, vi } from "vitest";
import { tableDb } from "../../../__tests__/helpers/tableDb";
import { DOCUMENT_IN_WORD } from "../../../lib/wordReservations";

// Somebody has the document open in desktop Word: every write that would
// change it under them is refused, for them and for everybody else.
vi.mock("../../../lib/access", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../../lib/access")>()),
    ensureDocAccess: async () => ({ ok: true, isCreator: true, projectRole: "owner" }),
    createDocumentAccessChecker: () => async () =>
        ({ ok: true, isCreator: true, projectRole: "owner" }),
}));
vi.mock("../../../lib/storage", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../../lib/storage")>()),
    uploadFile: vi.fn(async () => {
        throw new Error("nothing may be written");
    }),
}));

import { deleteDocument } from "../documents.access";
import { overwriteWithDraft, replaceWithDraft } from "../documents.drafts";
import { resolveEdit } from "../documents.edits";
import { setDocumentLock } from "../documents.lock";
import { saveSignedPdfVersion } from "../documents.signing";
import { getDocumentStatuses } from "../documents.status";
import { applyTrackedEditsToDocument } from "../documents.trackedEdits";
import { createVersionFromDocument, deleteVersion } from "../documents.versions";

const DOC = "11111111-1111-4111-8111-111111111111";
const setup = (extra: Record<string, Record<string, unknown>[]> = {}) =>
    tableDb({
        documents: [
            { id: DOC, user_id: "me", project_id: "project", current_version_id: "v1" },
        ],
        document_versions: [
            { id: "v1", document_id: DOC, storage_path: "a", filename: "A.docx", file_type: "docx", is_draft: false },
            { id: "draft", document_id: DOC, storage_path: "b", filename: "A.docx", file_type: "docx", is_draft: true },
        ],
        document_word_sessions: [
            {
                id: "s",
                document_id: DOC,
                user_id: "anna",
                locked_at: "2026-12-22T10:00:00.000Z",
                lock_expires_at: new Date(Date.now() + 60_000).toISOString(),
            },
        ],
        ...extra,
    });
type Fake = ReturnType<typeof setup>;
const actor = { documentId: DOC, userId: "me", userEmail: "me@example.com" };

const refused: [string, (fake: Fake) => Promise<unknown>][] = [
    ["deleting it", ({ db }) => deleteDocument(DOC, "me", db)],
    ["locking it", ({ db }) => setDocumentLock(db, { ...actor, locked: true })],
    [
        "adding a version",
        ({ db }) =>
            createVersionFromDocument(
                { ...actor, sourceDocumentId: "other", requestedFilename: undefined } as never,
                db,
            ),
    ],
    ["deleting a version", ({ db }) => deleteVersion(DOC, "v1", "me", undefined, db)],
    ["replacing it with a draft", ({ db }) => replaceWithDraft(db, { ...actor, versionId: "draft" })],
    ["writing a draft over it", ({ db }) => overwriteWithDraft(db, { ...actor, versionId: "draft" })],
    [
        "saving a signed copy into it",
        ({ db }) =>
            saveSignedPdfVersion(db, {
                ...actor,
                expectedVersionId: "v1",
                pdf: Buffer.from("%PDF-"),
            }),
    ],
];

beforeEach(() => vi.clearAllMocks());

describe("a document open in Word", () => {
    it.each(refused)("refuses %s", async (_label, act) => {
        const fake = setup();
        expect(await act(fake)).toMatchObject({ ok: false, detail: DOCUMENT_IN_WORD });
        expect(fake.calls.every((call) => call.op === "select")).toBe(true);
    });

    it("refuses accepting a change in it", async () => {
        const fake = setup({
            document_edits: [
                { id: "e", document_id: DOC, version_id: "v1", status: "pending", change_id: "1" },
            ],
        });
        const result = await resolveEdit("accept", DOC, "e", "me", undefined, fake.db);
        expect(result).toMatchObject({ ok: false, status: 403, detail: DOCUMENT_IN_WORD });
        expect(fake.calls.every((call) => call.op === "select")).toBe(true);
    });

    it("refuses the assistant's edit unless it goes into a draft", async () => {
        const params = { ...actor, edits: [], db: undefined };
        const fake = setup();
        const direct = await applyTrackedEditsToDocument({ ...params, db: fake.db } as never);
        expect(direct).toMatchObject({ ok: false });
        expect((direct as { error: string }).error).toContain("open in Word");
        const draft = await applyTrackedEditsToDocument({
            ...params,
            db: setup().db,
            asDraft: true,
        } as never);
        expect((draft as { error?: string }).error ?? "").not.toContain("open in Word");
    });

    it("may still be unlocked", async () => {
        const fake = setup();
        fake.tables.documents[0].locked_at = "2026-12-22T10:00:00.000Z";
        expect(await setDocumentLock(fake.db, { ...actor, locked: false })).toMatchObject({ ok: true });
    });

    it("is reported to lists as taken and not replaceable", async () => {
        const result = await getDocumentStatuses(setup().db, { documentIds: [DOC], userId: "me" });
        expect(result).toMatchObject({
            ok: true,
            data: [{ can_edit: false, can_delete: false, word_session: { user_id: "anna" } }],
        });
    });
});
