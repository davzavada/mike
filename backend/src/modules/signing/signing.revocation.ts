// Asks the authority that issued a certificate whether it has revoked it:
// its OCSP responder (RFC 6960) when the certificate names one, else the
// list of revoked certificates it publishes (a CRL, RFC 5280). Either answer
// must be signed by that authority, or for OCSP by a responder it delegated.

import { X509Certificate, createHash } from "node:crypto";
import {
    DerParseError,
    children,
    decodeOid,
    derNull,
    octetString,
    oid,
    readNode,
    sequence,
    type DerNode,
} from "./signing.der";
import {
    certificateFacts,
    isIssuedBy,
    readTime,
    verifySignedBytes,
} from "./signing.verify";

export type RevocationStatus =
    /** The issuer says the certificate is not revoked. */
    | { status: "good"; checkedAt: Date }
    | { status: "revoked"; revokedAt: Date }
    | {
          status: "unknown";
          reason:
              /** The certificate names neither an OCSP responder nor a CRL. */
              | "no_responder"
              /** The issuer's certificate is not at hand. */
              | "no_issuer"
              | "unreachable"
              /** The answer is unreadable, unsigned by the issuer, or about another certificate. */
              | "bad_response"
              /** The responder does not know the certificate. */
              | "not_known"
              /**
               * The certificate has expired and the issuer does not say it
               * still keeps revocations of certificates that expired then.
               */
              | "after_expiry";
      };

/** Posts an OCSP request and returns the raw response. */
export type OcspFetch = (url: string, request: Buffer) => Promise<Buffer>;
/** Downloads a certificate revocation list. */
export type CrlFetch = (url: string) => Promise<Buffer>;

export type RevocationNetwork = { fetchOcsp: OcspFetch; fetchCrl: CrlFetch };

const TAG_INTEGER = 0x02;
const TAG_SEQUENCE = 0x30;
const OID_SHA1 = "1.3.14.3.2.26";
const OID_BASIC_RESPONSE = "1.3.6.1.5.5.7.48.1.1";
const OID_OCSP_SIGNING = "1.3.6.1.5.5.7.3.9";
const OID_ARCHIVE_CUTOFF = "1.3.6.1.5.5.7.48.1.6";
const OID_EXPIRED_CERTS_ON_CRL = "2.5.29.60";

function tbsFields(certificate: X509Certificate): DerNode[] {
    const tbs = children(children(readNode(certificate.raw).value)[0].value);
    // An explicit version shifts every later field by one.
    return tbs[0].tag === 0xa0 ? tbs.slice(1) : tbs;
}

/** The OCSP request for one certificate. */
export function ocspRequest(
    certificate: X509Certificate,
    issuer: X509Certificate,
): Buffer {
    const [serial, , issuerName] = tbsFields(certificate);
    const issuerKey = children(tbsFields(issuer)[5].value)[1];
    const sha1 = (bytes: Uint8Array) => createHash("sha1").update(bytes).digest();
    const certId = sequence(
        sequence(oid(OID_SHA1), derNull),
        octetString(sha1(issuerName.raw)),
        // The key bits, without the BIT STRING's count of unused bits.
        octetString(sha1(issuerKey.value.subarray(1))),
        serial.raw,
    );
    return sequence(sequence(sequence(sequence(certId))));
}

function generalizedTime(node: DerNode | undefined): Date | null {
    return node?.tag === 0x18 ? readTime(node) : null;
}

/** The time an extension holds, from an explicitly tagged list of extensions. */
function extensionTime(wrapper: DerNode | undefined, wanted: string): Date | null {
    if (!wrapper) return null;
    for (const extension of children(children(wrapper.value)[0].value)) {
        const parts = children(extension.value);
        if (decodeOid(parts[0].value) !== wanted) continue;
        return readTime(readNode(parts[parts.length - 1].value));
    }
    return null;
}

/**
 * Whether "not revoked", stated at `statedAt`, tells anything about
 * `certificate`. Issuers drop expired certificates from what they publish,
 * so past the expiry it does only when the issuer says since when it keeps
 * them (`keptSince`: OCSP's archive cutoff, a list's ExpiredCertsOnCRL).
 */
function coversCertificate(
    certificate: X509Certificate,
    statedAt: Date,
    keptSince: Date | null,
): boolean {
    const notAfter = new Date(certificate.validTo).getTime();
    if (statedAt.getTime() <= notAfter) return true;
    return keptSince !== null && keptSince.getTime() <= notAfter;
}

