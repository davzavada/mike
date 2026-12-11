// Signing and timestamping a stored document.
//
// A PDF gets the signed file as its next version (or, on request, as a
// separate copy). Anything else is signed as its PDF rendition, which can
// only be stored beside the original as a new document.

import { recordAudit } from "../../lib/audit";
import { isBlockedDestinationError } from "../../lib/blockedDestination";
import { guardedFetch } from "../../lib/mcp/client";
import { reportError } from "../../lib/observability/sentry";
import { countPdfSignatures } from "../../lib/pdfSignatures";
import {
    failure,
    internalFailure,
    ok,
    type ServiceFailure,
    type ServiceResult,
} from "../../lib/serviceResult";
import { DOCUMENT_LOCKED } from "../../lib/permissions";
import type { Db } from "../../lib/supabase";
import { normalizeTimeZone } from "../../lib/userTime";
import {
    loadPdfForSigning,
    loadStoredPdf,
    saveSignedPdfVersion,
    type PdfForSigning,
} from "../documents/documents.service";
import { uploadServerFilesToProject } from "../uploads/uploads.service";
import { renderAppearance, type SignatureStyle } from "./signing.appearance";
import {
    PdfSigningError,
    listPdfSignatures,
    signPdf,
    timestampPdf,
    type PdfSignatureInfo,
    type SignaturePlacement,
    type Timestamper,
} from "./signing.pdf";
import {
    loadSigningPreferences,
    normalizeStyle,
    openStoredCertificate,
    type CertificateView,
} from "./signing.settings";
import {
    validatePdfSignatures,
    type PdfValidation,
    type ValidationNetwork,
} from "./signing.validation";
import {
    TimestampError,
    requestTimestampForDigest,
    timestampAuthorityRoots,
    type TimestampAuthority,
    type TimestampFetch,
} from "./signing.tsa";

const MAX_SIGNABLE_PDF_BYTES = 80 * 1024 * 1024;
const SAMPLE_SIGNER = "Jan Novák";
const SAMPLE_ISSUER = "Qualified CA";

/** The guarded egress every user-supplied URL goes through; plain HTTP is
 * allowed because several authorities only serve RFC 3161 that way. */
const guardedTimestampFetch: TimestampFetch = async (url, init) => {
    try {
        return await guardedFetch(
            url,
            { ...init, body: Buffer.from(init.body) },
            {
                label: "Timestamp authority URL",
                allowHttp: true,
                extraCa: timestampAuthorityRoots(),
            },
        );
    } catch (cause) {
        if (isBlockedDestinationError(cause)) {
            throw new TimestampError(
                "blocked",
                "The timestamp authority's address is not one the server may call.",
                { cause },
            );
        }
        throw cause;
    }
};

const TIMESTAMP_DETAILS: Record<TimestampError["reason"], string> = {
    unreachable:
        "The timestamp authority could not be reached. Check its address in Settings and try again.",
    blocked:
        "The timestamp authority's address is not one the server may call.",
    unauthorized:
        "The timestamp authority refused the user name or password. Check them in Settings.",
    rejected: "The timestamp authority refused to issue a timestamp.",
    busy: "The timestamp authority limits how often it can be asked, and several requests are waiting. Try again in a minute.",
    invalid_response:
        "The timestamp authority's answer is not a valid timestamp. Check its address in Settings.",
};

const PDF_DETAILS: Record<PdfSigningError["reason"], string> = {
    unreadable: "This PDF could not be read, so it cannot be signed.",
    encrypted:
        "This PDF is password-protected. Remove the protection before signing it.",
    page_out_of_range: "The page chosen for the signature does not exist.",
    signature_too_large:
        "The signature did not fit into the space reserved for it. Try again without a timestamp.",
};

export function signingFailure(error: unknown): ServiceFailure {
    if (error instanceof TimestampError) {
        // A refusal or an outage at the authority is the user's to fix in
        // Settings, but which one it was is worth knowing here.
        reportError(error, {
            level: "warning",
            tags: { stage: "signing-timestamp" },
        });
        // Answered as a 4xx even when the authority is down: it is the one
        // the person chose, and a 5xx would replace this sentence with a
        // generic one in the client.
        return failure("validation", TIMESTAMP_DETAILS[error.reason]);
    }
    if (error instanceof PdfSigningError)
        return failure("validation", PDF_DETAILS[error.reason]);
    return internalFailure(error);
}

