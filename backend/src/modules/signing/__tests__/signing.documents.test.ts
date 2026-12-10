import { beforeEach, describe, expect, it, vi } from "vitest";
import { tableDb } from "../../../__tests__/helpers/tableDb";
import type { PdfForSigning } from "../../documents/documents.service";

const mocks = vi.hoisted(() => ({
    loadPdfForSigning: vi.fn(),
    saveSignedPdfVersion: vi.fn(),
    uploadServerFilesToProject: vi.fn(),
    recordAudit: vi.fn(),
    guardedFetch: vi.fn(),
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

import { BlockedDestinationError } from "../../../lib/blockedDestination";
import {
    copyFilename,
    getDocumentSigningState,
    previewAppearance,
    signDocument,
    testTimestampAuthority,
    timestampDocument,
    type SignDocumentInput,
} from "../signing.documents";
import { addCertificate, saveSigningSettings } from "../signing.settings";
import {
    DEFAULT_TIMESTAMP_AUTHORITY_URL,
    resetTimestampPacing,
    timestampAuthorityRoots,
} from "../signing.tsa";
import {
    embeddedSignatures,
    fakeAuthority,
    makeIdentity,
    makePdf,
    makePkcs12,
} from "./signingTestKit";

const USER = "11111111-1111-4111-8111-111111111111";
const DOCUMENT = "33333333-3333-4333-8333-333333333333";
const caller = { userId: USER, userEmail: "jiri@example.com" };
const identity = makeIdentity("rsa", { qualified: true });

function source(pdf: Uint8Array, patch: Partial<PdfForSigning> = {}): PdfForSigning {
    return {
        document_id: DOCUMENT,
        version_id: "version-1",
        filename: "Smlouva o dílo.pdf",
        pdf: Buffer.from(pdf),
        is_pdf: true,
        can_edit: true,
        project_id: "project-1",
        folder_id: "folder-1",
        org_id: null,
        ...patch,
    };
}

async function setup(options: { rememberPassword?: boolean; expired?: boolean } = {}) {
    const { db } = tableDb({ user_signing_certificates: [], user_signing_settings: [] });
    const signer = options.expired
        ? makeIdentity("rsa", { notAfter: new Date(Date.now() - 3_600_000) })
        : identity;
    const added = await addCertificate(db, USER, {
        file: makePkcs12(signer, "heslo123"),
        password: "heslo123",
        label: null,
        rememberPassword: options.rememberPassword ?? true,
    });
    if (!added.ok) throw new Error("certificate fixture");
    const input: SignDocumentInput = {
        documentId: DOCUMENT,
        certificateId: added.data.id,
        password: null,
        timestamp: false,
        placement: { pageIndex: 0, x: 0.5, y: 0.8, width: 0.4, height: 0.1 },
        reason: "Souhlasím s obsahem",
        location: "Praha",
        output: "version",
        timeZone: "Europe/Prague",
    };
    return { db, input };
}

function useAuthority(options: Parameters<typeof fakeAuthority>[0] = {}) {
    const authority = fakeAuthority(options);
    mocks.guardedFetch.mockImplementation((url: string, init: never) =>
        authority.fetch(url, init),
    );
    return authority;
}

beforeEach(async () => {
    resetTimestampPacing();
    vi.stubEnv("USER_API_KEYS_ENCRYPTION_SECRET", "test-secret");
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.loadPdfForSigning.mockResolvedValue({ ok: true, data: source(await makePdf()) });
    mocks.saveSignedPdfVersion.mockImplementation(async () => ({
        ok: true,
        data: { id: "version-2", version_number: 2, filename: "Smlouva o dílo.pdf" },
    }));
    mocks.uploadServerFilesToProject.mockImplementation(
        async (_db: unknown, args: { files: { filename: string }[] }) => ({
            ok: true,
            data: {
                session_id: "session-1",
                files: [
                    {
                        filename: args.files[0].filename,
                        document_id: "new-document",
                        version_id: "new-version",
                    },
                ],
            },
        }),
    );
});

describe("signDocument", () => {
    it("stores the signed PDF as the document's next version", async () => {
        const { db, input } = await setup();
        const result = await signDocument(db, caller, input);

        expect(result).toEqual({
            ok: true,
            data: {
                output: "version",
                document_id: DOCUMENT,
                version: { id: "version-2", version_number: 2, filename: "Smlouva o dílo.pdf" },
            },
        });
        const saved = mocks.saveSignedPdfVersion.mock.calls[0][1];
        expect(saved).toMatchObject({
            documentId: DOCUMENT,
            userId: USER,
            expectedVersionId: "version-1",
        });
        expect(embeddedSignatures(saved.pdf)).toMatchObject([
            {
                digestMatches: true,
                signatureValid: true,
                signerSubject: "Mgr. Jiří Žluťoučký",
                hasSignatureTimestamp: false,
            },
        ]);
        expect(mocks.recordAudit).toHaveBeenCalledWith(
            db,
            expect.objectContaining({
                action: "document.signed",
                documentId: DOCUMENT,
                projectId: "project-1",
                title: "Smlouva o dílo.pdf",
                detail: expect.objectContaining({
                    qualified_certificate: true,
                    timestamped: false,
                    output: "version",
                }),
            }),
        );
    });

    it("saves a copy beside the original when asked", async () => {
        const { db, input } = await setup();
        const result = await signDocument(db, caller, { ...input, output: "copy" });
        expect(result).toMatchObject({
            ok: true,
            data: {
                output: "copy",
                file: { filename: "Smlouva o dílo (podepsáno).pdf", document_id: "new-document" },
            },
        });
        expect(mocks.saveSignedPdfVersion).not.toHaveBeenCalled();
        expect(mocks.uploadServerFilesToProject.mock.calls[0][1]).toMatchObject({
            projectId: "project-1",
            folderId: "folder-1",
        });
    });

    it("signs a Word document's PDF only as a copy", async () => {
        const { db, input } = await setup();
        mocks.loadPdfForSigning.mockResolvedValue({
            ok: true,
            data: source(await makePdf(), { is_pdf: false, filename: "Smlouva.docx" }),
        });
        expect(await signDocument(db, caller, input)).toMatchObject({
            ok: false,
            kind: "validation",
        });
        expect(await signDocument(db, caller, { ...input, output: "copy" })).toMatchObject({
            ok: true,
            data: { file: { filename: "Smlouva (podepsáno).pdf" } },
        });
    });

    it("refuses a version from someone who may only read the document", async () => {
        const { db, input } = await setup();
        mocks.loadPdfForSigning.mockResolvedValue({
            ok: true,
            data: source(await makePdf(), { can_edit: false }),
        });
        expect(await signDocument(db, caller, input)).toMatchObject({
            ok: false,
            kind: "forbidden",
        });
        expect(mocks.saveSignedPdfVersion).not.toHaveBeenCalled();
    });

    it("asks for the password when it is not stored, and checks it", async () => {
        const { db, input } = await setup({ rememberPassword: false });
        expect(await signDocument(db, caller, input)).toMatchObject({
            ok: false,
            kind: "validation",
            detail: "Enter the certificate password.",
        });
        expect(await signDocument(db, caller, { ...input, password: "jine" })).toMatchObject({
            ok: false,
            detail: "The certificate password is not correct.",
        });
        expect(
            await signDocument(db, caller, { ...input, password: "heslo123" }),
        ).toMatchObject({ ok: true });
        expect(mocks.saveSignedPdfVersion).toHaveBeenCalledTimes(1);
    });

    it("refuses a certificate that has expired", async () => {
        const { db, input } = await setup({ expired: true });
        expect(await signDocument(db, caller, input)).toMatchObject({
            ok: false,
            kind: "validation",
            detail: expect.stringContaining("not valid today"),
        });
        expect(mocks.saveSignedPdfVersion).not.toHaveBeenCalled();
    });

    it("asks the default authority while the person has set none", async () => {
        const { db, input } = await setup();
        const authority = useAuthority();

        const result = await signDocument(db, caller, { ...input, timestamp: true });

        expect(result.ok).toBe(true);
        expect(authority.requests.map((request) => request.url)).toEqual([
            DEFAULT_TIMESTAMP_AUTHORITY_URL,
        ]);
        expect(authority.requests[0].headers.Authorization).toBeUndefined();
        expect(
            embeddedSignatures(mocks.saveSignedPdfVersion.mock.calls[0][1].pdf),
        ).toMatchObject([{ signatureValid: true, hasSignatureTimestamp: true }]);
    });

    it("follows the person's settings when the caller does not say", async () => {
        const { db, input } = await setup();
        const authority = useAuthority();

        expect((await signDocument(db, caller, { ...input, timestamp: null })).ok).toBe(true);
        expect(authority.requests).toHaveLength(1);
        expect(mocks.recordAudit.mock.calls[0][1]).toMatchObject({
            detail: { timestamped: true },
        });

        await saveSigningSettings(db, USER, { add_timestamp: false });
        expect((await signDocument(db, caller, { ...input, timestamp: null })).ok).toBe(true);
        expect(authority.requests).toHaveLength(1);
        expect(mocks.recordAudit.mock.calls[1][1]).toMatchObject({
            detail: { timestamped: false },
        });
        // Asked for outright, it is added whatever the setting.
        expect((await signDocument(db, caller, { ...input, timestamp: true })).ok).toBe(true);
        expect(authority.requests).toHaveLength(2);
    });

    it("adds a timestamp from the person's own authority", async () => {
        const { db, input } = await setup();
        await saveSigningSettings(db, USER, {
            timestamp: { url: "http://tsa.example/tsr", username: "u", password: "p" },
        });
        const authority = useAuthority();
        const result = await signDocument(db, caller, { ...input, timestamp: true });
        expect(result.ok).toBe(true);
        expect(authority.requests).toHaveLength(1);
        expect(authority.requests[0].url).toBe("http://tsa.example/tsr");
        // Plain HTTP is allowed for an authority, the guard is told what the
        // URL is, and the roots of authorities with a private TLS chain are
        // trusted for this request only.
        expect(mocks.guardedFetch.mock.calls[0][2]).toEqual({
            label: "Timestamp authority URL",
            allowHttp: true,
            extraCa: timestampAuthorityRoots(),
        });
        expect(
            embeddedSignatures(mocks.saveSignedPdfVersion.mock.calls[0][1].pdf),
        ).toMatchObject([{ signatureValid: true, hasSignatureTimestamp: true }]);
    });

    it("stores nothing when the authority fails", async () => {
        const { db, input } = await setup();
        await saveSigningSettings(db, USER, {
            timestamp: { url: "https://tsa.example/tsr", username: null },
        });
        useAuthority({ httpStatus: 401 });
        expect(await signDocument(db, caller, { ...input, timestamp: true })).toMatchObject({
            ok: false,
            kind: "validation",
            detail: expect.stringContaining("refused the user name or password"),
        });
        mocks.guardedFetch.mockRejectedValue(
            new BlockedDestinationError("Timestamp authority URL resolves to a blocked network address."),
        );
        expect(await signDocument(db, caller, { ...input, timestamp: true })).toMatchObject({
            ok: false,
            kind: "validation",
            detail: expect.stringContaining("not one the server may call"),
        });
        expect(mocks.saveSignedPdfVersion).not.toHaveBeenCalled();
        expect(mocks.recordAudit).not.toHaveBeenCalled();
    });

    it("passes on why the document could not be loaded or stored", async () => {
        const { db, input } = await setup();
        mocks.saveSignedPdfVersion.mockResolvedValue({
            ok: false,
            kind: "conflict",
            detail: "The document changed while it was being signed.",
        });
        expect(await signDocument(db, caller, input)).toMatchObject({
            ok: false,
            kind: "conflict",
        });
        expect(mocks.recordAudit).not.toHaveBeenCalled();

        mocks.loadPdfForSigning.mockResolvedValue({
            ok: false,
            kind: "not_found",
            detail: "Document not found",
        });
        expect(await signDocument(db, caller, input)).toMatchObject({
            ok: false,
            kind: "not_found",
        });
    });
});

describe("timestampDocument", () => {
    it("adds a document timestamp as the next version", async () => {
        const { db } = await setup();
        await saveSigningSettings(db, USER, {
            timestamp: { url: "https://tsa.example/tsr", username: null },
        });
        useAuthority();
        const result = await timestampDocument(db, caller, {
            documentId: DOCUMENT,
            output: "version",
        });
        expect(result).toMatchObject({ ok: true, data: { output: "version" } });
        expect(
            embeddedSignatures(mocks.saveSignedPdfVersion.mock.calls[0][1].pdf),
        ).toMatchObject([{ kind: "timestamp", digestMatches: true }]);
        expect(mocks.recordAudit).toHaveBeenCalledWith(
            db,
            expect.objectContaining({ action: "document.timestamped" }),
        );
    });

    it("uses the default authority when none is set", async () => {
        const { db } = await setup();
        const authority = useAuthority();

        expect(
            await timestampDocument(db, caller, { documentId: DOCUMENT, output: "version" }),
        ).toMatchObject({ ok: true });
        expect(authority.requests[0].url).toBe(DEFAULT_TIMESTAMP_AUTHORITY_URL);
    });

    it("says so when too many requests wait for an authority that paces them", async () => {
        const { db } = await setup();
        useAuthority();
        vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
        try {
            // One request every 15 seconds: the sixth would wait over a minute.
            const waiting = Array.from({ length: 5 }, () => testTimestampAuthority(db, USER));
            const refused = await testTimestampAuthority(db, USER);
            expect(refused).toMatchObject({
                ok: false,
                kind: "validation",
                detail: expect.stringContaining("several requests are waiting"),
            });
            await vi.advanceTimersByTimeAsync(60_000);
            expect((await Promise.all(waiting)).every((result) => result.ok)).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("getDocumentSigningState", () => {
    it("says what can be done and what the PDF already carries", async () => {
        const { db, input } = await setup();
        await signDocument(db, caller, input);
        const signed = mocks.saveSignedPdfVersion.mock.calls[0][1].pdf as Buffer;
        mocks.loadPdfForSigning.mockResolvedValue({
            ok: true,
            data: source(signed, { project_id: null }),
        });
        expect(await getDocumentSigningState(db, caller, DOCUMENT)).toMatchObject({
            ok: true,
            data: {
                is_pdf: true,
                can_add_version: true,
                can_save_copy: false,
                signatures: [{ kind: "signature", signer_name: "Mgr. Jiří Žluťoučký" }],
            },
        });
    });
});

describe("testTimestampAuthority", () => {
    it("reports the authority's time", async () => {
        const { db } = await setup();
        await saveSigningSettings(db, USER, {
            timestamp: { url: "https://tsa.example/tsr", username: null },
        });
        useAuthority({ time: new Date("2026-12-09T13:05:12Z") });
        expect(await testTimestampAuthority(db, USER)).toEqual({
            ok: true,
            data: { time: "2026-12-09T13:05:12.000Z" },
        });
    });
});

describe("previewAppearance", () => {
    it("draws the style with the stored certificate's name", async () => {
        const { db } = await setup();
        const result = await previewAppearance(db, USER, {
            style: { layout: "text" },
            width: 226,
            height: 84,
            timeZone: null,
        });
        expect(result.ok && Buffer.from(result.data.pdf_base64, "base64").subarray(0, 5).toString()).toBe(
            "%PDF-",
        );
    });
});

describe("copyFilename", () => {
    it.each([
        ["Smlouva.pdf", "signed", "cs", "Smlouva (podepsáno).pdf"],
        ["Smlouva.docx", "signed", "en", "Smlouva (signed).pdf"],
        ["a/b\\c.pdf", "timestamped", "cs", "a b c (s časovým razítkem).pdf"],
        [".pdf", "timestamped", "en", "Document (timestamped).pdf"],
    ] as const)("%s → %s", (filename, kind, language, expected) => {
        expect(copyFilename(filename, kind, language)).toBe(expected);
    });
});
