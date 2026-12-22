import express from "express";
import JSZip from "jszip";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wordEditingRouter } from "../wordEditing.routes";
import { wordEditTrial } from "../wordEditing.service";

const TOKEN = "t".repeat(43);
const FILE = `/word-edit/${TOKEN}/Zkouska-Mac.docx`;
const WORD = "Microsoft Office Word/16.104 (Mac OS X)";
const LOCK_BODY =
    '<?xml version="1.0"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope>' +
    "<D:locktype><D:write/></D:locktype><D:owner><D:href>David &lt;Z&gt;</D:href></D:owner></D:lockinfo>";

const app = express();
app.use("/word-edit", wordEditingRouter);

type Verb = "lock" | "unlock" | "propfind" | "proppatch";
const dav = (verb: Verb, path = FILE) => request(app)[verb](path).set("User-Agent", WORD);
const text = (response: request.Response) =>
    response.text ?? (Buffer.isBuffer(response.body) ? response.body.toString("utf8") : "");

async function reserve(): Promise<string> {
    const response = await dav("lock").set("Timeout", "Second-180").send(LOCK_BODY);
    expect(response.status).toBe(200);
    return response.headers["lock-token"];
}

const save = (content: string, lock?: string) => {
    const put = request(app).put(FILE).set("User-Agent", WORD).set("Content-Type", "application/octet-stream");
    if (lock) put.set("If", `(${lock})`);
    return put.send(Buffer.from(content));
};
const versions = async () => (await wordEditTrial.state()).documents[1].versions.map((v) => v.number);

beforeEach(() => {
    vi.stubEnv("WORD_EDIT_TRIAL_TOKEN", TOKEN);
    wordEditTrial.reset();
});
afterEach(() => vi.unstubAllEnvs());

