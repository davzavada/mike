// Builds the CMS SignedData a PAdES signature carries in /Contents
// (ETSI EN 319 142-1, baseline profile): a detached signature whose signed
// attributes bind the content digest and the signer's certificate
// (signing-certificate-v2), with an optional RFC 3161 signature timestamp as
// an unsigned attribute.

import { createHash, sign as cryptoSign, type KeyObject } from "node:crypto";
import {
    TAG,
    children,
    contextConstructed,
    der,
    derNull,
    octetString,
    oid,
    readNode,
    sequence,
    setOf,
    smallInteger,
    sortedForSet,
} from "./signing.der";
import type { SigningIdentity } from "./signing.pkcs12";

export type DigestName = "sha256" | "sha384" | "sha512";

const DIGEST_OIDS: Record<DigestName, string> = {
    sha256: "2.16.840.1.101.3.4.2.1",
    sha384: "2.16.840.1.101.3.4.2.2",
    sha512: "2.16.840.1.101.3.4.2.3",
};
const RSA_SIGNATURE_OIDS: Record<DigestName, string> = {
    sha256: "1.2.840.113549.1.1.11",
    sha384: "1.2.840.113549.1.1.12",
    sha512: "1.2.840.113549.1.1.13",
};
const ECDSA_SIGNATURE_OIDS: Record<DigestName, string> = {
    sha256: "1.2.840.10045.4.3.2",
    sha384: "1.2.840.10045.4.3.3",
    sha512: "1.2.840.10045.4.3.4",
};

const OID_DATA = "1.2.840.113549.1.7.1";
const OID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_CONTENT_TYPE = "1.2.840.113549.1.9.3";
const OID_MESSAGE_DIGEST = "1.2.840.113549.1.9.4";
const OID_SIGNING_CERTIFICATE_V2 = "1.2.840.113549.1.9.16.2.47";
const OID_SIGNATURE_TIMESTAMP = "1.2.840.113549.1.9.16.2.14";

export function digestAlgorithmIdentifier(digest: DigestName): Buffer {
    return sequence(oid(DIGEST_OIDS[digest]), derNull);
}

export function digestNameForOid(dotted: string): DigestName | null {
    const match = (Object.keys(DIGEST_OIDS) as DigestName[]).find(
        (name) => DIGEST_OIDS[name] === dotted,
    );
    return match ?? null;
}

/** The digest a key signs with: SHA-256, or a longer one for larger EC curves. */
export function digestForKey(key: KeyObject): DigestName {
    if (key.asymmetricKeyType !== "ec") return "sha256";
    const curve = key.asymmetricKeyDetails?.namedCurve ?? "";
    if (curve === "secp384r1") return "sha384";
    if (curve === "secp521r1") return "sha512";
    return "sha256";
}

function attribute(type: string, value: Uint8Array): Buffer {
    return sequence(oid(type), setOf(value));
}

/** issuer Name and serialNumber INTEGER, as they are encoded in the certificate. */
function issuerAndSerial(certificate: Buffer): Buffer {
    const tbs = children(readNode(certificate).value)[0];
    const fields = children(tbs.value);
    // version is [0] EXPLICIT and optional (absent means v1).
    const first = fields[0].tag === 0xa0 ? 1 : 0;
    const serial = fields[first];
    const issuer = fields[first + 2];
    return sequence(issuer.raw, serial.raw);
}

export type SignedDataParts = {
    /** The digest of the signed content (the PDF byte ranges). */
    contentDigest: Buffer;
    digest: DigestName;
    identity: SigningIdentity;
};

export type PendingSignedData = {
    /** The raw signature value: what a signature timestamp covers. */
    signatureValue: Buffer;
    /** Assembles the ContentInfo, with the timestamp token when there is one. */
    finish(timestampToken?: Buffer | null): Buffer;
};

export function signDetached(parts: SignedDataParts): PendingSignedData {
    const { contentDigest, digest, identity } = parts;
    const key = identity.privateKey;
    const isEc = key.asymmetricKeyType === "ec";

    const certificateHash = createHash("sha256")
        .update(identity.certificate)
        .digest();
    // ESSCertIDv2 with the default hash algorithm (SHA-256) left out, as DER
    // requires for a DEFAULT value.
    const signingCertificate = sequence(
        sequence(sequence(octetString(certificateHash))),
    );
    const signedAttributes = sortedForSet([
        attribute(OID_CONTENT_TYPE, oid(OID_DATA)),
        attribute(OID_MESSAGE_DIGEST, octetString(contentDigest)),
        attribute(OID_SIGNING_CERTIFICATE_V2, signingCertificate),
    ]);

    // The signature covers the attributes as an explicit SET OF; inside the
    // SignerInfo the same bytes sit under an IMPLICIT [0] tag.
    const signatureValue = cryptoSign(
        digest,
        der(TAG.SET, ...signedAttributes),
        isEc ? { key, dsaEncoding: "der" } : key,
    );
    const signatureAlgorithm = isEc
        ? sequence(oid(ECDSA_SIGNATURE_OIDS[digest]))
        : sequence(oid(RSA_SIGNATURE_OIDS[digest]), derNull);

    return {
        signatureValue,
        finish(timestampToken) {
            const signerInfo = sequence(
                smallInteger(1),
                issuerAndSerial(identity.certificate),
                digestAlgorithmIdentifier(digest),
                contextConstructed(0, ...signedAttributes),
                signatureAlgorithm,
                octetString(signatureValue),
                ...(timestampToken
                    ? [
                          contextConstructed(
                              1,
                              attribute(OID_SIGNATURE_TIMESTAMP, timestampToken),
                          ),
                      ]
                    : []),
            );
            const signedData = sequence(
                smallInteger(1),
                setOf(digestAlgorithmIdentifier(digest)),
                sequence(oid(OID_DATA)),
                contextConstructed(0, identity.certificate, ...identity.chain),
                setOf(signerInfo),
            );
            return sequence(
                oid(OID_SIGNED_DATA),
                contextConstructed(0, signedData),
            );
        },
    };
}
