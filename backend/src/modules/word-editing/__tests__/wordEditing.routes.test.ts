import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tableDb } from "../../../__tests__/helpers/tableDb";

const mocks = vi.hoisted(() => ({
    db: { current: null as unknown },
    user: { current: "david" },
    role: { current: "editor" as "owner" | "editor" | "viewer" | null },
    files: new Map<string, Buffer>(),
    valid: { current: true },
    updateVersion: vi.fn(),
    createVersion: vi.fn(),
    recordAudit: vi.fn(),
}));

vi.mock("../../../lib/supabase", () => ({
    createServerSupabase: () => mocks.db.current,
}));
vi.mock("../../../middleware/auth", () => ({
    requireAuth: (_req: unknown, res: express.Response, next: () => void) => {
        res.locals.userId = mocks.user.current;
        res.locals.userEmail = `${mocks.user.current}@example.com`;
        next();
    },
}));
vi.mock("../../../lib/access", () => ({
    ensureDocAccess: async () =>
        mocks.role.current
            ? { ok: true, isCreator: false, projectRole: mocks.role.current }
            : { ok: false },
}));
vi.mock("../../../lib/audit", () => ({ recordAudit: mocks.recordAudit }));
vi.mock("../../../lib/extraction/isolated", () => ({
    ExtractionBusyError: class extends Error {},
    withExtractionRequest: (work: (extract: unknown) => unknown) =>
        work(async () => ({ text: "", valid: mocks.valid.current })),
}));
vi.mock("../../../lib/storage", async (importOriginal) => ({
    versionStorageKey: (await importOriginal<typeof import("../../../lib/storage")>())
        .versionStorageKey,
    downloadFile: async (key: string) => mocks.files.get(key) ?? null,
    uploadFile: async (key: string, bytes: ArrayBuffer) =>
        void mocks.files.set(key, Buffer.from(bytes)),
    headFile: async () => null,
    deleteFileBestEffort: async (key: string) => void mocks.files.delete(key),
}));
vi.mock("../../documents/documents.service", () => ({
    updateDocumentVersion: mocks.updateVersion,
    createDocumentVersion: mocks.createVersion,
}));

import { wordEditingRouter, wordSessionsRouter } from "../wordEditing.routes";
import { wordFileName } from "../wordEditing.sessions";

const WORD = "Microsoft Office Word/16.0";
const lockBody = (owner: string) =>
    '<?xml version="1.0"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope>' +
    `<D:locktype><D:write/></D:locktype><D:owner>${owner}</D:owner></D:lockinfo>`;

const app = express();
app.use("/word-edit", wordEditingRouter);
app.use(express.json());
app.use("/word-sessions", wordSessionsRouter);

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
const sessions = () => tables.document_word_sessions;
const versions = () => tables.document_versions;
const current = () =>
    versions().find((row) => row.id === tables.documents[0].current_version_id)!;
const content = (row: Row) => mocks.files.get(row.storage_path as string)?.toString();

/** Open in Word as a person; the path the backend sees for the link. */
async function open(user = "david", mode?: string) {
    mocks.user.current = user;
    const response = await request(app).post("/word-sessions/doc").send(mode ? { mode } : {});
    expect(response.status).toBe(200);
    const url = new URL(response.body.url);
    expect(url.origin).toBe("https://word.example.com");
    return {
        path: url.pathname.replace(/^\/api/, ""),
        url: response.body.url as string,
        editable: response.body.editable as boolean,
    };
}
const lock = (path: string, owner = "David") =>
    request(app).lock(path).set("User-Agent", WORD).send(lockBody(owner));
const refresh = (path: string, token: string) =>
    request(app).lock(path).set("If", `(${token})`);
const save = (path: string, text: string, token?: string) => {
    const put = request(app).put(path).set("Content-Type", "application/octet-stream");
    if (token) put.set("If", `(${token})`);
    return put.send(Buffer.from(text));
};
async function openAndLock(user = "david", mode?: string) {
    const { path } = await open(user, mode);
    const locked = await lock(path, user);
    expect(locked.status).toBe(200);
    expect((await request(app).get(path)).status).toBe(200);
    return { path, token: locked.headers["lock-token"] as string };
}
/** What a change made in Mike itself leaves behind. */
function changeInMike(text: string) {
    mocks.files.set("mike", Buffer.from(text));
    Object.assign(current(), { storage_path: "mike", content_sha256: "mike" });
}

