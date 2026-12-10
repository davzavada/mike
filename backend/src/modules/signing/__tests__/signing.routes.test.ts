import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tableDb } from "../../../__tests__/helpers/tableDb";

// The whole HTTP surface of signing, end to end against an in-memory
// database: a certificate is uploaded, the settings are saved, and a document
// is signed through the routes. What the routes own is asserted here: body
// validation, the status codes, which routes ask for the second factor, and
// that the signed bytes handed to storage really verify.

const mocks = vi.hoisted(() => ({
    db: null as unknown,
    mfaChecks: [] as string[],
    loadPdfForSigning: vi.fn(),
    loadStoredPdf: vi.fn(),
    saveSignedPdfVersion: vi.fn(),
    uploadServerFilesToProject: vi.fn(),
    recordAudit: vi.fn(),
    guardedFetch: vi.fn(),
}));

vi.mock("../../../middleware/auth", () => ({
    requireAuth: (
        _req: unknown,
        res: { locals: Record<string, unknown> },
        next: () => void,
    ) => {
        res.locals.userId = "11111111-1111-4111-8111-111111111111";
        res.locals.userEmail = "jiri@example.com";
        next();
    },
    requireMfaIfEnrolled: (
        req: { method: string; path: string },
        _res: unknown,
        next: () => void,
    ) => {
        mocks.mfaChecks.push(`${req.method} ${req.path}`);
        next();
    },
}));
vi.mock("../../../lib/supabase", () => ({
    createServerSupabase: () => mocks.db,
}));
vi.mock("../../documents/documents.service", () => ({
    loadPdfForSigning: mocks.loadPdfForSigning,
    loadStoredPdf: mocks.loadStoredPdf,
    saveSignedPdfVersion: mocks.saveSignedPdfVersion,
}));
vi.mock("../../uploads/uploads.service", () => ({
    uploadServerFilesToProject: mocks.uploadServerFilesToProject,
}));
vi.mock("../../../lib/audit", () => ({ recordAudit: mocks.recordAudit }));
vi.mock("../../../lib/mcp/client", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../../lib/mcp/client")>()),
    guardedFetch: mocks.guardedFetch,
}));

import { signPdf } from "../signing.pdf";
import { resetRevocationCache } from "../signing.revocation";
import { LIST_OF_TRUSTED_LISTS_URL, resetTrustedLists } from "../signing.trust";
import { resetTimestampPacing } from "../signing.tsa";
import { signingRouter } from "../signing.routes";
import {
    fakeCrl,
    fakeLists,
    fakeResponder,
    identityOf,
    issue,
    makeAuthority,
} from "./validationTestKit";
import {
    embeddedSignatures,
    fakeAuthority,
    makeIdentity,
    makePdf,
    makePkcs12,
} from "./signingTestKit";

const DOCUMENT = "33333333-3333-4333-8333-333333333333";
const identity = makeIdentity("rsa", { qualified: true });
const pkcs12 = makePkcs12(identity, "heslo123").toString("base64");

function testApp() {
    const app = express();
    app.use(express.json({ limit: "2mb" }));
    app.use("/signing", signingRouter);
    return app;
}

async function uploadCertificate(app: express.Express, remember = true) {
    const response = await request(app).post("/signing/certificates").send({
        file_base64: pkcs12,
        password: "heslo123",
        remember_password: remember,
    });
    expect(response.status).toBe(201);
    return response.body as { id: string };
}

