// Validates the signatures and timestamps a PDF carries: does each one
// verify over the bytes it covers, who made it, does an authority on the EU
// trusted lists stand behind the certificate, and has it been revoked.
//
// The rules follow the ones the European Commission's DSS library applies
// (ETSI EN 319 102-1), reduced to what the document details show. What this
// does not do is listed in docs/document-signing.md.

import { createHash, type X509Certificate } from "node:crypto";
import { readPdfSignatureFields, type PdfSignatureField } from "./signing.pdf";
import { checkRevocation, type RevocationNetwork } from "./signing.revocation";
import {
    issuerOf,
    listedServicesFor,
    trustedLists,
    wasActiveAt,
    type TrustService,
    type TrustedListFetch,
    type TrustedLists,
} from "./signing.trust";
import {
    certificateFacts,
    parseCms,
    verifyCms,
    verifyTimestampToken,
    type CertificateFacts,
    type ParsedCms,
    type VerifiedDigest,
} from "./signing.verify";

export type ValidationStatus =
    /** Every check passed. */
    | "valid"
    /** A check failed: the signature cannot be relied on. */
    | "invalid"
    /** A check could not be made, so the signature is neither. */
    | "indeterminate";

export type ValidationReason =
    /** The signed bytes are not the ones in the file. */
    | "content_changed"
    /** The signature value does not verify with the certificate's key. */
    | "signature_invalid"
    /** A structure or algorithm this validator cannot read. */
    | "unreadable"
    | "certificate_revoked"
    | "certificate_expired"
    | "certificate_not_yet_valid"
    /** No authority on the EU trusted lists stands behind the certificate. */
    | "not_trusted"
    /** The trusted lists could not be loaded. */
    | "lists_unavailable"
    /** The issuer did not say whether the certificate is revoked. */
    | "revocation_unknown"
    /** Expired since, and the issuer no longer answers for expired certificates. */
    | "revocation_not_kept";

/**
 * The kind of signature under Czech law (Act No. 297/2016): a qualified
 * signature (qualified certificate, key in a qualified device), a recognized
 * one (advanced signature on a qualified certificate), or an advanced one.
 */
export type SignatureLevel = "qualified" | "recognized" | "advanced";

export type TimestampValidation = {
    status: ValidationStatus;
    reasons: ValidationReason[];
    /** The time the authority certified. */
    time: string | null;
    authority_name: string | null;
    authority_organization: string | null;
    /** Who issued the authority's certificate. */
    issuer_name: string | null;
    /** A qualified timestamp: its authority is listed as one in the EU. */
    qualified: boolean;
};

export type SignatureValidation = {
    kind: "signature" | "timestamp";
    field_name: string | null;
    status: ValidationStatus;
    reasons: ValidationReason[];
    signer_name: string | null;
    signer_organization: string | null;
    /** When it was signed: the timestamp's time, else the signer's own word. */
    signed_at: string | null;
    time_source: "timestamp" | "signer" | null;
    /** Null when the signature does not verify or the lists are unavailable. */
    level: SignatureLevel | null;
    /** The certificate is one for seals: it names an organization, not a person. */
    seal: boolean;
    issuer_name: string | null;
    issuer_organization: string | null;
    /** The signature's own timestamp; for a document timestamp, the timestamp. */
    timestamp: TimestampValidation | null;
};

export type PdfValidation = {
    signatures: SignatureValidation[];
    /** Bytes were added to the file after the last signature or timestamp. */
    modified_after_signing: boolean;
};

export type ValidationNetwork = RevocationNetwork & {
    fetchList: TrustedListFetch;
};

type Problem = {
    status: Exclude<ValidationStatus, "valid">;
    reason: ValidationReason;
};

const OID_TIME_STAMPING = "1.3.6.1.5.5.7.3.8";
const QUALIFIED_CA = "CA/QC";
const QUALIFIED_TSA = "TSA/QTST";
const DEFAULT_LISTS_TIMEOUT_MS = 30_000;

function verdictOf(problems: Problem[]): {
    status: ValidationStatus;
    reasons: ValidationReason[];
} {
    const status = problems.some((problem) => problem.status === "invalid")
        ? "invalid"
        : problems.length > 0
          ? "indeterminate"
          : "valid";
    return {
        status,
        reasons: [...new Set(problems.map((problem) => problem.reason))],
    };
}

