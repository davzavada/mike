// What a signature proves from its own bytes: that the CMS verifies over the
// data it claims to cover, whose certificate signed it, and what that
// certificate says about itself. Nothing here calls the network or decides
// whom to trust; signing.validation.ts adds the trusted lists and revocation.

import {
    X509Certificate,
    constants,
    createHash,
    verify as verifyWithKey,
    type KeyObject,
} from "node:crypto";
import {
    DerParseError,
    TAG,
    children,
    decodeOid,
    readNode,
    type DerNode,
} from "./signing.der";
import { readTimestampToken } from "./signing.tsa";

export type VerifiedDigest = "sha1" | "sha256" | "sha384" | "sha512";

const DIGEST_BY_OID: Record<string, VerifiedDigest> = {
    "1.3.14.3.2.26": "sha1",
    "2.16.840.1.101.3.4.2.1": "sha256",
    "2.16.840.1.101.3.4.2.2": "sha384",
    "2.16.840.1.101.3.4.2.3": "sha512",
};

type Scheme = "rsa" | "pss" | "ecdsa" | "eddsa";
const SIGNATURE_ALGORITHMS: Record<
    string,
    { scheme: Scheme; digest?: VerifiedDigest }
> = {
    "1.2.840.113549.1.1.1": { scheme: "rsa" },
    "1.2.840.113549.1.1.5": { scheme: "rsa", digest: "sha1" },
    "1.2.840.113549.1.1.11": { scheme: "rsa", digest: "sha256" },
    "1.2.840.113549.1.1.12": { scheme: "rsa", digest: "sha384" },
    "1.2.840.113549.1.1.13": { scheme: "rsa", digest: "sha512" },
    "1.2.840.113549.1.1.10": { scheme: "pss" },
    "1.2.840.10045.2.1": { scheme: "ecdsa" },
    "1.2.840.10045.4.1": { scheme: "ecdsa", digest: "sha1" },
    "1.2.840.10045.4.3.2": { scheme: "ecdsa", digest: "sha256" },
    "1.2.840.10045.4.3.3": { scheme: "ecdsa", digest: "sha384" },
    "1.2.840.10045.4.3.4": { scheme: "ecdsa", digest: "sha512" },
    "1.3.101.112": { scheme: "eddsa" },
};

const OID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_MESSAGE_DIGEST = "1.2.840.113549.1.9.4";
const OID_SIGNING_TIME = "1.2.840.113549.1.9.5";
const OID_SIGNATURE_TIMESTAMP = "1.2.840.113549.1.9.16.2.14";
const OID_SUBJECT_KEY_IDENTIFIER = "2.5.29.14";
const OID_CRL_DISTRIBUTION_POINTS = "2.5.29.31";
const OID_QC_STATEMENTS = "1.3.6.1.5.5.7.1.3";
const OID_QC_COMPLIANCE = "0.4.0.1862.1.1";
const OID_QC_QSCD = "0.4.0.1862.1.4";
const OID_QC_TYPE = "0.4.0.1862.1.6";
const QC_TYPES: Record<string, QcType> = {
    "0.4.0.1862.1.6.1": "esign",
    "0.4.0.1862.1.6.2": "eseal",
    "0.4.0.1862.1.6.3": "web",
};

// ---------------------------------------------------------------------------
// CMS SignedData
// ---------------------------------------------------------------------------

export type ParsedCms = {
    /** The content carried inside the CMS; null when it is detached. */
    content: Buffer | null;
    /** Every certificate the signer put into the CMS. */
    certificates: X509Certificate[];
    /** The signer's own certificate, when the CMS carries it. */
    signerCertificate: X509Certificate | null;
    digest: VerifiedDigest | null;
    /** The signed attributes exactly as signed, with their SET tag. */
    signedAttributes: Buffer | null;
    messageDigest: Buffer | null;
    /** The time the signer wrote into the signature; nobody certifies it. */
    signingTime: Date | null;
    signatureAlgorithm: string;
    signatureParameters: DerNode | null;
    signature: Buffer;
    /** Signature timestamp tokens from the unsigned attributes. */
    timestampTokens: Buffer[];
};