beforeEach(async () => {
    resetTimestampPacing();
    resetTrustedLists();
    resetRevocationCache();
    vi.stubEnv("USER_API_KEYS_ENCRYPTION_SECRET", "test-secret");
    for (const mock of [
        mocks.loadPdfForSigning,
        mocks.loadStoredPdf,
        mocks.saveSignedPdfVersion,
        mocks.uploadServerFilesToProject,
        mocks.recordAudit,
        mocks.guardedFetch,
    ])
        mock.mockReset();
    mocks.mfaChecks = [];
    mocks.db = tableDb({
        user_signing_certificates: [],
        user_signing_settings: [],
    }).db;
    const pdf = Buffer.from(await makePdf());
    mocks.loadPdfForSigning.mockResolvedValue({
        ok: true,
        data: {
            document_id: DOCUMENT,
            version_id: "version-1",
            filename: "Smlouva.pdf",
            pdf,
            is_pdf: true,
            can_edit: true,
            project_id: "project-1",
            folder_id: null,
            org_id: null,
        },
    });
    mocks.saveSignedPdfVersion.mockResolvedValue({
        ok: true,
        data: { id: "version-2", version_number: 2, filename: "Smlouva.pdf" },
    });
});

describe("signing routes", () => {
    it("starts with nothing stored", async () => {
        const response = await request(testApp()).get("/signing");

        expect(response.status).toBe(200);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        expect(response.body).toMatchObject({
            certificates: [],
            timestamp: {
                url: null,
                default_url: "https://timestamp.sectigo.com/qualified",
                username: null,
                password_stored: false,
            },
            add_timestamp: true,
            image: null,
        });
        expect(response.body.style.layout).toBe("text");
    });

    it("stores a certificate and describes it without ever returning the key", async () => {
        const app = testApp();
        const created = await request(app).post("/signing/certificates").send({
            file_base64: pkcs12,
            password: "heslo123",
            label: "Pracovní",
            remember_password: false,
        });

        expect(created.status).toBe(201);
        expect(created.body).toMatchObject({
            label: "Pracovní",
            qualified: true,
            password_stored: false,
        });
        const listed = await request(app).get("/signing");
        expect(listed.body.certificates).toHaveLength(1);
        const text = JSON.stringify(listed.body);
        expect(text).not.toContain("encrypted");
        expect(text).not.toContain("pkcs12");
        expect(text).not.toContain("heslo123");
    });

    it("refuses a wrong password and a file that is no certificate with a 400", async () => {
        const app = testApp();
        const wrong = await request(app).post("/signing/certificates").send({
            file_base64: pkcs12,
            password: "jine",
        });
        const garbage = await request(app).post("/signing/certificates").send({
            file_base64: Buffer.from("not a certificate").toString("base64"),
            password: "",
        });

        expect(wrong.status).toBe(400);
        expect(wrong.body.detail).toBe("The certificate password is not correct.");
        expect(garbage.status).toBe(400);
        expect(garbage.body.detail).toBe(
            "The file is not a PKCS#12 certificate (.p12 or .pfx).",
        );
    });

    it("rejects malformed bodies before the service sees them", async () => {
        const app = testApp();
        const cases: [string, string, unknown][] = [
            ["post", "/signing/certificates", { file_base64: "not base64!", password: "x" }],
            ["post", "/signing/certificates", { file_base64: pkcs12, password: "x", extra: 1 }],
            ["put", "/signing/settings", { timestamp: { url: 5, username: null } }],
            ["patch", `/signing/certificates/${DOCUMENT}`, { password: "" }],
            ["patch", "/signing/certificates/not-a-uuid", { label: "x" }],
            ["post", "/signing/preview", { width: 0, height: 80 }],
            ["post", `/signing/documents/${DOCUMENT}/sign`, { certificate_id: DOCUMENT }],
            [
                "post",
                `/signing/documents/${DOCUMENT}/sign`,
                {
                    certificate_id: DOCUMENT,
                    output: "version",
                    placement: { page: 0, x: 0, y: 0, width: 0.3, height: 0.1 },
                },
            ],
            [
                "post",
                `/signing/documents/${DOCUMENT}/sign`,
                {
                    certificate_id: DOCUMENT,
                    output: "version",
                    placement: { page: 1, x: 1.2, y: 0, width: 0.3, height: 0.1 },
                },
            ],
            ["post", `/signing/documents/${DOCUMENT}/timestamp`, { output: "elsewhere" }],
        ];
        for (const [method, path, body] of cases) {
            const response = await (
                request(app) as unknown as Record<
                    string,
                    (path: string) => { send: (body: unknown) => Promise<request.Response> }
                >
            )[method](path).send(body);
            expect(response.status, `${method} ${path}`).toBe(400);
            expect(response.body).toEqual({ detail: "Invalid request." });
        }
        expect(mocks.loadPdfForSigning).not.toHaveBeenCalled();
        expect((await request(app).get("/signing/documents/nope")).status).toBe(400);
        expect((await request(app).get("/signing/documents/nope/pdf")).status).toBe(400);
        expect((await request(app).delete("/signing/certificates/nope")).status).toBe(400);
    });

    it("asks for the second factor on every route that stores or uses a key or a secret", async () => {
        const app = testApp();
        const certificate = await uploadCertificate(app);
        await request(app)
            .patch(`/signing/certificates/${certificate.id}`)
            .send({ password: null });
        // An authority of the person's own: the default one paces its requests.
        await request(app).put("/signing/settings").send({
            style: { border: false },
            timestamp: { url: "https://tsa.example/tsr", username: null },
        });
        await request(app).post("/signing/timestamp/test").send();
        await request(app)
            .post(`/signing/documents/${DOCUMENT}/sign`)
            .send({ certificate_id: certificate.id, output: "version", password: "heslo123" });
        await request(app)
            .post(`/signing/documents/${DOCUMENT}/timestamp`)
            .send({ output: "version" });
        await request(app).delete(`/signing/certificates/${certificate.id}`);
        // Reading and previewing need no second factor.
        await request(app).get("/signing");
        await request(app).get(`/signing/documents/${DOCUMENT}`);
        await request(app).post("/signing/preview").send({ width: 220, height: 80 });

        expect(mocks.mfaChecks).toEqual([
            "POST /certificates",
            `PATCH /certificates/${certificate.id}`,
            "PUT /settings",
            "POST /timestamp/test",
            `POST /documents/${DOCUMENT}/sign`,
            `POST /documents/${DOCUMENT}/timestamp`,
            `DELETE /certificates/${certificate.id}`,
        ]);
    });

    it("saves the timestamp authority and the style, and forgets a password on request", async () => {
        const app = testApp();
        const saved = await request(app)
            .put("/signing/settings")
            .send({
                timestamp: {
                    url: "https://tsa.example/tsr",
                    username: "jiri",
                    password: "tajne",
                },
                style: {
                    layout: "image_and_text",
                    font_size: 11,
                    color: "#1D4ED8",
                    show_reason: true,
                    default_reason: ` ${"d".repeat(250)}`,
                    default_location: "Praha",
                    nonsense: 1,
                },
            });

        expect(saved.status).toBe(200);
        expect(saved.body.timestamp).toEqual({
            default_url: "https://timestamp.sectigo.com/qualified",
            url: "https://tsa.example/tsr",
            username: "jiri",
            password_stored: true,
        });
        expect(saved.body.style).toMatchObject({
            layout: "image_and_text",
            font_size: 11,
            color: "#1d4ed8",
            // As long as a reason typed when signing may be, and no longer.
            default_reason: "d".repeat(200),
            default_location: "Praha",
        });
        expect(saved.body.style.nonsense).toBeUndefined();
        expect(JSON.stringify(saved.body)).not.toContain("tajne");

        const cleared = await request(app)
            .put("/signing/settings")
            .send({ timestamp: { url: "https://tsa.example/tsr", username: "jiri", password: null } });
        expect(cleared.body.timestamp.password_stored).toBe(false);

        const refused = await request(app)
            .put("/signing/settings")
            .send({ timestamp: { url: "ftp://tsa.example", username: null } });
        expect(refused.status).toBe(400);
    });

    it("draws the preview as a PDF", async () => {
        const response = await request(testApp())
            .post("/signing/preview")
            .send({ width: 220, height: 80, style: { show_reason: true }, time_zone: "Europe/Prague" });

        expect(response.status).toBe(200);
        expect(
            Buffer.from(response.body.pdf_base64, "base64").subarray(0, 5).toString(),
        ).toBe("%PDF-");
    });

    it("says what a document carries and serves the PDF that would be signed", async () => {
        const app = testApp();
        const state = await request(app).get(`/signing/documents/${DOCUMENT}`);
        const pdf = await request(app)
            .get(`/signing/documents/${DOCUMENT}/pdf`)
            .buffer(true)
            .parse((res, done) => {
                const chunks: Buffer[] = [];
                res.on("data", (chunk: Buffer) => chunks.push(chunk));
                res.on("end", () => done(null, Buffer.concat(chunks)));
            });

        expect(state.body).toEqual({
            is_pdf: true,
            can_add_version: true,
            can_save_copy: true,
            signatures: [],
        });
        expect(pdf.status).toBe(200);
        expect(pdf.headers["content-type"]).toContain("application/pdf");
        expect(pdf.headers["cache-control"]).toBe("private, no-store");
        expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    });

    it("answers for a document the caller cannot open as the documents module says", async () => {
        mocks.loadPdfForSigning.mockResolvedValue({
            ok: false,
            kind: "not_found",
            detail: "Document not found",
        });
        const app = testApp();

        expect((await request(app).get(`/signing/documents/${DOCUMENT}`)).status).toBe(404);
        expect((await request(app).get(`/signing/documents/${DOCUMENT}/pdf`)).status).toBe(404);
    });

    it("signs a document with a timestamp, and the stored bytes verify", async () => {
        const authority = fakeAuthority();
        mocks.guardedFetch.mockImplementation((url: string, init: never) =>
            authority.fetch(url, init),
        );
        const app = testApp();
        const certificate = await uploadCertificate(app, false);
        await request(app)
            .put("/signing/settings")
            .send({ timestamp: { url: "https://tsa.example/tsr", username: null } });

        const response = await request(app)
            .post(`/signing/documents/${DOCUMENT}/sign`)
            .send({
                certificate_id: certificate.id,
                password: "heslo123",
                timestamp: true,
                placement: { page: 1, x: 0.5, y: 0.8, width: 0.4, height: 0.1 },
                reason: "  Souhlasím  ",
                location: "",
                output: "version",
                time_zone: "Europe/Prague",
            });

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            output: "version",
            document_id: DOCUMENT,
            version: { id: "version-2", version_number: 2, filename: "Smlouva.pdf" },
        });
        const stored = mocks.saveSignedPdfVersion.mock.calls[0][1] as {
            expectedVersionId: string;
            pdf: Buffer;
        };
        expect(stored.expectedVersionId).toBe("version-1");
        const [signature] = embeddedSignatures(stored.pdf);
        expect(signature).toMatchObject({
            kind: "signature",
            digestMatches: true,
            signatureValid: true,
            hasSigningCertificateV2: true,
            hasSignatureTimestamp: true,
        });
        expect(stored.pdf.toString("latin1")).toContain("/ETSI.CAdES.detached");

        // The signed file now reports its signature.
        mocks.loadPdfForSigning.mockResolvedValue({
            ok: true,
            data: {
                document_id: DOCUMENT,
                version_id: "version-2",
                filename: "Smlouva.pdf",
                pdf: stored.pdf,
                is_pdf: true,
                can_edit: true,
                project_id: "project-1",
                folder_id: null,
                org_id: null,
            },
        });
        const state = await request(app).get(`/signing/documents/${DOCUMENT}`);
        expect(state.body.signatures).toHaveLength(1);
        // The reason arrives trimmed, and an empty place is no place.
        expect(state.body.signatures[0]).toMatchObject({
            kind: "signature",
            reason: "Souhlasím",
            location: null,
        });
        expect(state.body.signatures[0].timestamped_at).toEqual(expect.any(String));
    });

    it("refuses to sign without the password of a certificate that does not store it", async () => {
        const app = testApp();
        const certificate = await uploadCertificate(app, false);

        const response = await request(app)
            .post(`/signing/documents/${DOCUMENT}/sign`)
            .send({ certificate_id: certificate.id, output: "version" });

        expect(response.status).toBe(400);
        expect(response.body.detail).toBe("Enter the certificate password.");
        expect(mocks.saveSignedPdfVersion).not.toHaveBeenCalled();
    });

    it("tells an unreachable timestamp authority apart with a sentence the client shows", async () => {
        mocks.guardedFetch.mockRejectedValue(new TypeError("fetch failed"));
        const app = testApp();
        await request(app)
            .put("/signing/settings")
            .send({ timestamp: { url: "https://tsa.example/tsr", username: null } });

        const response = await request(app).post("/signing/timestamp/test").send();

        // A 4xx on purpose: a 5xx would be replaced by a generic sentence.
        expect(response.status).toBe(400);
        expect(response.body.detail).toMatch(/^The timestamp authority could not be reached\./);
    });

    it("removes a certificate, and answers 404 for one that is not there", async () => {
        const app = testApp();
        const certificate = await uploadCertificate(app);

        expect(
            (await request(app).delete(`/signing/certificates/${certificate.id}`)).status,
        ).toBe(204);
        expect(
            (await request(app).delete(`/signing/certificates/${certificate.id}`)).status,
        ).toBe(404);
        expect((await request(app).get("/signing")).body.certificates).toEqual([]);
    });
    describe("GET /documents/:id/validation", () => {
        const VERSION = "44444444-4444-4444-8444-444444444444";
        const OCSP = "http://ocsp.ca.example/";
        const CRL = "http://crl.ca.example/route.crl";
        const authority = makeAuthority("Route Qualified CA");
        const holder = issue(authority, "Mgr. Petr Svoboda", {
            qualified: true,
            ocspUrl: OCSP,
        });

        /** The lists and the responder, reached the way production reaches them. */
        function serveNetwork() {
            const lists = fakeLists({
                CZ: [{ type: "CA/QC", provider: "Route CA a.s.", certificates: [authority] }],
            });
            const responder = fakeResponder(authority);
            const revocationList = fakeCrl(authority);
            const calls: { url: string; method: string; options: unknown }[] = [];
            mocks.guardedFetch.mockImplementation(
                async (url: string, init: RequestInit = {}, options: unknown) => {
                    calls.push({ url, method: init.method ?? "GET", options });
                    if (init.method === "POST")
                        return new Response(
                            new Uint8Array(await responder.fetch(url, init.body as Buffer)),
                        );
                    if (url === CRL)
                        return new Response(
                            new Uint8Array(await revocationList.fetch(url)),
                        );
                    return new Response(await lists.fetch(url));
                },
            );
            return calls;
        }

        it("reports a signed version: who signed, of what kind, and that it holds", async () => {
            const calls = serveNetwork();
            const pdf = await signPdf(await makePdf(), {
                identity: identityOf(holder, [authority]),
                signingTime: new Date("2026-12-09T13:05:12Z"),
            });
            mocks.loadStoredPdf.mockResolvedValue({
                ok: true,
                data: { version_id: VERSION, pdf },
            });

            const response = await request(testApp()).get(
                `/signing/documents/${DOCUMENT}/validation?version_id=${VERSION}`,
            );

            expect(response.status).toBe(200);
            expect(response.headers["cache-control"]).toBe("private, no-store");
            expect(response.body).toEqual({
                version_id: VERSION,
                modified_after_signing: false,
                signatures: [
                    expect.objectContaining({
                        kind: "signature",
                        status: "valid",
                        reasons: [],
                        signer_name: "Mgr. Petr Svoboda",
                        level: "qualified",
                        issuer_name: "Route Qualified CA",
                        signed_at: "2026-12-09T13:05:12.000Z",
                        time_source: "signer",
                        timestamp: null,
                    }),
                ],
            });
            expect(mocks.loadStoredPdf).toHaveBeenCalledWith(mocks.db, {
                userId: "11111111-1111-4111-8111-111111111111",
                userEmail: "jiri@example.com",
                documentId: DOCUMENT,
                versionId: VERSION,
            });
            // The lists only over TLS; the responder, whose address comes
            // from the uploaded file, through the same guard over HTTP.
            expect(calls).toEqual([
                {
                    url: LIST_OF_TRUSTED_LISTS_URL,
                    method: "GET",
                    options: { label: "Trusted list URL" },
                },
                {
                    url: "https://lists.example/CZ.xml",
                    method: "GET",
                    options: { label: "Trusted list URL" },
                },
                {
                    url: OCSP,
                    method: "POST",
                    options: { label: "Revocation responder URL", allowHttp: true },
                },
            ]);
            expect(mocks.mfaChecks).toEqual([]);
        });

        it("reads the issuer's revocation list when the certificate names no responder", async () => {
            const calls = serveNetwork();
            const listed = issue(authority, "Mgr. Jana Dvořáková", {
                qualified: true,
                crlUrl: CRL,
            });
            mocks.loadStoredPdf.mockResolvedValue({
                ok: true,
                data: {
                    version_id: VERSION,
                    pdf: await signPdf(await makePdf(), {
                        identity: identityOf(listed, [authority]),
                        signingTime: new Date("2026-12-09T13:05:12Z"),
                    }),
                },
            });

            const response = await request(testApp()).get(
                `/signing/documents/${DOCUMENT}/validation?version_id=${VERSION}`,
            );

            expect(response.body.signatures).toEqual([
                expect.objectContaining({ status: "valid", reasons: [] }),
            ]);
            expect(calls.at(-1)).toEqual({
                url: CRL,
                method: "GET",
                options: { label: "Revocation list URL", allowHttp: true },
            });
        });

        it("says a signature cannot be confirmed when the lists are out of reach", async () => {
            mocks.guardedFetch.mockRejectedValue(new Error("fetch failed"));
            const pdf = await signPdf(await makePdf(), {
                identity: identityOf(holder, [authority]),
                signingTime: new Date(),
            });
            mocks.loadStoredPdf.mockResolvedValue({
                ok: true,
                data: { version_id: VERSION, pdf },
            });

            const response = await request(testApp()).get(
                `/signing/documents/${DOCUMENT}/validation`,
            );

            expect(response.status).toBe(200);
            expect(response.body.signatures).toEqual([
                expect.objectContaining({
                    status: "indeterminate",
                    reasons: ["lists_unavailable"],
                    level: null,
                }),
            ]);
            expect(mocks.loadStoredPdf).toHaveBeenCalledWith(
                mocks.db,
                expect.objectContaining({ versionId: null }),
            );
        });

        it("answers with no signatures for an unsigned PDF or another format, and calls nobody", async () => {
            const app = testApp();
            for (const pdf of [Buffer.from(await makePdf()), null]) {
                mocks.loadStoredPdf.mockResolvedValue({
                    ok: true,
                    data: { version_id: VERSION, pdf },
                });
                const response = await request(app).get(
                    `/signing/documents/${DOCUMENT}/validation`,
                );
                expect(response.status).toBe(200);
                expect(response.body).toEqual({
                    version_id: VERSION,
                    signatures: [],
                    modified_after_signing: false,
                });
            }
            expect(mocks.guardedFetch).not.toHaveBeenCalled();
        });

        it("refuses a malformed request and passes on a document that is not there", async () => {
            const app = testApp();
            expect(
                (await request(app).get("/signing/documents/nope/validation")).status,
            ).toBe(400);
            expect(
                (
                    await request(app).get(
                        `/signing/documents/${DOCUMENT}/validation?version_id=1`,
                    )
                ).status,
            ).toBe(400);
            expect(mocks.loadStoredPdf).not.toHaveBeenCalled();

            mocks.loadStoredPdf.mockResolvedValue({
                ok: false,
                kind: "not_found",
                detail: "Document not found",
            });
            const missing = await request(app).get(
                `/signing/documents/${DOCUMENT}/validation`,
            );
            expect(missing.status).toBe(404);
            expect(missing.body).toEqual({ detail: "Document not found" });
        });
    });
});
