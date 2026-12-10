import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tableDb } from "../../../__tests__/helpers/tableDb";

// Signing a PDF that is not stored, through the routes and against an
// in-memory database. The point of the feature is what does NOT happen: the
// documents and uploads modules are never called, the database gets no row
// beyond the audit event, and that event names no file.

const mocks = vi.hoisted(() => ({
    db: null as unknown,
    tables: null as unknown as Record<string, Record<string, unknown>[]>,
    mfaChecks: [] as string[],
    loadPdfForSigning: vi.fn(),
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

import { MAX_UNSAVED_PDF_BYTES } from "../signing.files";
import { signingRouter } from "../signing.routes";
import { resetTimestampPacing } from "../signing.tsa";
import {
    embeddedSignatures,
    fakeAuthority,
    makeIdentity,
    makePdf,
    makePkcs12,
} from "./signingTestKit";

const identity = makeIdentity("rsa", { qualified: true });
const pkcs12 = makePkcs12(identity, "heslo123").toString("base64");

function testApp() {
    const app = express();
    app.use(express.json({ limit: "50mb" }));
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

/** supertest hands a PDF answer over as a Buffer only when asked to. */
function asBuffer(test: request.Test) {
    return test.buffer(true).parse((response, done) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => done(null, Buffer.concat(chunks)));
    });
}

let pdfBase64 = "";

beforeEach(async () => {
    resetTimestampPacing();
    vi.stubEnv("USER_API_KEYS_ENCRYPTION_SECRET", "test-secret");
    for (const mock of [
        mocks.loadPdfForSigning,
        mocks.saveSignedPdfVersion,
        mocks.uploadServerFilesToProject,
        mocks.recordAudit,
        mocks.guardedFetch,
    ])
        mock.mockReset();
    mocks.mfaChecks = [];
    mocks.tables = { user_signing_certificates: [], user_signing_settings: [] };
    mocks.db = tableDb(mocks.tables).db;
    pdfBase64 = Buffer.from(await makePdf()).toString("base64");
});

describe("signing a PDF that is not stored", () => {
    it("answers with the signed PDF and stores nothing", async () => {
        const app = testApp();
        const certificate = await uploadCertificate(app);

        const response = await asBuffer(
            request(app)
                .post("/signing/files/sign")
                .send({
                    file_base64: pdfBase64,
                    certificate_id: certificate.id,
                    timestamp: false,
                    placement: { page: 1, x: 0.5, y: 0.8, width: 0.4, height: 0.1 },
                    reason: "  Souhlasím  ",
                    time_zone: "Europe/Prague",
                }),
        );

        expect(response.status).toBe(200);
        expect(response.headers["content-type"]).toMatch(/^application\/pdf/);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        expect(response.headers["content-disposition"]).toBe(
            'attachment; filename="signed.pdf"',
        );
        const signed = response.body as Buffer;
        const [signature] = embeddedSignatures(signed);
        expect(signature).toMatchObject({
            kind: "signature",
            digestMatches: true,
            signatureValid: true,
            hasSigningCertificateV2: true,
            hasSignatureTimestamp: false,
        });
        // An incremental update: the uploaded bytes are still its beginning.
        const original = Buffer.from(pdfBase64, "base64");
        expect(signed.subarray(0, original.length).equals(original)).toBe(true);

        // No document, no version, no upload.
        expect(mocks.loadPdfForSigning).not.toHaveBeenCalled();
        expect(mocks.saveSignedPdfVersion).not.toHaveBeenCalled();
        expect(mocks.uploadServerFilesToProject).not.toHaveBeenCalled();
    });

    it("records that a signature was made, and nothing about the file", async () => {
        const app = testApp();
        const certificate = await uploadCertificate(app);

        await request(app)
            .post("/signing/files/sign")
            .send({ file_base64: pdfBase64, certificate_id: certificate.id, timestamp: false });

        expect(mocks.recordAudit).toHaveBeenCalledOnce();
        const event = mocks.recordAudit.mock.calls[0][1] as Record<string, unknown>;
        expect(event).toMatchObject({
            action: "file.signed",
            surface: "signing",
            detail: {
                certificate_serial: expect.any(String),
                qualified_certificate: true,
                timestamped: false,
                stored: false,
            },
        });
        expect(event.title).toBeUndefined();
        expect(event.documentId).toBeUndefined();
        expect(event.projectId).toBeUndefined();
    });

    it("follows the signing settings when the request does not say", async () => {
        const authority = fakeAuthority();
        mocks.guardedFetch.mockImplementation((url: string, init: never) =>
            authority.fetch(url, init),
        );
        const app = testApp();
        const certificate = await uploadCertificate(app);
        const sign = () =>
            asBuffer(
                request(app)
                    .post("/signing/files/sign")
                    .send({ file_base64: pdfBase64, certificate_id: certificate.id }),
            );

        // On unless the person turned it off.
        const stamped = await sign();
        expect(embeddedSignatures(stamped.body as Buffer)).toMatchObject([
            { signatureValid: true, hasSignatureTimestamp: true },
        ]);
        expect(mocks.recordAudit.mock.calls[0][1]).toMatchObject({
            detail: { timestamped: true },
        });

        await request(app).put("/signing/settings").send({ add_timestamp: false });
        const bare = await sign();
        expect(embeddedSignatures(bare.body as Buffer)).toMatchObject([
            { signatureValid: true, hasSignatureTimestamp: false },
        ]);
        expect(authority.requests).toHaveLength(1);
    });

    it("adds a timestamp from the person's authority when asked to", async () => {
        const authority = fakeAuthority();
        mocks.guardedFetch.mockImplementation((url: string, init: never) =>
            authority.fetch(url, init),
        );
        const app = testApp();
        const certificate = await uploadCertificate(app, false);
        await request(app)
            .put("/signing/settings")
            .send({ timestamp: { url: "https://tsa.example/tsr", username: null } });

        const response = await asBuffer(
            request(app).post("/signing/files/sign").send({
                file_base64: pdfBase64,
                certificate_id: certificate.id,
                password: "heslo123",
                timestamp: true,
            }),
        );

        expect(response.status).toBe(200);
        expect(embeddedSignatures(response.body as Buffer)[0]).toMatchObject({
            signatureValid: true,
            hasSignatureTimestamp: true,
        });
    });

    it("adds a document timestamp without a signature", async () => {
        const authority = fakeAuthority();
        mocks.guardedFetch.mockImplementation((url: string, init: never) =>
            authority.fetch(url, init),
        );
        const app = testApp();
        await request(app)
            .put("/signing/settings")
            .send({ timestamp: { url: "https://tsa.example/tsr", username: null } });

        const response = await asBuffer(
            request(app)
                .post("/signing/files/timestamp")
                .send({ file_base64: pdfBase64 }),
        );

        expect(response.status).toBe(200);
        expect(embeddedSignatures(response.body as Buffer)).toEqual([
            expect.objectContaining({ kind: "timestamp" }),
        ]);
        expect(mocks.recordAudit.mock.calls[0][1]).toMatchObject({
            action: "file.timestamped",
            detail: { stored: false },
        });
        expect(mocks.uploadServerFilesToProject).not.toHaveBeenCalled();
    });

    it("asks for the second factor before using the key", async () => {
        const app = testApp();
        const certificate = await uploadCertificate(app);
        mocks.mfaChecks = [];

        await request(app)
            .post("/signing/files/sign")
            .send({ file_base64: pdfBase64, certificate_id: certificate.id });
        await request(app)
            .post("/signing/files/timestamp")
            .send({ file_base64: pdfBase64 });

        expect(mocks.mfaChecks).toEqual([
            "POST /files/sign",
            "POST /files/timestamp",
        ]);
    });

    it("refuses a body that is not a file and options", async () => {
        const app = testApp();
        const certificate = await uploadCertificate(app);
        for (const body of [
            { certificate_id: certificate.id },
            { file_base64: "not base64!", certificate_id: certificate.id },
            { file_base64: pdfBase64 },
            { file_base64: pdfBase64, certificate_id: certificate.id, output: "version" },
            {
                file_base64: pdfBase64,
                certificate_id: certificate.id,
                placement: { page: 0, x: 0, y: 0, width: 0.4, height: 0.1 },
            },
        ]) {
            const response = await request(app).post("/signing/files/sign").send(body);
            expect(response.status).toBe(400);
            expect(response.body.detail).toBe("Invalid request.");
        }
        expect(mocks.recordAudit).not.toHaveBeenCalled();
    });

    it("says so when the file is not a PDF or is too large", async () => {
        const app = testApp();
        const certificate = await uploadCertificate(app);

        const notPdf = await request(app).post("/signing/files/sign").send({
            file_base64: Buffer.from("PK\u0003\u0004 a Word file").toString("base64"),
            certificate_id: certificate.id,
        });
        expect(notPdf.status).toBe(400);
        expect(notPdf.body.detail).toBe(
            "This file is not a PDF, so it cannot be signed.",
        );

        const large = Buffer.alloc(MAX_UNSAVED_PDF_BYTES + 1, 0x20);
        large.write("%PDF-1.7");
        const tooLarge = await request(app).post("/signing/files/sign").send({
            file_base64: large.toString("base64"),
            certificate_id: certificate.id,
        });
        expect(tooLarge.status).toBe(400);
        expect(tooLarge.body.detail).toMatch(/^This PDF is too large to sign here\./);
        expect(mocks.recordAudit).not.toHaveBeenCalled();
    });

    it("refuses without the certificate's password, and with a certificate of somebody else", async () => {
        const app = testApp();
        const certificate = await uploadCertificate(app, false);

        const noPassword = await request(app)
            .post("/signing/files/sign")
            .send({ file_base64: pdfBase64, certificate_id: certificate.id });
        expect(noPassword.status).toBe(400);
        expect(noPassword.body.detail).toBe("Enter the certificate password.");

        const unknown = await request(app).post("/signing/files/sign").send({
            file_base64: pdfBase64,
            certificate_id: "99999999-9999-4999-8999-999999999999",
            password: "heslo123",
        });
        expect(unknown.status).toBe(404);
        expect(mocks.recordAudit).not.toHaveBeenCalled();
    });

    it("leaves the database as it was, apart from the certificate", async () => {
        const app = testApp();
        const certificate = await uploadCertificate(app);
        const before = JSON.stringify(mocks.tables);

        await request(app)
            .post("/signing/files/sign")
            .send({ file_base64: pdfBase64, certificate_id: certificate.id });

        expect(JSON.stringify(mocks.tables)).toBe(before);
    });
});