/**
 * The two spans a signature covers, when its byte range is the whole file up
 * to its end with one gap that holds only the signature's own hex string.
 * Any other shape could leave unsigned content outside the range.
 */
function coveredSpans(
    pdf: Uint8Array,
    field: PdfSignatureField,
): { spans: [Uint8Array, Uint8Array]; end: number } | null {
    if (!field.byteRange || !field.cms) return null;
    const [start, length, resume, rest] = field.byteRange;
    if (![start, length, resume, rest].every(Number.isSafeInteger)) return null;
    if (start !== 0 || length <= 0 || resume <= length || rest < 0) return null;
    if (resume + rest > pdf.length) return null;
    if (pdf[length] !== 0x3c || pdf[resume - 1] !== 0x3e) return null;
    const hex = Buffer.from(pdf.subarray(length + 1, resume - 1)).toString("latin1");
    if (!/^[0-9a-fA-F\s]*$/.test(hex)) return null;
    const inGap = Buffer.from(hex.replace(/\s+/g, ""), "hex");
    if (inGap.subarray(0, field.cms.length).compare(field.cms) !== 0) return null;
    return {
        spans: [pdf.subarray(0, length), pdf.subarray(resume, resume + rest)],
        end: resume + rest,
    };
}

function digester(parts: readonly Uint8Array[]): (digest: VerifiedDigest) => Buffer {
    const known = new Map<VerifiedDigest, Buffer>();
    return (digest) => {
        let value = known.get(digest);
        if (!value) {
            const hash = createHash(digest);
            for (const part of parts) hash.update(part);
            value = hash.digest();
            known.set(digest, value);
        }
        return value;
    };
}

type Context = {
    lists: TrustedLists | null;
    network: RevocationNetwork;
    now: Date;
};

type Assessment = {
    facts: CertificateFacts;
    /** The listed services behind the certificate; null without the lists. */
    services: TrustService[] | null;
    problems: Problem[];
};

/**
 * Checks a certificate at the moment `at`. `proven` says a timestamp fixes
 * that moment; without one `at` is today and an expired or revoked
 * certificate leaves the question open, because the signature may be older.
 */
async function assessCertificate(
    certificate: X509Certificate,
    pool: readonly X509Certificate[],
    at: Date,
    proven: boolean,
    accepts: (serviceType: string) => boolean,
    context: Context,
): Promise<Assessment> {
    const facts = certificateFacts(certificate);
    const problems: Problem[] = [];
    const undecided = proven ? "invalid" : "indeterminate";
    if (at.getTime() < facts.notBefore.getTime())
        problems.push({ status: "invalid", reason: "certificate_not_yet_valid" });
    else if (at.getTime() > facts.notAfter.getTime())
        problems.push({ status: undecided, reason: "certificate_expired" });

    const lists = context.lists;
    if (!lists) {
        problems.push({ status: "indeterminate", reason: "lists_unavailable" });
        return { facts, services: null, problems };
    }
    const services = [
        ...new Set(
            listedServicesFor(lists, certificate, pool)
                .map((match) => match.service)
                .filter(
                    (service) => accepts(service.type) && wasActiveAt(service, at),
                ),
        ),
    ];
    if (services.length === 0) {
        // Its issuer is not asked about revocation either: the address
        // comes from a certificate nobody vouches for.
        problems.push({ status: "indeterminate", reason: "not_trusted" });
        return { facts, services, problems };
    }

    const revocation = await checkRevocation(
        certificate,
        issuerOf(certificate, pool, lists),
        context.network,
    );
    if (revocation.status === "unknown") {
        // An expiry already reported explains the issuer's silence.
        if (!problems.some((problem) => problem.reason === "certificate_expired"))
            problems.push({
                status: "indeterminate",
                reason:
                    revocation.reason === "after_expiry"
                        ? "revocation_not_kept"
                        : "revocation_unknown",
            });
    } else if (
        revocation.status === "revoked" &&
        !(proven && revocation.revokedAt.getTime() > at.getTime())
    ) {
        problems.push({ status: undecided, reason: "certificate_revoked" });
    }
    return { facts, services, problems };
}

type CheckedTimestamp = {
    report: TimestampValidation;
    /** The certified time, when the timestamp is valid. */
    provenTime: Date | null;
};