describe("word editing trial", () => {
    it("does not exist without a token, or with a short one", async () => {
        for (const value of ["", "short"]) {
            vi.stubEnv("WORD_EDIT_TRIAL_TOKEN", value);
            expect((await request(app).get(`/word-edit/${value || "x"}/`)).status).toBe(404);
            expect((await request(app).options("/word-edit/")).status).toBe(404);
        }
    });

    it("refuses another token", async () => {
        const wrong = FILE.replace(TOKEN, "x".repeat(43));
        expect((await request(app).get(wrong)).status).toBe(404);
        expect((await dav("lock", wrong).send(LOCK_BODY)).status).toBe(404);
        expect((await request(app).put(wrong).send("x")).status).toBe(404);
    });

    it("advertises locking on the file and the folders above it", async () => {
        for (const path of [FILE, `/word-edit/${TOKEN}/`, "/word-edit/"]) {
            const response = await request(app).options(path);
            expect(response.status).toBe(200);
            expect(response.headers.dav).toBe("1, 2");
            expect(response.headers["ms-author-via"]).toBe("DAV");
        }
        expect((await request(app).options(FILE)).headers.allow).toContain("LOCK");
    });

    it("serves a readable .docx that shared caches must not keep", async () => {
        const response = await request(app)
            .get(FILE)
            .buffer(true)
            .parse((res, done) => {
                const chunks: Buffer[] = [];
                res.on("data", (chunk: Buffer) => chunks.push(chunk));
                res.on("end", () => done(null, Buffer.concat(chunks)));
            });
        expect(response.status).toBe(200);
        expect(response.headers["cache-control"]).toContain("private");
        const zip = await JSZip.loadAsync(response.body as Buffer);
        expect(await zip.file("word/document.xml")?.async("string")).toContain("Zkouska-Mac.docx");

        const head = await request(app).head(FILE);
        expect(head.headers["content-length"]).toBe(String((response.body as Buffer).length));
        expect(head.headers.etag).toBe(response.headers.etag);
        const again = await request(app).get(FILE).set("If-None-Match", response.headers.etag);
        expect(again.status).toBe(304);
    });

    it("answers the properties asked for and names the ones it lacks", async () => {
        const all = await dav("propfind").set("Depth", "0");
        expect(all.status).toBe(207);
        expect(text(all)).toContain(`<D:href>/api${FILE}</D:href>`);
        expect(text(all)).toContain("<D:supportedlock><D:lockentry>");

        const some = await dav("propfind").send(
            '<a:propfind xmlns:a="DAV:" xmlns:b="urn:schemas-microsoft-com:"><a:prop><a:getetag/><b:Win32FileAttributes/></a:prop></a:propfind>',
        );
        expect(text(some)).toContain("<D:getetag>&quot;");
        expect(text(some)).not.toContain("getcontentlength");
        expect(text(some)).toContain(
            '<Win32FileAttributes xmlns="urn:schemas-microsoft-com:"/></D:prop><D:status>HTTP/1.1 404',
        );
    });

    it("lists the samples in the folder", async () => {
        const deep = await dav("propfind", `/word-edit/${TOKEN}/`).set("Depth", "1");
        expect(text(deep)).toContain("<D:collection/>");
        expect(text(deep)).toContain("Zkouska-Windows.docx");
        const shallow = await dav("propfind", `/word-edit/${TOKEN}/`).set("Depth", "0");
        expect(text(shallow)).not.toContain("Zkouska-Windows.docx");
    });

    it("reserves, saves into one new version and releases", async () => {
        const modified = (await request(app).head(FILE)).headers["last-modified"];
        const lock = await reserve();
        expect(lock).toMatch(/^<opaquelocktoken:[0-9a-f-]{36}>$/);
        // A changed date under a lock makes Word say somebody else edited it.
        expect((await request(app).head(FILE)).headers["last-modified"]).toBe(modified);

        expect((await save("first", lock)).status).toBe(204);
        expect(await versions()).toEqual([1, 2]);
        expect((await save("second", lock)).status).toBe(204);
        expect((await save("second", lock)).status).toBe(204);
        expect(await versions()).toEqual([1, 2]);

        expect((await dav("unlock").set("Lock-Token", lock)).status).toBe(204);
        expect((await wordEditTrial.state()).documents[1].lock).toBeNull();
        expect((await save("third", await reserve())).status).toBe(204);
        expect(await versions()).toEqual([1, 2, 3]);
    });

    it("makes no version when Word closes without a change", async () => {
        const lock = await reserve();
        await dav("unlock").set("Lock-Token", lock);
        expect(await versions()).toEqual([1]);
    });

    it("keeps everybody else out while it is reserved", async () => {
        const lock = await reserve();
        const second = await dav("lock").send(LOCK_BODY);
        expect(second.status).toBe(423);
        expect(text(second)).not.toContain(lock.slice(1, -1));
        expect((await save("intruder")).status).toBe(423);
        expect((await save("intruder", "<opaquelocktoken:other>")).status).toBe(423);
        expect((await dav("unlock").set("Lock-Token", "<opaquelocktoken:other>")).status).toBe(409);
        expect(await versions()).toEqual([1]);

        expect((await request(app).post(`${FILE}/release`)).status).toBe(204);
        await reserve();
    });

    it("grants an hour whatever is asked, extends it, and lets it run out", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
            vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
            const lock = await reserve();
            vi.setSystemTime(new Date("2026-12-22T10:43:00Z"));
            const refreshed = await dav("lock").set("If", `(${lock})`);
            expect(refreshed.status).toBe(200);
            expect(text(refreshed)).toContain("<D:timeout>Second-3600</D:timeout>");
            vi.setSystemTime(new Date("2026-12-22T11:42:00Z"));
            expect((await dav("lock").send(LOCK_BODY)).status).toBe(423);
            vi.setSystemTime(new Date("2026-12-22T11:43:01Z"));
            expect((await dav("lock").set("If", `(${lock})`)).status).toBe(412);
            await reserve();
        } finally {
            vi.useRealTimers();
        }
    });

    it("escapes the owner a client names", async () => {
        await reserve();
        const found = await dav("propfind");
        expect(text(found)).toContain("<D:owner>David &lt;Z&gt;</D:owner>");
    });

    it("refuses an empty file, a stale one and a new name", async () => {
        const lock = await reserve();
        expect((await save("", lock)).status).toBe(400);
        const stale = await request(app).put(FILE).set("If", `(${lock})`).set("If-Match", '"old"').send(Buffer.from("x"));
        expect(stale.status).toBe(412);
        const other = await request(app).put(`/word-edit/${TOKEN}/Jiny.docx`).send(Buffer.from("x"));
        expect(other.status).toBe(403);
        expect((await request(app).delete(FILE)).status).toBe(405);
        expect(await versions()).toEqual([1]);
    });

    it("accepts the file times Word sets after a save", async () => {
        const response = await dav("proppatch").send(
            '<D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:schemas-microsoft-com:"><D:set><D:prop><Z:Win32LastModifiedTime>x</Z:Win32LastModifiedTime></D:prop></D:set></D:propertyupdate>',
        );
        expect(response.status).toBe(207);
        expect(text(response)).toContain("Win32LastModifiedTime");
        expect(text(response)).toContain("200 OK");
    });

    it("shows what happened without the tokens", async () => {
        const lock = await reserve();
        await save("first", lock);
        const state = await request(app).get(`/word-edit/${TOKEN}/state`);
        expect(state.body.events.map((event: { method: string }) => event.method)).toEqual(["LOCK", "PUT"]);
        expect(state.body.events[0].client).toBe("Word (Mac)");
        expect(state.text).not.toContain("opaquelocktoken");
        expect(state.text).not.toContain(TOKEN);
        const page = await request(app).get(`/word-edit/${TOKEN}/`);
        expect(page.headers["content-security-policy"]).toContain("script-src 'nonce-");
        expect(page.text).not.toContain(TOKEN);
    });
});