export function timestamperFor(authority: TimestampAuthority): Timestamper {
    return async (digest) =>
        (
            await requestTimestampForDigest(
                authority,
                "sha256",
                digest,
                guardedTimestampFetch,
            )
        ).token;
}

/** "Contract.pdf" → "Contract (signed).pdf", in the signature's language. */
export function copyFilename(
    filename: string,
    kind: "signed" | "timestamped",
    language: "cs" | "en",
): string {
    const stem =
        filename
            .replace(/[\u0000-\u001f\u007f/\\]/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .replace(/\.[A-Za-z0-9]{1,5}$/, "")
            .slice(0, 180)
            .replace(/[. ]+$/, "") || "Document";
    const suffix =
        language === "cs"
            ? kind === "signed"
                ? "podepsáno"
                : "s časovým razítkem"
            : kind;
    return `${stem} (${suffix}).pdf`;
}

export type SigningOutput = "version" | "copy";

export type SignedDocumentResult =
    | {
          output: "version";
          document_id: string;
          version: { id: string; version_number: number; filename: string };
      }
    | {
          output: "copy";
          /** The new document; it appears once its upload is processed. */
          file: { filename: string; document_id: string; version_id: string };
      };

type Caller = { userId: string; userEmail: string | undefined };

async function loadSignable(
    db: Db,
    caller: Caller,
    documentId: string,
    output: SigningOutput,
): Promise<ServiceResult<PdfForSigning>> {
    const loaded = await loadPdfForSigning(db, { documentId, ...caller });
    if (!loaded.ok) return loaded;
    const source = loaded.data;
    if (source.pdf.byteLength > MAX_SIGNABLE_PDF_BYTES)
        return failure("validation", "This PDF is too large to sign here.");
    if (output === "version") {
        if (!source.is_pdf)
            return failure(
                "validation",
                "Only a PDF can get a signed version. Save the signed PDF as a copy instead.",
            );
        if (source.locked) return failure("forbidden", DOCUMENT_LOCKED);
        if (!source.can_edit)
            return failure(
                "forbidden",
                "You do not have permission to edit content in this project.",
            );
    } else if (!source.project_id) {
        return failure(
            "validation",
            "A signed copy can only be saved for a document in a project.",
        );
    }
    return loaded;
}

async function store(
    db: Db,
    caller: Caller,
    source: PdfForSigning,
    signed: Buffer,
    output: SigningOutput,
    kind: "signed" | "timestamped",
    language: "cs" | "en",
): Promise<ServiceResult<SignedDocumentResult>> {
    if (output === "version") {
        const saved = await saveSignedPdfVersion(db, {
            documentId: source.document_id,
            ...caller,
            expectedVersionId: source.version_id,
            pdf: signed,
        });
        if (!saved.ok) return saved;
        return ok({
            output: "version",
            document_id: source.document_id,
            version: saved.data,
        });
    }
    const uploaded = await uploadServerFilesToProject(db, {
        ...caller,
        projectId: source.project_id as string,
        folderId: source.folder_id,
        files: [
            {
                filename: copyFilename(source.filename, kind, language),
                bytes: signed,
            },
        ],
    });
    if (!uploaded.ok) {
        if (uploaded.kind === "internal") return internalFailure(uploaded.error);
        const detail =
            typeof uploaded.body.detail === "string"
                ? uploaded.body.detail
                : "The signed PDF could not be stored.";
        return failure(
            uploaded.status === 403
                ? "forbidden"
                : uploaded.status === 404
                  ? "not_found"
                  : uploaded.status === 409 || uploaded.status === 429
                    ? "conflict"
                    : "validation",
            detail,
        );
    }
    return ok({ output: "copy", file: uploaded.data.files[0] });
}

export type SignDocumentInput = {
    documentId: string;
    certificateId: string;
    /** Needed unless the certificate's password is stored. */
    password: string | null;
    /**
     * Attach a timestamp from the configured authority. Null follows the
     * person's signing settings.
     */
    timestamp: boolean | null;
    /** Null for a signature that is not drawn on any page. */
    placement: SignaturePlacement | null;
    reason: string | null;
    location: string | null;
    output: SigningOutput;
    timeZone: string | null;
};

/** What a signature needs besides the PDF and where the result goes. */
export type SignPdfInput = Omit<SignDocumentInput, "documentId" | "output">;

/**
 * Signs PDF bytes with one of the person's stored certificates, in their
 * signature style and with their timestamp authority. Stores nothing: the
 * caller decides what becomes of the signed bytes.
 */
export async function signPdfBytes(
    db: Db,
    userId: string,
    pdf: Uint8Array,
    input: SignPdfInput,
): Promise<
    ServiceResult<{
        signed: Buffer;
        certificate: CertificateView;
        language: SignatureStyle["language"];
        timestamped: boolean;
    }>
> {
    const preferences = await loadSigningPreferences(db, userId);
    if (!preferences.ok) return preferences;
    const { style, image, timestampAuthority } = preferences.data;
    const timestamped = input.timestamp ?? preferences.data.addTimestamp;

    const opened = await openStoredCertificate(
        db,
        userId,
        input.certificateId,
        input.password,
    );
    if (!opened.ok) return opened;
    const { identity, view } = opened.data;
    const signingTime = new Date();
    if (
        signingTime.getTime() > Date.parse(view.not_after) ||
        signingTime.getTime() < Date.parse(view.not_before)
    )
        return failure(
            "validation",
            "This certificate is not valid today, so a signature made with it would not be valid either.",
        );

    try {
        const signed = await signPdf(pdf, {
            identity,
            signingTime,
            signerName: view.subject_name,
            reason: input.reason,
            location: input.location,
            visible: input.placement
                ? {
                      placement: input.placement,
                      render: (width, height) =>
                          renderAppearance(
                              style,
                              {
                                  signerName: view.subject_name,
                                  issuerName: view.issuer_name,
                                  signingTime,
                                  timeZone:
                                      normalizeTimeZone(input.timeZone) ??
                                      "Europe/Prague",
                                  reason: input.reason,
                                  location: input.location,
                                  image,
                              },
                              width,
                              height,
                          ),
                  }
                : null,
            timestamper: timestamped ? timestamperFor(timestampAuthority) : null,
        });
        return ok({ signed, certificate: view, language: style.language, timestamped });
    } catch (error) {
        return signingFailure(error);
    }
}

export async function signDocument(
    db: Db,
    caller: Caller,
    input: SignDocumentInput,
): Promise<ServiceResult<SignedDocumentResult>> {
    const loaded = await loadSignable(db, caller, input.documentId, input.output);
    if (!loaded.ok) return loaded;
    const source = loaded.data;

    const produced = await signPdfBytes(db, caller.userId, source.pdf, input);
    if (!produced.ok) return produced;
    const { signed, certificate: view, language, timestamped } = produced.data;

    const stored = await store(
        db,
        caller,
        source,
        signed,
        input.output,
        "signed",
        language,
    );
    if (!stored.ok) return stored;
    await recordAudit(db, {
        userId: caller.userId,
        userEmail: caller.userEmail,
        action: "document.signed",
        orgId: source.org_id,
        title: source.filename,
        surface: source.project_id ? "project" : "assistant",
        projectId: source.project_id,
        documentId: source.document_id,
        detail: {
            certificate_subject: view.subject_name,
            certificate_serial: view.serial_number,
            qualified_certificate: view.qualified,
            timestamped,
            output: input.output,
        },
    });
    return stored;
}

export async function timestampDocument(
    db: Db,
    caller: Caller,
    input: { documentId: string; output: SigningOutput },
): Promise<ServiceResult<SignedDocumentResult>> {
    const loaded = await loadSignable(db, caller, input.documentId, input.output);
    if (!loaded.ok) return loaded;
    const source = loaded.data;

    const preferences = await loadSigningPreferences(db, caller.userId);
    if (!preferences.ok) return preferences;
    const authority = preferences.data.timestampAuthority;

    let stamped: Buffer;
    try {
        stamped = await timestampPdf(source.pdf, timestamperFor(authority));
    } catch (error) {
        return signingFailure(error);
    }
    const stored = await store(
        db,
        caller,
        source,
        stamped,
        input.output,
        "timestamped",
        preferences.data.style.language,
    );
    if (!stored.ok) return stored;
    await recordAudit(db, {
        userId: caller.userId,
        userEmail: caller.userEmail,
        action: "document.timestamped",
        orgId: source.org_id,
        title: source.filename,
        surface: source.project_id ? "project" : "assistant",
        projectId: source.project_id,
        documentId: source.document_id,
        detail: { output: input.output },
    });
    return stored;
}

export type DocumentSigningState = {
    /** The stored file is a PDF: a signed version can be added to it. */
    is_pdf: boolean;
    can_add_version: boolean;
    can_save_copy: boolean;
    signatures: PdfSignatureInfo[];
};

/** What the Sign dialog needs to know about a document before signing. */
export async function getDocumentSigningState(
    db: Db,
    caller: Caller,
    documentId: string,
): Promise<ServiceResult<DocumentSigningState>> {
    const loaded = await loadPdfForSigning(db, { documentId, ...caller });
    if (!loaded.ok) return loaded;
    const source = loaded.data;
    let signatures: PdfSignatureInfo[] = [];
    try {
        signatures = await listPdfSignatures(source.pdf);
    } catch (error) {
        if (!(error instanceof PdfSigningError)) return internalFailure(error);
        return failure("validation", PDF_DETAILS[error.reason]);
    }
    return ok({
        is_pdf: source.is_pdf,
        can_add_version: source.is_pdf && source.can_edit && !source.locked,
        can_save_copy: source.project_id !== null,
        signatures,
    });
}

/**
 * The PDF a signature would be put on: the stored PDF, or the PDF rendition
 * of a Word document. The Sign dialog draws its pages from these bytes, so
 * the place chosen for a visible signature is a place on the signed file.
 */
export async function getDocumentPdfForSigning(
    db: Db,
    caller: Caller,
    documentId: string,
): Promise<ServiceResult<{ pdf: Buffer }>> {
    const loaded = await loadPdfForSigning(db, { documentId, ...caller });
    if (!loaded.ok) return loaded;
    return ok({ pdf: Buffer.from(loaded.data.pdf) });
}

const MAX_TRUSTED_LIST_BYTES = 40 * 1024 * 1024;
const MAX_OCSP_RESPONSE_BYTES = 256 * 1024;
const MAX_CRL_BYTES = 20 * 1024 * 1024;

async function bodyWithin(response: Response, limit: number): Promise<Buffer> {
    if (!response.ok) throw new Error("The request was refused.");
    if (Number(response.headers.get("content-length") ?? 0) > limit)
        throw new Error("The answer is too large.");
    const body = Buffer.from(await response.arrayBuffer());
    if (body.length > limit) throw new Error("The answer is too large.");
    return body;
}

/**
 * What validation asks the outside world: the EU trusted lists, and the
 * issuer of a certificate about its revocation. A responder's or a
 * revocation list's address comes from a certificate inside an uploaded
 * file, so it goes through the guarded egress; both are served over plain
 * HTTP by design (the answers are signed), the trusted lists are only read
 * over TLS.
 */
const validationNetwork: ValidationNetwork = {
    fetchList: async (url) => {
        const response = await guardedFetch(
            url,
            { signal: AbortSignal.timeout(12_000) },
            { label: "Trusted list URL" },
        );
        return new TextDecoder("utf-8").decode(
            await bodyWithin(response, MAX_TRUSTED_LIST_BYTES),
        );
    },
    fetchOcsp: async (url, request) => {
        const response = await guardedFetch(
            url,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/ocsp-request",
                    Accept: "application/ocsp-response",
                },
                body: Buffer.from(request),
                signal: AbortSignal.timeout(10_000),
            },
            { label: "Revocation responder URL", allowHttp: true },
        );
        return bodyWithin(response, MAX_OCSP_RESPONSE_BYTES);
    },
    fetchCrl: async (url) => {
        const response = await guardedFetch(
            url,
            { signal: AbortSignal.timeout(15_000) },
            { label: "Revocation list URL", allowHttp: true },
        );
        return bodyWithin(response, MAX_CRL_BYTES);
    },
};