function certificatesIn(node: DerNode | undefined): X509Certificate[] {
    if (!node) return [];
    const found: X509Certificate[] = [];
    for (const child of children(node.value)) {
        if (child.tag !== TAG.SEQUENCE) continue;
        try {
            found.push(new X509Certificate(child.raw));
        } catch {
            // Attribute certificates and the like are not signers.
        }
    }
    return found;
}

/** UTCTime "YYMMDDHHMMSSZ" or GeneralizedTime "YYYYMMDDHHMMSSZ". */
export function readTime(node: DerNode | undefined): Date | null {
    if (!node || (node.tag !== 0x17 && node.tag !== 0x18)) return null;
    const text = node.value.toString("latin1");
    const match =
        node.tag === 0x17
            ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/.exec(text)
            : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?Z$/.exec(text);
    if (!match) return null;
    let year = Number(match[1]);
    if (node.tag === 0x17) year += year < 50 ? 2000 : 1900;
    const time = Date.UTC(
        year,
        Number(match[2]) - 1,
        Number(match[3]),
        Number(match[4]),
        Number(match[5]),
        Number(match[6] ?? "0"),
    );
    return Number.isNaN(time) ? null : new Date(time);
}

function serialOf(certificate: X509Certificate): bigint {
    return BigInt(`0x${certificate.serialNumber || "0"}`);
}

/** The value of one certificate extension, without its OCTET STRING wrapper. */
export function certificateExtension(
    certificate: X509Certificate,
    dotted: string,
): Buffer | null {
    try {
        const tbs = children(children(readNode(certificate.raw).value)[0].value);
        const extensions = tbs.find((node) => node.tag === 0xa3);
        if (!extensions) return null;
        for (const extension of children(readNode(extensions.value).value)) {
            const parts = children(extension.value);
            if (decodeOid(parts[0].value) !== dotted) continue;
            return Buffer.from(parts[parts.length - 1].value);
        }
    } catch {
        // A certificate node:crypto accepted but this reader cannot walk.
    }
    return null;
}

function subjectKeyIdentifier(certificate: X509Certificate): Buffer | null {
    const value = certificateExtension(certificate, OID_SUBJECT_KEY_IDENTIFIER);
    if (!value) return null;
    try {
        return Buffer.from(readNode(value).value);
    } catch {
        return null;
    }
}

/**
 * Reads a CMS ContentInfo holding SignedData with one signer. Throws
 * DerParseError for anything else, including BER encodings this reader does
 * not handle.
 */