beforeEach(() => {
    vi.stubEnv("WORD_ADDIN_URL", "https://word.example.com");
    vi.stubEnv("DOWNLOAD_SIGNING_SECRET", "test-secret");
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T10:00:00Z") });
    mocks.role.current = "editor";
    mocks.valid.current = true;
    mocks.files.clear();
    mocks.files.set("original", Buffer.from("first"));
    mocks.recordAudit.mockReset();
    const store = tableDb({
        documents: [
            {
                id: "doc",
                user_id: "david",
                project_id: "project",
                org_id: null,
                workflow_id: null,
                current_version_id: "v1",
                archived_at: null,
                locked_at: null,
            },
        ],
        document_versions: [
            {
                id: "v1",
                document_id: "doc",
                storage_path: "original",
                filename: "Kupní smlouva.docx",
                file_type: "docx",
                size_bytes: 5,
                content_sha256: null,
                created_at: "2026-12-20T10:00:00Z",
                deleted_at: null,
            },
        ],
        document_word_sessions: [],
        user_profiles: [
            { user_id: "david", email: "david@example.com", display_name: "David" },
            { user_id: "anna", email: "anna@example.com", display_name: "Anna" },
        ],
    });
    mocks.db.current = store.db;
    tables = store.tables;
    mocks.updateVersion.mockReset().mockImplementation(
        async (_db, _doc, id, patch, options) => {
            const row = versions().find(
                (item) => item.id === id && item.storage_path === options.expectedStoragePath,
            );
            if (row) Object.assign(row, patch);
            return { data: row ? { id } : null, error: null };
        },
    );
    mocks.createVersion.mockReset().mockImplementation(async (_db, version) => {
        const row = {
            id: `v${versions().length + 1}`,
            deleted_at: null,
            created_at: new Date().toISOString(),
            ...version,
        };
        versions().push(row);
        tables.documents[0].current_version_id = row.id;
        return { data: row, error: null };
    });
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

describe("opening in Word", () => {
    it("gives a link that keeps the document's name and works without a login", async () => {
        const { path, editable } = await open();
        expect(editable).toBe(true);
        expect(decodeURIComponent(path)).toMatch(/^\/word-edit\/[\w-]{43}\/Kupní smlouva\.docx$/);
        const response = await request(app).get(path).buffer(true);
        expect(response.status).toBe(200);
        expect(response.headers["cache-control"]).toContain("private");
        expect(JSON.stringify(sessions())).not.toContain(path.split("/")[2]);
    });

    it("gives the same link again, so Word brings the open window forward", async () => {
        const first = await open();
        await lock(first.path);
        tables.document_versions[0].filename = "Přejmenovaná.docx";
        expect((await open()).url).toBe(first.url);
        expect((await open("anna")).url).not.toBe(first.url);
        expect(sessions()).toHaveLength(2);
    });

    it("opens to read only when the person may not edit or somebody else is editing", async () => {
        await openAndLock("anna");
        expect((await open("david")).editable).toBe(false);
        sessions().length = 0;
        tables.documents[0].locked_at = "2026-12-22T09:00:00Z";
        expect((await open()).editable).toBe(false);
        tables.documents[0].locked_at = null;
        mocks.role.current = "viewer";
        const { path, editable } = await open();
        expect(editable).toBe(false);
        expect((await lock(path)).status).toBe(403);
        expect((await save(path, "x")).status).toBe(403);
        expect(content(current())).toBe("first");
    });

    it("refuses other files, strangers, unknown modes, and a server without the host", async () => {
        const post = () => request(app).post("/word-sessions/doc").send({});
        current().file_type = "pdf";
        expect((await post()).status).toBe(400);
        current().file_type = "docx";
        expect(
            (await request(app).post("/word-sessions/doc").send({ mode: "x" })).status,
        ).toBe(400);
        mocks.role.current = null;
        expect((await post()).status).toBe(404);
        mocks.role.current = "editor";
        vi.stubEnv("WORD_ADDIN_URL", "");
        expect((await post()).status).toBe(503);
        expect((await request(app).options("/word-edit/")).status).toBe(404);
    });
});

describe("the link", () => {
    it("opens nothing when it is altered, renamed, expired, or access was taken away", async () => {
        const { path } = await open();
        const altered = path.replace(/\/([\w-])([\w-]{42})\//, (_m, first, rest) =>
            `/${first === "A" ? "B" : "A"}${rest}/`,
        );
        expect((await request(app).get(altered)).status).toBe(404);
        expect((await request(app).get(path.replace(".docx", "2.docx"))).status).toBe(404);
        mocks.role.current = null;
        expect((await request(app).get(path)).status).toBe(404);
        mocks.role.current = "editor";
        expect((await request(app).get(path)).status).toBe(200);
        vi.setSystemTime(new Date("2026-12-30T10:00:00Z"));
        expect((await request(app).get(path)).status).toBe(404);
        // The next opening clears it away and starts with another one.
        expect((await open()).path).not.toBe(path);
        expect(sessions()).toHaveLength(1);
    });

    it("accepts a decomposed name, as macOS sends it", async () => {
        const { path } = await open();
        const name = decodeURIComponent(path.split("/")[3]).normalize("NFD");
        const response = await request(app).get(
            `/word-edit/${path.split("/")[2]}/${encodeURIComponent(name)}`,
        );
        expect(response.status).toBe(200);
    });

    it("advertises locking on the file and the folders above it", async () => {
        const { path } = await open();
        for (const url of [path, path.split("/").slice(0, 3).join("/"), "/word-edit/"]) {
            const response = await request(app).options(url);
            expect(response.status).toBe(200);
            expect(response.headers.dav).toBe("1, 2");
        }
        const found = await request(app).propfind(path).set("Depth", "0");
        expect(found.status).toBe(207);
        expect(found.text ?? found.body.toString()).toContain("Kupní smlouva.docx");
    });
});

describe("saving", () => {
    it("writes every save into the version that was opened", async () => {
        const { path, token } = await openAndLock();
        expect((await save(path, "second", token)).status).toBe(204);
        expect((await save(path, "third", token)).status).toBe(204);
        expect(versions()).toHaveLength(1);
        expect(content(current())).toBe("third");
        expect(current()).toMatchObject({
            filename: "Kupní smlouva.docx",
            size_bytes: 5,
            pdf_storage_path: null,
        });
        // One editing is one entry in the history.
        expect(mocks.recordAudit).toHaveBeenCalledOnce();
        expect(mocks.recordAudit.mock.calls[0][1]).toMatchObject({
            action: "document.edited_in_word",
            userId: "david",
            userEmail: "david@example.com",
            documentId: "doc",
        });
    });

    it("starts one new version when opened that way, and another next time", async () => {
        const { path, token } = await openAndLock("david", "new_version");
        await save(path, "second", token);
        await save(path, "third", token);
        expect(versions().map(content)).toEqual(["first", "third"]);
        await request(app).unlock(path).set("Lock-Token", token);
        const again = await openAndLock("david", "new_version");
        await save(again.path, "fourth", again.token);
        expect(versions().map(content)).toEqual(["first", "third", "fourth"]);
    });

    it("changes nothing when the content is the same", async () => {
        const { path, token } = await openAndLock("david", "new_version");
        await save(path, "second", token);
        mocks.updateVersion.mockClear();
        expect((await save(path, "second", token)).status).toBe(204);
        expect(versions()).toHaveLength(2);
        expect(mocks.updateVersion).not.toHaveBeenCalled();
    });

    it("never overwrites content this Word has not seen", async () => {
        const { path, token } = await openAndLock();
        changeInMike("somebody else's");
        expect((await save(path, "mine", token)).status).toBe(204);
        expect(versions().map(content)).toEqual(["somebody else's", "mine"]);
        await save(path, "mine again", token);
        expect(versions().map(content)).toEqual(["somebody else's", "mine again"]);
    });

    it("keeps the work when the document changes during the save itself", async () => {
        const { path, token } = await openAndLock();
        mocks.updateVersion.mockResolvedValueOnce({ data: null, error: null });
        expect((await save(path, "mine", token)).status).toBe(204);
        expect(versions().map(content)).toEqual(["first", "mine"]);
    });

    it("refuses an empty file and one that is not a Word document", async () => {
        const { path, token } = await openAndLock();
        expect((await save(path, "", token)).status).toBe(400);
        mocks.valid.current = false;
        expect((await save(path, "nonsense", token)).status).toBe(415);
        expect(content(current())).toBe("first");
        expect(mocks.files.size).toBe(1);
    });

    it("leaves no stray file behind when the version cannot be written", async () => {
        const { path, token } = await openAndLock();
        mocks.updateVersion.mockResolvedValueOnce({ data: null, error: new Error("down") });
        expect((await save(path, "mine", token)).status).toBe(500);
        expect([...mocks.files.keys()]).toEqual(["original"]);
    });
});

describe("the reservation", () => {
    it("ends when Word closes the document", async () => {
        const { path, token } = await openAndLock();
        expect((await request(app).unlock(path).set("Lock-Token", "<opaquelocktoken:x>")).status).toBe(409);
        expect(sessions()[0].lock_expires_at).not.toBeNull();
        expect((await request(app).unlock(path).set("Lock-Token", token)).status).toBe(204);
        expect(sessions()[0].lock_expires_at).toBeNull();
    });

    it("keeps a save without its token out", async () => {
        const { path } = await openAndLock();
        expect((await save(path, "x")).status).toBe(423);
        expect((await save(path, "x", "<opaquelocktoken:other>")).status).toBe(423);
        const other = await open("anna");
        expect((await save(other.path, "x")).status).toBe(423);
        expect(content(current())).toBe("first");
    });

    it("returns to the same person after a crash, not to another window", async () => {
        const { path, token } = await openAndLock();
        expect((await lock(path, "david")).headers["lock-token"]).toBe(token);
        expect((await lock(path, "Notebook")).status).toBe(423);
    });

    it("comes back after the computer slept through it, unless the document was taken", async () => {
        const { path, token } = await openAndLock();
        vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
        expect((await refresh(path, token)).status).toBe(200);
        expect(sessions()[0].lock_expires_at).toBe("2026-12-22T13:00:00.000Z");
        vi.setSystemTime(new Date("2026-12-22T15:00:00Z"));
        await openAndLock("anna");
        expect((await save(path, "mine", token)).status).toBe(423);
    });

    it("can be cancelled by anyone who may edit, and the open Word still saves safely", async () => {
        const { path, token } = await openAndLock();
        mocks.user.current = "anna";
        mocks.role.current = "viewer";
        expect((await request(app).delete("/word-sessions/doc")).status).toBe(403);
        mocks.role.current = "editor";
        expect((await request(app).delete("/word-sessions/doc")).status).toBe(200);
        expect(mocks.recordAudit.mock.calls[0][1]).toMatchObject({
            action: "document.word_released",
            userId: "anna",
        });
        expect((await refresh(path, token)).status).toBe(412);
        changeInMike("anna's");
        expect((await save(path, "mine", token)).status).toBe(204);
        expect(versions().map(content)).toEqual(["anna's", "mine"]);
    });
});

describe("wordFileName", () => {
    it("keeps the address short and free of what Word cannot open", () => {
        expect(wordFileName("Smlouva č. 5/2026: návrh #2.docx")).toBe("Smlouva č. 5 2026 návrh 2.docx");
        expect(encodeURIComponent(wordFileName(`${"ř".repeat(200)}.docx`)).length).toBeLessThan(140);
        expect(wordFileName("🏠".repeat(60)).length).toBeGreaterThan(5);
        expect(wordFileName(" ... .docx")).toBe("Dokument.docx");
        expect(wordFileName(null)).toBe("Dokument.docx");
    });
});