async function checkTimestamp(
    token: Uint8Array,
    digestOfCovered: (digest: VerifiedDigest) => Buffer,
    context: Context,
): Promise<CheckedTimestamp> {
    const check = verifyTimestampToken(token, digestOfCovered);
    const certificate = check.cms?.signerCertificate ?? null;
    const facts = certificate ? certificateFacts(certificate) : null;
    const problems: Problem[] = [];
    let qualified = false;

    if (check.verdict === "content_changed" || check.verdict === "signature_invalid") {
        problems.push({ status: "invalid", reason: check.verdict });
    } else if (check.verdict !== "valid" || !check.cms || !certificate || !check.time) {
        problems.push({ status: "indeterminate", reason: "unreadable" });
    } else if (!(certificate.keyUsage ?? []).includes(OID_TIME_STAMPING)) {
        // A certificate not issued for timestamping proves no time, whoever
        // issued it.
        problems.push({ status: "indeterminate", reason: "not_trusted" });
    } else {
        // The authority's own statement fixes the moment its certificate
        // is checked at.
        const assessment = await assessCertificate(
            certificate,
            check.cms.certificates,
            check.time,
            true,
            (type) => type.startsWith("TSA"),
            context,
        );
        problems.push(...assessment.problems);
        qualified = (assessment.services ?? []).some(
            (service) => service.type === QUALIFIED_TSA,
        );
    }

    const verdict = verdictOf(problems);
    return {
        report: {
            ...verdict,
            time: check.time?.toISOString() ?? null,
            authority_name: facts?.subjectName ?? null,
            authority_organization: facts?.organization ?? null,
            issuer_name: facts?.issuerName ?? null,
            qualified: verdict.status === "valid" && qualified,
        },
        provenTime: verdict.status === "valid" ? check.time : null,
    };
}

const EMPTY: Omit<SignatureValidation, "kind" | "field_name" | "status" | "reasons"> = {
    signer_name: null,
    signer_organization: null,
    signed_at: null,
    time_source: null,
    level: null,
    seal: false,
    issuer_name: null,
    issuer_organization: null,
    timestamp: null,
};

function unreadable(field: PdfSignatureField): SignatureValidation {
    return {
        ...EMPTY,
        kind: field.kind,
        field_name: field.fieldName,
        status: "indeterminate",
        reasons: ["unreadable"],
        signer_name: field.kind === "signature" ? field.name : null,
        signed_at: field.kind === "signature" ? field.claimedTime : null,
        time_source: field.kind === "signature" && field.claimedTime ? "signer" : null,
    };
}

type DocumentTimestamp = { end: number; time: Date };

async function validateSignature(
    field: PdfSignatureField,
    covered: NonNullable<ReturnType<typeof coveredSpans>>,
    cms: ParsedCms,
    laterTimestamps: readonly DocumentTimestamp[],
    context: Context,
): Promise<SignatureValidation> {
    const certificate = cms.signerCertificate;
    const facts = certificate ? certificateFacts(certificate) : null;
    const claimed = cms.signingTime?.toISOString() ?? field.claimedTime;
    const base: SignatureValidation = {
        ...EMPTY,
        kind: "signature",
        field_name: field.fieldName,
        status: "indeterminate",
        reasons: [],
        signer_name: facts?.subjectName ?? field.name,
        signer_organization: facts?.organization ?? null,
        signed_at: claimed,
        time_source: claimed ? "signer" : null,
        seal:
            !!facts &&
            facts.qcTypes.includes("eseal") &&
            !facts.qcTypes.includes("esign"),
        issuer_name: facts?.issuerName ?? null,
        issuer_organization: facts?.issuerOrganization ?? null,
    };

    const verdict = verifyCms(cms, digester(covered.spans));
    if (verdict === "content_changed" || verdict === "signature_invalid")
        return { ...base, status: "invalid", reasons: [verdict] };
    if (verdict !== "valid" || !certificate || !facts)
        return { ...base, reasons: ["unreadable"] };

    const token = cms.timestampTokens[0];
    const stamped = token
        ? await checkTimestamp(token, digester([cms.signature]), context)
        : null;
    // The signature existed by the time of its own timestamp, or of the
    // first valid document timestamp put over it.
    const provenTime =
        stamped?.provenTime ??
        laterTimestamps
            .filter((later) => later.end > covered.end)
            .sort((a, b) => a.time.getTime() - b.time.getTime())[0]?.time ??
        null;

    const assessment = await assessCertificate(
        certificate,
        cms.certificates,
        provenTime ?? context.now,
        provenTime !== null,
        (type) => type.startsWith("CA/") || type === "NationalRootCA-QC",
        context,
    );
    // A list says what an authority's qualified certificates are for; one
    // listed for website certificates alone does not make a signature's
    // certificate qualified.
    const purpose = base.seal ? "ForeSeals" : "ForeSignatures";
    const qualifiedCertificate =
        facts.qcCompliance &&
        (assessment.services ?? []).some((service) => {
            if (service.type !== QUALIFIED_CA) return false;
            const stated = service.purposes.filter((entry) => entry.startsWith("For"));
            return stated.length === 0 || stated.includes(purpose);
        });
    const level: SignatureLevel | null = !assessment.services
        ? null
        : qualifiedCertificate
          ? facts.qcQscd
              ? "qualified"
              : "recognized"
          : "advanced";

    return {
        ...base,
        ...verdictOf(assessment.problems),
        signed_at: stamped?.provenTime?.toISOString() ?? claimed,
        time_source: stamped?.provenTime ? "timestamp" : base.time_source,
        level,
        timestamp: stamped?.report ?? null,
    };
}