/** An answer without an expiry of its own is good for this long. */
const MAX_ANSWER_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Reads an OCSP response for `certificate` and checks who signed it. An
 * answer that vouches for the certificate must also be current at `now`:
 * responders are asked over plain HTTP, where an old "good" could be played
 * back for a certificate revoked since.
 */
export function readOcspResponse(
    response: Uint8Array,
    certificate: X509Certificate,
    issuer: X509Certificate,
    now: Date = new Date(),
): RevocationStatus {
    const bad: RevocationStatus = { status: "unknown", reason: "bad_response" };
    try {
        const outer = children(readNode(response).value);
        // 0 successful; anything else is the responder declining.
        if (outer[0].value.length !== 1 || outer[0].value[0] !== 0 || !outer[1])
            return bad;
        const bytes = children(readNode(outer[1].value).value);
        if (decodeOid(bytes[0].value) !== OID_BASIC_RESPONSE) return bad;
        const basic = children(readNode(bytes[1].value).value);
        const [tbs, algorithm, signature] = basic;
        const [algorithmOid, parameters] = children(algorithm.value);

        const responders = [issuer];
        const carried = basic.find((node) => node.tag === 0xa0);
        if (carried) {
            for (const node of children(readNode(carried.value).value)) {
                try {
                    const candidate = new X509Certificate(node.raw);
                    // A delegated responder must be issued by the same
                    // authority and marked for OCSP signing.
                    if (
                        isIssuedBy(candidate, issuer) &&
                        (candidate.keyUsage ?? []).includes(OID_OCSP_SIGNING)
                    )
                        responders.push(candidate);
                } catch {
                    // Not a certificate this can read.
                }
            }
        }
        const signed = responders.some(
            (responder) =>
                verifySignedBytes(
                    decodeOid(algorithmOid.value),
                    parameters ?? null,
                    null,
                    tbs.raw,
                    responder.publicKey,
                    signature.value.subarray(1),
                ) === true,
        );
        if (!signed) return bad;

        const data = children(tbs.value).filter((node) => node.tag !== 0xa0);
        // responderID, producedAt, responses.
        const producedAt = generalizedTime(data[1]);
        const wanted = tbsFields(certificate)[0];
        for (const single of children(data[2].value)) {
            const [certId, status, thisUpdate, ...rest] = children(single.value);
            const serial = children(certId.value)[3];
            if (!serial.value.equals(wanted.value)) continue;
            if (status.tag === 0x80) {
                const checkedAt = generalizedTime(thisUpdate) ?? producedAt;
                if (!checkedAt) return bad;
                const explicitEnd = rest.find((node) => node.tag === 0xa0);
                const nextUpdate = explicitEnd
                    ? generalizedTime(children(explicitEnd.value)[0])
                    : null;
                const goodUntil =
                    nextUpdate?.getTime() ?? checkedAt.getTime() + MAX_ANSWER_AGE_MS;
                if (goodUntil < now.getTime()) return bad;
                const keptSince =
                    extensionTime(
                        rest.find((node) => node.tag === 0xa1),
                        OID_ARCHIVE_CUTOFF,
                    ) ?? extensionTime(data[3], OID_ARCHIVE_CUTOFF);
                return coversCertificate(certificate, checkedAt, keptSince)
                    ? { status: "good", checkedAt }
                    : { status: "unknown", reason: "after_expiry" };
            }
            if (status.tag === 0xa1) {
                const revokedAt = generalizedTime(children(status.value)[0]);
                return revokedAt ? { status: "revoked", revokedAt } : bad;
            }
            return { status: "unknown", reason: "not_known" };
        }
        return bad;
    } catch (error) {
        if (error instanceof DerParseError || error instanceof TypeError) return bad;
        throw error;
    }
}

/**
 * Looks `certificate` up in a revocation list of its issuer. The list must
 * carry the issuer's name and signature and still be current at `now`.
 */