export function parseCms(cms: Uint8Array): ParsedCms {
    const contentInfo = children(readNode(cms).value);
    if (decodeOid(contentInfo[0].value) !== OID_SIGNED_DATA)
        throw new DerParseError("not SignedData");
    const signedData = children(readNode(contentInfo[1].value).value);
    const encapsulated = children(signedData[2].value);
    let content: Buffer | null = null;
    if (encapsulated[1]) {
        const inner = readNode(encapsulated[1].value);
        if (inner.tag !== TAG.OCTET_STRING)
            throw new DerParseError("unsupported content encoding");
        content = Buffer.from(inner.value);
    }
    const certificates = certificatesIn(
        signedData.find((node) => node.tag === 0xa0),
    );
    const signerInfos = children(signedData[signedData.length - 1].value);
    if (signerInfos.length !== 1)
        throw new DerParseError("expected exactly one signer");
    const signerInfo = children(signerInfos[0].value);

    const sid = signerInfo[1];
    let signerCertificate: X509Certificate | null = null;
    if (sid.tag === TAG.SEQUENCE) {
        const [issuer, serial] = children(sid.value);
        const wanted = BigInt(`0x${serial.value.toString("hex") || "0"}`);
        signerCertificate =
            certificates.find((certificate) => {
                if (serialOf(certificate) !== wanted) return false;
                // Two authorities may reuse a serial; the issuer settles it.
                const tbs = children(
                    children(readNode(certificate.raw).value)[0].value,
                );
                const issuerNode = tbs[tbs[0].tag === 0xa0 ? 3 : 2];
                return issuerNode.raw.equals(issuer.raw);
            }) ?? null;
    } else {
        const keyId = Buffer.from(sid.value);
        signerCertificate =
            certificates.find((certificate) =>
                subjectKeyIdentifier(certificate)?.equals(keyId),
            ) ?? null;
    }

    const digest =
        DIGEST_BY_OID[decodeOid(children(signerInfo[2].value)[0].value)] ?? null;
    const signedNode = signerInfo[3]?.tag === 0xa0 ? signerInfo[3] : null;
    let signedAttributes: Buffer | null = null;
    let messageDigest: Buffer | null = null;
    let signingTime: Date | null = null;
    if (signedNode) {
        signedAttributes = Buffer.from(signedNode.raw);
        signedAttributes[0] = TAG.SET;
        for (const attribute of children(signedNode.value)) {
            const [type, values] = children(attribute.value);
            const first = children(values.value)[0];
            if (!first) continue;
            const name = decodeOid(type.value);
            if (name === OID_MESSAGE_DIGEST) messageDigest = Buffer.from(first.value);
            if (name === OID_SIGNING_TIME) signingTime = readTime(first);
        }
    }
    const afterSigned = signedNode ? 4 : 3;
    const algorithm = children(signerInfo[afterSigned].value);
    const signature = signerInfo[afterSigned + 1];
    if (signature?.tag !== TAG.OCTET_STRING)
        throw new DerParseError("signature value missing");

    const timestampTokens: Buffer[] = [];
    const unsigned = signerInfo
        .slice(afterSigned + 2)
        .find((node) => node.tag === 0xa1);
    if (unsigned) {
        for (const attribute of children(unsigned.value)) {
            const [type, values] = children(attribute.value);
            if (decodeOid(type.value) !== OID_SIGNATURE_TIMESTAMP) continue;
            for (const token of children(values.value))
                timestampTokens.push(Buffer.from(token.raw));
        }
    }

    return {
        content,
        certificates,
        signerCertificate,
        digest,
        signedAttributes,
        messageDigest,
        signingTime,
        signatureAlgorithm: decodeOid(algorithm[0].value),
        signatureParameters: algorithm[1] ?? null,
        signature: Buffer.from(signature.value),
        timestampTokens,
    };
}

export type CmsVerdict =
    /** The signature verifies and covers the content it was checked against. */
    | "valid"
    /** The content is not what was signed. */
    | "content_changed"
    /** The signature value does not verify with the signer's key. */
    | "signature_invalid"
    /** The CMS does not carry the signer's certificate. */
    | "no_certificate"
    /** An algorithm or structure this validator does not know. */
    | "unsupported";

function pssParameters(node: DerNode | null): {
    digest: VerifiedDigest;
    saltLength: number;
} | null {
    let digest: VerifiedDigest = "sha1";
    let saltLength = 20;
    if (!node || node.tag !== TAG.SEQUENCE) return { digest, saltLength };
    for (const field of children(node.value)) {
        const inner = readNode(field.value);
        if (field.tag === 0xa0) {
            const name = DIGEST_BY_OID[decodeOid(children(inner.value)[0].value)];
            if (!name) return null;
            digest = name;
        } else if (field.tag === 0xa2) {
            saltLength = inner.value.readUIntBE(0, inner.value.length);
        }
    }
    return { digest, saltLength };
}

/**
 * Verifies `signature` over `data` with the algorithm a structure names.
 * `fallbackDigest` serves algorithms that leave the digest to their context.
 * Returns null for an algorithm or key this validator does not know.
 */