async function listsOrNull(
    fetchList: TrustedListFetch,
    timeoutMs: number,
): Promise<TrustedLists | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            trustedLists(fetchList),
            new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), timeoutMs);
            }),
        ]);
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Validates every signature and document timestamp in `pdf`, in the order
 * they were put on it. Throws PdfSigningError for a file that cannot be read.
 */
export async function validatePdfSignatures(
    pdf: Uint8Array,
    network: ValidationNetwork,
    options: { now?: Date; listsTimeoutMs?: number } = {},
): Promise<PdfValidation> {
    const fields = await readPdfSignatureFields(pdf);
    if (fields.length === 0)
        return { signatures: [], modified_after_signing: false };

    const context: Context = {
        lists: await listsOrNull(
            network.fetchList,
            options.listsTimeoutMs ?? DEFAULT_LISTS_TIMEOUT_MS,
        ),
        network,
        now: options.now ?? new Date(),
    };

    const read = fields.map((field) => {
        const covered = coveredSpans(pdf, field);
        let cms: ParsedCms | null = null;
        if (covered && field.kind === "signature") {
            try {
                cms = parseCms(field.cms as Buffer);
            } catch {
                // Left unreadable below.
            }
        }
        return { field, covered, cms };
    });
    read.sort(
        (a, b) =>
            (a.covered?.end ?? Number.MAX_SAFE_INTEGER) -
            (b.covered?.end ?? Number.MAX_SAFE_INTEGER),
    );

    // Document timestamps first: a valid one fixes a time for every
    // signature it covers.
    const results = new Map<PdfSignatureField, SignatureValidation>();
    const documentTimestamps: DocumentTimestamp[] = [];
    for (const { field, covered } of read) {
        if (field.kind !== "timestamp") continue;
        if (!covered || !field.cms) {
            results.set(field, unreadable(field));
            continue;
        }
        const stamped = await checkTimestamp(
            field.cms,
            digester(covered.spans),
            context,
        );
        if (stamped.provenTime)
            documentTimestamps.push({ end: covered.end, time: stamped.provenTime });
        results.set(field, {
            ...EMPTY,
            kind: "timestamp",
            field_name: field.fieldName,
            status: stamped.report.status,
            reasons: stamped.report.reasons,
            signed_at: stamped.report.time,
            time_source: stamped.report.time ? "timestamp" : null,
            timestamp: stamped.report,
        });
    }
    for (const { field, covered, cms } of read) {
        if (field.kind !== "signature") continue;
        results.set(
            field,
            covered && cms
                ? await validateSignature(field, covered, cms, documentTimestamps, context)
                : unreadable(field),
        );
    }

    let end = pdf.length;
    while (end > 0 && [0x0a, 0x0d, 0x20, 0x00].includes(pdf[end - 1])) end -= 1;
    const lastCovered = Math.max(0, ...read.map((entry) => entry.covered?.end ?? 0));
    return {
        signatures: read.map(
            (entry) => results.get(entry.field) as SignatureValidation,
        ),
        modified_after_signing: lastCovered > 0 && lastCovered < end,
    };
}