export type DocumentSignatureValidation = PdfValidation & {
    /** The version whose file was checked. */
    version_id: string;
};

/**
 * Validates the signatures and timestamps a stored version carries. A file
 * that is not a PDF, or a PDF nobody signed, has none.
 */
export async function validateDocumentSignatures(
    db: Db,
    caller: Caller,
    input: { documentId: string; versionId: string | null },
): Promise<ServiceResult<DocumentSignatureValidation>> {
    const loaded = await loadStoredPdf(db, { ...caller, ...input });
    if (!loaded.ok) return loaded;
    const { version_id, pdf } = loaded.data;
    const unsigned = { version_id, signatures: [], modified_after_signing: false };
    if (!pdf) return ok(unsigned);
    const counts = countPdfSignatures(pdf);
    if (counts.signatures + counts.timestamps === 0) return ok(unsigned);
    try {
        return ok({
            version_id,
            ...(await validatePdfSignatures(pdf, validationNetwork)),
        });
    } catch (error) {
        // A file whose structure cannot be read shows no signatures here,
        // as it shows none in the Sign dialog.
        if (error instanceof PdfSigningError) return ok(unsigned);
        return internalFailure(error);
    }
}

/** Asks the configured authority for a timestamp, to prove the setup works. */
export async function testTimestampAuthority(
    db: Db,
    userId: string,
): Promise<ServiceResult<{ time: string }>> {
    const preferences = await loadSigningPreferences(db, userId);
    if (!preferences.ok) return preferences;
    const authority = preferences.data.timestampAuthority;
    try {
        const { createHash, randomBytes } = await import("node:crypto");
        const result = await requestTimestampForDigest(
            authority,
            "sha256",
            createHash("sha256").update(randomBytes(32)).digest(),
            guardedTimestampFetch,
        );
        return ok({ time: result.time.toISOString() });
    } catch (error) {
        return signingFailure(error);
    }
}