export function verifySignedBytes(
    algorithmOid: string,
    parameters: DerNode | null,
    fallbackDigest: VerifiedDigest | null,
    data: Uint8Array,
    key: KeyObject,
    signature: Uint8Array,
): boolean | null {
    const algorithm = SIGNATURE_ALGORITHMS[algorithmOid];
    if (!algorithm) return null;
    try {
        if (algorithm.scheme === "pss") {
            const pss = pssParameters(parameters);
            if (!pss) return null;
            return verifyWithKey(
                pss.digest,
                data,
                {
                    key,
                    padding: constants.RSA_PKCS1_PSS_PADDING,
                    saltLength: pss.saltLength,
                },
                signature,
            );
        }
        if (algorithm.scheme === "eddsa")
            return verifyWithKey(null, data, key, signature);
        const digest = algorithm.digest ?? fallbackDigest;
        if (!digest) return null;
        return verifyWithKey(
            digest,
            data,
            algorithm.scheme === "ecdsa" ? { key, dsaEncoding: "der" } : key,
            signature,
        );
    } catch {
        // A key type that does not fit the declared algorithm.
        return null;
    }
}

/**
 * Verifies the signer's signature. `digestOf` returns the digest of the
 * content the CMS is meant to cover: the bytes of a detached signature, or
 * the content carried inside the CMS.
 */
export function verifyCms(
    cms: ParsedCms,
    digestOf: (digest: VerifiedDigest) => Buffer,
): CmsVerdict {
    if (!cms.signerCertificate) return "no_certificate";
    // Without signed attributes the signature covers the content directly;
    // PAdES and RFC 3161 both require the attributes.
    if (!cms.digest || !cms.signedAttributes || !cms.messageDigest)
        return "unsupported";
    const verified = verifySignedBytes(
        cms.signatureAlgorithm,
        cms.signatureParameters,
        cms.digest,
        cms.signedAttributes,
        cms.signerCertificate.publicKey,
        cms.signature,
    );
    if (verified === null) return "unsupported";
    if (!verified) return "signature_invalid";
    return digestOf(cms.digest).equals(cms.messageDigest)
        ? "valid"
        : "content_changed";
}

// ---------------------------------------------------------------------------
// Timestamp tokens
// ---------------------------------------------------------------------------

export type TimestampCheck = {
    cms: ParsedCms | null;
    /** The time the authority certified; null when the token is unreadable. */
    time: Date | null;
    verdict: CmsVerdict | "unreadable";
};

/**
 * Verifies an RFC 3161 token: the authority's signature over the TSTInfo,
 * and that the TSTInfo names the digest of `covered`.
 */
export function verifyTimestampToken(
    token: Uint8Array,
    digestOfCovered: (digest: VerifiedDigest) => Buffer,
): TimestampCheck {
    let cms: ParsedCms;
    let info: ReturnType<typeof readTimestampToken>;
    try {
        cms = parseCms(token);
        info = readTimestampToken(token);
    } catch {
        return { cms: null, time: null, verdict: "unreadable" };
    }
    const content = cms.content;
    if (!content) return { cms, time: info.time, verdict: "unsupported" };
    let verdict = verifyCms(cms, (digest) =>
        createHash(digest).update(content).digest(),
    );
    if (verdict === "valid") {
        if (!info.digest) verdict = "unsupported";
        else if (!digestOfCovered(info.digest).equals(info.imprint))
            verdict = "content_changed";
    }
    return { cms, time: info.time, verdict };
}

// ---------------------------------------------------------------------------
// What a certificate says about itself
// ---------------------------------------------------------------------------

export type QcType = "esign" | "eseal" | "web";

export type CertificateFacts = {
    /** The common name, or the whole subject when there is none. */
    subjectName: string;
    organization: string | null;
    issuerName: string;
    issuerOrganization: string | null;
    serialNumber: string;
    notBefore: Date;
    notAfter: Date;
    /** SHA-256 of the certificate, hex. */
    fingerprint: string;
    /** The certificate declares itself an EU qualified certificate. */
    qcCompliance: boolean;
    /** It declares its key to be in a qualified signature creation device. */
    qcQscd: boolean;
    qcTypes: QcType[];
    ocspUrls: string[];
    issuerUrls: string[];
    /** Where the issuer publishes its list of revoked certificates (HTTP only). */
    crlUrls: string[];
};

