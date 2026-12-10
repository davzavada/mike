// Asks the authority that issued a certificate whether it has revoked it
// (OCSP, RFC 6960), and checks that the answer is signed by that authority
// or by a responder it delegated.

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
import { certificateFacts, isIssuedBy, verifySignedBytes } from "./signing.verify";

export type RevocationStatus =
    /** The issuer says the certificate is not revoked. */
    | { status: "good"; checkedAt: Date }
    | { status: "revoked"; revokedAt: Date }
    | {
          status: "unknown";
          reason:
              /** The certificate names no OCSP responder. */
              | "no_responder"
              /** The issuer's certificate is not at hand. */
              | "no_issuer"
              | "unreachable"
              /** The answer is unreadable, unsigned by the issuer, or about another certificate. */
              | "bad_response"
              /** The responder does not know the certificate. */
              | "not_known";
      };

/** Posts an OCSP request and returns the raw response. */
export type OcspFetch = (url: string, request: Buffer) => Promise<Buffer>;

const OID_SHA1 = "1.3.14.3.2.26";
const OID_BASIC_RESPONSE = "1.3.6.1.5.5.7.48.1.1";
const OID_OCSP_SIGNING = "1.3.6.1.5.5.7.3.9";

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
    if (!node || node.tag !== 0x18) return null;
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.\d+)?Z$/.exec(
        node.value.toString("latin1"),
    );
    if (!match) return null;
    const [, year, month, day, hour, minute, second] = match.map(Number);
    return new Date(Date.UTC(year, month - 1, day, hour, minute, second));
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
                return goodUntil < now.getTime() ? bad : { status: "good", checkedAt };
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

const KEEP_ANSWER_MS = 60 * 60 * 1000;
const KEEP_FAILURE_MS = 5 * 60 * 1000;
const answers = new Map<string, { status: RevocationStatus; at: number }>();

/** Forgets earlier answers, so a test starts from nothing. */
export function resetRevocationCache(): void {
    answers.clear();
}

/**
 * The revocation status of `certificate`, asked of the responder it names.
 * `issuer` is the certificate of the authority that issued it.
 */
export async function checkRevocation(
    certificate: X509Certificate,
    issuer: X509Certificate | null,
    fetchOcsp: OcspFetch,
): Promise<RevocationStatus> {
    if (!issuer) return { status: "unknown", reason: "no_issuer" };
    const urls = certificateFacts(certificate).ocspUrls;
    if (urls.length === 0) return { status: "unknown", reason: "no_responder" };

    const key = certificate.fingerprint256;
    const held = answers.get(key);
    if (held) {
        const keep = held.status.status === "unknown" ? KEEP_FAILURE_MS : KEEP_ANSWER_MS;
        if (Date.now() - held.at < keep) return held.status;
    }

    let status: RevocationStatus = { status: "unknown", reason: "unreachable" };
    try {
        const request = ocspRequest(certificate, issuer);
        for (const url of urls) {
            let response: Buffer;
            try {
                response = await fetchOcsp(url, request);
            } catch {
                continue;
            }
            status = readOcspResponse(response, certificate, issuer);
            if (status.status !== "unknown") break;
        }
    } catch (error) {
        if (!(error instanceof DerParseError)) throw error;
        status = { status: "unknown", reason: "bad_response" };
    }
    answers.set(key, { status, at: Date.now() });
    return status;
}