export function readCrl(
    crl: Uint8Array,
    certificate: X509Certificate,
    issuer: X509Certificate,
    now: Date = new Date(),
): RevocationStatus {
    const bad: RevocationStatus = { status: "unknown", reason: "bad_response" };
    try {
        let bytes = Buffer.from(crl);
        const text = bytes.subarray(0, 40).toString("latin1");
        if (text.includes("-----BEGIN")) {
            bytes = Buffer.from(
                bytes
                    .toString("latin1")
                    .replace(/-----[A-Z0-9 ]+-----/g, "")
                    .replace(/\s+/g, ""),
                "base64",
            );
        }
        const [tbs, algorithm, signature] = children(readNode(bytes).value);
        const [algorithmOid, parameters] = children(algorithm.value);
        const fields = children(tbs.value);
        // version is optional; the signature algorithm follows it.
        const at = fields[0].tag === TAG_INTEGER ? 1 : 0;
        const issuerName = fields[at + 1];
        const thisUpdate = readTime(fields[at + 2]);
        const nextUpdate = readTime(fields[at + 3]);
        const revoked = fields
            .slice(at + 3)
            .find((node) => node.tag === TAG_SEQUENCE);

        const [serial, , expectedIssuer] = tbsFields(certificate);
        if (!issuerName.raw.equals(expectedIssuer.raw)) return bad;
        if (
            verifySignedBytes(
                decodeOid(algorithmOid.value),
                parameters ?? null,
                null,
                tbs.raw,
                issuer.publicKey,
                signature.value.subarray(1),
            ) !== true
        )
            return bad;
        if (!thisUpdate) return bad;
        // A list past its next update no longer says what is revoked today.
        const currentUntil =
            nextUpdate?.getTime() ?? thisUpdate.getTime() + MAX_ANSWER_AGE_MS;
        if (currentUntil < now.getTime()) return bad;

        if (revoked) {
            for (const entry of children(revoked.value)) {
                const [entrySerial, date] = children(entry.value);
                if (!entrySerial.value.equals(serial.value)) continue;
                const revokedAt = readTime(date);
                return revokedAt ? { status: "revoked", revokedAt } : bad;
            }
        }
        const keptSince = extensionTime(
            fields.find((node) => node.tag === 0xa0),
            OID_EXPIRED_CERTS_ON_CRL,
        );
        return coversCertificate(certificate, thisUpdate, keptSince)
            ? { status: "good", checkedAt: thisUpdate }
            : { status: "unknown", reason: "after_expiry" };
    } catch (error) {
        if (error instanceof DerParseError || error instanceof TypeError) return bad;
        throw error;
    }
}

const KEEP_ANSWER_MS = 60 * 60 * 1000;
const KEEP_FAILURE_MS = 5 * 60 * 1000;
const answers = new Map<string, { status: RevocationStatus; at: number }>();

/** Forgets earlier answers, so a test starts from nothing. */
export function resetRevocationCache(): void {
    answers.clear();
}

/**
 * The revocation status of `certificate`: the answer of the OCSP responder
 * it names, else what the revocation list it points at says. `issuer` is the
 * certificate of the authority that issued it.
 */
export async function checkRevocation(
    certificate: X509Certificate,
    issuer: X509Certificate | null,
    network: RevocationNetwork,
): Promise<RevocationStatus> {
    if (!issuer) return { status: "unknown", reason: "no_issuer" };
    const { ocspUrls, crlUrls } = certificateFacts(certificate);
    if (ocspUrls.length === 0 && crlUrls.length === 0)
        return { status: "unknown", reason: "no_responder" };

    const key = certificate.fingerprint256;
    const held = answers.get(key);
    if (held) {
        const keep = held.status.status === "unknown" ? KEEP_FAILURE_MS : KEEP_ANSWER_MS;
        if (Date.now() - held.at < keep) return held.status;
    }

    let status: RevocationStatus = { status: "unknown", reason: "unreachable" };
    try {
        const request = ocspUrls.length > 0 ? ocspRequest(certificate, issuer) : null;
        for (const url of request ? ocspUrls : []) {
            let response: Buffer;
            try {
                response = await network.fetchOcsp(url, request as Buffer);
            } catch {
                continue;
            }
            status = readOcspResponse(response, certificate, issuer);
            if (status.status !== "unknown") break;
        }
        // The list is the fallback: larger, but every authority publishes one.
        for (const url of status.status === "unknown" ? crlUrls : []) {
            let list: Buffer;
            try {
                list = await network.fetchCrl(url);
            } catch {
                continue;
            }
            const fromList = readCrl(list, certificate, issuer);
            // A list that answers wins; one that cannot be read replaces only
            // "nobody answered", so the more telling failure is kept.
            if (
                fromList.status !== "unknown" ||
                (status.status === "unknown" && status.reason === "unreachable")
            )
                status = fromList;
            if (status.status !== "unknown") break;
        }
    } catch (error) {
        if (!(error instanceof DerParseError)) throw error;
        status = { status: "unknown", reason: "bad_response" };
    }
    answers.set(key, { status, at: Date.now() });
    return status;
}