function attributeOf(distinguishedName: string, key: string): string | null {
    const match = new RegExp(`^${key}=(.*)$`, "m").exec(distinguishedName);
    return match ? match[1] : null;
}

function accessUrls(certificate: X509Certificate, method: string): string[] {
    const urls: string[] = [];
    for (const line of (certificate.infoAccess ?? "").split("\n")) {
        const match = /^(.*?) - URI:(.*)$/.exec(line.trim());
        if (match && match[1] === method) urls.push(match[2]);
    }
    return urls;
}

/** Every URI inside a structure of general names, however deeply nested. */
function urisWithin(bytes: Uint8Array, found: string[] = []): string[] {
    for (const node of children(bytes)) {
        if (node.tag === 0x86) found.push(node.value.toString("latin1"));
        else if (node.tag & 0x20) urisWithin(node.value, found);
    }
    return found;
}

function crlUrls(certificate: X509Certificate): string[] {
    const points = certificateExtension(certificate, OID_CRL_DISTRIBUTION_POINTS);
    if (!points) return [];
    try {
        return urisWithin(points).filter((url) => /^https?:\/\//i.test(url));
    } catch {
        return [];
    }
}

export function certificateFacts(certificate: X509Certificate): CertificateFacts {
    let qcCompliance = false;
    let qcQscd = false;
    const qcTypes: QcType[] = [];
    const statements = certificateExtension(certificate, OID_QC_STATEMENTS);
    if (statements) {
        try {
            for (const statement of children(readNode(statements).value)) {
                const [id, info] = children(statement.value);
                const name = decodeOid(id.value);
                if (name === OID_QC_COMPLIANCE) qcCompliance = true;
                if (name === OID_QC_QSCD) qcQscd = true;
                if (name === OID_QC_TYPE && info) {
                    for (const type of children(info.value)) {
                        const known = QC_TYPES[decodeOid(type.value)];
                        if (known) qcTypes.push(known);
                    }
                }
            }
        } catch {
            // Unreadable statements declare nothing.
        }
    }
    return {
        subjectName:
            attributeOf(certificate.subject, "CN") ??
            certificate.subject.split("\n").join(", "),
        organization: attributeOf(certificate.subject, "O"),
        issuerName:
            attributeOf(certificate.issuer, "CN") ??
            certificate.issuer.split("\n").join(", "),
        issuerOrganization: attributeOf(certificate.issuer, "O"),
        serialNumber: certificate.serialNumber,
        notBefore: new Date(certificate.validFrom),
        notAfter: new Date(certificate.validTo),
        fingerprint: createHash("sha256").update(certificate.raw).digest("hex"),
        qcCompliance,
        qcQscd,
        qcTypes,
        ocspUrls: accessUrls(certificate, "OCSP"),
        issuerUrls: accessUrls(certificate, "CA Issuers"),
        crlUrls: crlUrls(certificate),
    };
}

/**
 * True when `issuer` issued `certificate`: the names fit, the issuer is a
 * certification authority and its key verifies the signature. Without the
 * authority check, anyone holding an ordinary certificate could issue
 * certificates under it and inherit its issuer's standing.
 */
export function isIssuedBy(
    certificate: X509Certificate,
    issuer: X509Certificate,
): boolean {
    try {
        return (
            issuer.ca &&
            certificate.checkIssued(issuer) &&
            certificate.verify(issuer.publicKey)
        );
    } catch {
        return false;
    }
}

/**
 * The certificates above `certificate` that `pool` holds, nearest first. A
 * self-issued certificate ends the path.
 */
export function pathAbove(
    certificate: X509Certificate,
    pool: readonly X509Certificate[],
): X509Certificate[] {
    const path: X509Certificate[] = [];
    let current = certificate;
    for (let depth = 0; depth < 8; depth += 1) {
        const issuer = pool.find(
            (candidate) =>
                candidate.fingerprint256 !== current.fingerprint256 &&
                isIssuedBy(current, candidate),
        );
        if (!issuer) break;
        path.push(issuer);
        current = issuer;
    }
    return path;
}
