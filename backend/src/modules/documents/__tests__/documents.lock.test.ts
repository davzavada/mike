import { beforeEach, describe, expect, it, vi } from "vitest";
import { tableDb } from "../../../__tests__/helpers/tableDb";
import {
    DOCUMENT_EDIT_FORBIDDEN,
    type ProjectRole,
} from "../../../lib/permissions";

const mocks = vi.hoisted(() => ({
    ensureDocumentAccess: vi.fn(),
    recordAudit: vi.fn(),
}));

vi.mock("../documents.access", () => ({
    ensureDocumentAccess: mocks.ensureDocumentAccess,
}));
vi.mock("../../../lib/audit", () => ({ recordAudit: mocks.recordAudit }));

import { DOCUMENT_UNLOCK_FORBIDDEN, setDocumentLock } from "../documents.lock";

const LOCKED_AT = "2026-12-10T10:00:00.000Z";

function setup(
    lock: { locked_at: string | null; locked_by: string | null },
    caller: { projectRole?: ProjectRole; isCreator?: boolean } = {},
) {
    const row = {
        id: "doc-1",
        user_id: "uploader",
        project_id: "project-1",
        org_id: "org-1",
        workflow_id: null,
        current_version_id: "version-1",
        ...lock,
    };
    const store = tableDb({
        documents: [row],
        document_versions: [{ id: "version-1", filename: "Smlouva od klienta.docx" }],
    });
    mocks.ensureDocumentAccess.mockResolvedValue({
        ok: true,
        isCreator: caller.isCreator ?? false,
        projectRole: caller.projectRole ?? "editor",
        doc: { ...row },
    });
    return { db: store.db, row };
}

const call = (db: ReturnType<typeof tableDb>["db"], locked: boolean, userId = "me") =>
    setDocumentLock(db, {
        documentId: "doc-1",
        userId,
        userEmail: "me@example.com",
        locked,
    });

beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("setDocumentLock", () => {
    it("locks a document for an editor and records who did it", async () => {
        const { db, row } = setup({ locked_at: null, locked_by: null });
        const result = await call(db, true);
        expect(result).toMatchObject({
            ok: true,
            data: { id: "doc-1", locked_by: "me" },
        });
        expect(row.locked_at).toEqual(expect.any(String));
        expect(row.locked_by).toBe("me");
        expect(mocks.recordAudit).toHaveBeenCalledWith(
            db,
            expect.objectContaining({
                action: "document.locked",
                documentId: "doc-1",
                projectId: "project-1",
                title: "Smlouva od klienta.docx",
            }),
        );
    });

    it("refuses a viewer", async () => {
        const { db, row } = setup(
            { locked_at: null, locked_by: null },
            { projectRole: "viewer" },
        );
        expect(await call(db, true)).toEqual({
            ok: false,
            kind: "forbidden",
            detail: DOCUMENT_EDIT_FORBIDDEN,
        });
        expect(row.locked_at).toBeNull();
        expect(mocks.recordAudit).not.toHaveBeenCalled();
    });

    it("hides a document the caller cannot open", async () => {
        const { db } = setup({ locked_at: null, locked_by: null });
        mocks.ensureDocumentAccess.mockResolvedValue({ ok: false, kind: "forbidden" });
        expect(await call(db, true)).toMatchObject({ ok: false, kind: "not_found" });
    });

    it("changes nothing when the document is already in the asked state", async () => {
        const { db, row } = setup({ locked_at: LOCKED_AT, locked_by: "someone" });
        expect(await call(db, true)).toEqual({
            ok: true,
            data: { id: "doc-1", locked_at: LOCKED_AT, locked_by: "someone" },
        });
        expect(row.locked_by).toBe("someone");
        expect(mocks.recordAudit).not.toHaveBeenCalled();
    });

    it("lets the person who locked it unlock it", async () => {
        const { db, row } = setup({ locked_at: LOCKED_AT, locked_by: "me" });
        expect(await call(db, false)).toEqual({
            ok: true,
            data: { id: "doc-1", locked_at: null, locked_by: null },
        });
        expect(row.locked_at).toBeNull();
        expect(mocks.recordAudit).toHaveBeenCalledWith(
            db,
            expect.objectContaining({ action: "document.unlocked" }),
        );
    });

    it("refuses another editor who wants to unlock it", async () => {
        const { db, row } = setup({ locked_at: LOCKED_AT, locked_by: "someone" });
        expect(await call(db, false)).toEqual({
            ok: false,
            kind: "forbidden",
            detail: DOCUMENT_UNLOCK_FORBIDDEN,
        });
        expect(row.locked_at).toBe(LOCKED_AT);
    });

    it.each([
        ["the uploader", { isCreator: true }],
        ["a project owner", { projectRole: "owner" as const }],
    ])("lets %s unlock a document someone else locked", async (_who, caller) => {
        const { db, row } = setup(
            { locked_at: LOCKED_AT, locked_by: "someone" },
            caller,
        );
        expect(await call(db, false)).toMatchObject({
            ok: true,
            data: { locked_at: null },
        });
        expect(row.locked_at).toBeNull();
    });
});