/** The visible signature as a one-page PDF, for the style preview. */
export async function previewAppearance(
    db: Db,
    userId: string,
    input: {
        style: unknown;
        /** Use this image instead of the stored one; null for none. */
        image?: string | null;
        width: number;
        height: number;
        timeZone: string | null;
    },
): Promise<ServiceResult<{ pdf_base64: string }>> {
    const preferences = await loadSigningPreferences(db, userId);
    if (!preferences.ok) return preferences;
    const style: SignatureStyle =
        input.style === undefined
            ? preferences.data.style
            : normalizeStyle(input.style);
    let image = preferences.data.image;
    if (input.image !== undefined) {
        const match = input.image
            ? /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.image)
            : null;
        image = match ? Buffer.from(match[1], "base64") : null;
    }
    const { data: certificate } = await db
        .from("user_signing_certificates")
        .select("subject_name, issuer_name")
        .eq("user_id", userId)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle();
    const width = Math.min(600, Math.max(40, input.width));
    const height = Math.min(400, Math.max(20, input.height));
    try {
        const pdf = await renderAppearance(
            style,
            {
                signerName:
                    (certificate?.subject_name as string | undefined) ?? SAMPLE_SIGNER,
                issuerName:
                    (certificate?.issuer_name as string | undefined) ?? SAMPLE_ISSUER,
                signingTime: new Date(),
                timeZone: normalizeTimeZone(input.timeZone) ?? "Europe/Prague",
                // The person's own defaults when there are any, so the
                // preview shows the lines as they will usually read.
                reason:
                    style.default_reason ||
                    (style.language === "cs" ? "Souhlasím s obsahem" : "I approve this document"),
                location: style.default_location || "Praha",
                image,
            },
            width,
            height,
        );
        return ok({ pdf_base64: Buffer.from(pdf).toString("base64") });
    } catch (error) {
        return internalFailure(error);
    }
}
