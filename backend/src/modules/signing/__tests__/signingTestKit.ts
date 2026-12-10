// Test fixtures for the signing module: throwaway keys and certificates, a
// PKCS#12 file, a stand-in timestamp authority, and an independent check of
// the signatures a PDF carries (node:crypto over the bytes in the file).

import {
    X509Certificate,
    createHash,
    generateKeyPairSync,
    sign,
    verify,
    type KeyObject,
} from "node:crypto";
import forge from "node-forge";
import { PDFDocument, StandardFonts, degrees } from "@cantoo/pdf-lib";
import {
    TAG,
    children,
    contextConstructed,
    decodeOid,
    der,
    derNull,
    derTrue,
    octetString,
    oid,
    readNode,
    sequence,
    setOf,
    smallInteger,
    unsignedInteger,
} from "../signing.der";
import type { SigningIdentity } from "../signing.pkcs12";
import type { TimestampFetch } from "../signing.tsa";

export type KeyKind = "rsa" | "ec";

export function makeKeyPair(kind: KeyKind) {
    return kind === "rsa"
        ? generateKeyPairSync("rsa", { modulusLength: 2048 })
        : generateKeyPairSync("ec", { namedCurve: "prime256v1" });
}

function name(commonName: string, organization?: string): Buffer {
    const rdn = (type: string, value: string) =>
        setOf(sequence(oid(type), der(0x0c, Buffer.from(value, "utf8"))));
    return sequence(
        ...(organization ? [rdn("2.5.4.10", organization)] : []),
        rdn("2.5.4.3", commonName),
    );
}

function utcTime(date: Date): Buffer {
    const text = date.toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z";
    return der(0x17, Buffer.from(text, "latin1"));
}

let serialCounter = 1000;

export function makeCertificate(options: {
    subject: string;
    organization?: string;
    issuer: string;
    publicKey: KeyObject;
    signerKey: KeyObject;
    qualified?: boolean;
    /** With `qualified`: leave out the statement that the key is in a qualified device. */
    noQscd?: boolean;
    /** With `qualified`: what the certificate is for, e.g. "esign" or "eseal". */
    qcTypes?: ("esign" | "eseal" | "web")[];
    /** A certification authority's certificate. */
    ca?: boolean;
    extendedKeyUsage?: string[];
    /** The OCSP responder the certificate names. */
    ocspUrl?: string;
    /** Where the issuer publishes its list of revoked certificates. */
    crlUrl?: string;
    notBefore?: Date;
    notAfter?: Date;
}): Buffer {
    const isEc = options.signerKey.asymmetricKeyType === "ec";
    const algorithm = isEc
        ? sequence(oid("1.2.840.10045.4.3.2"))
        : sequence(oid("1.2.840.113549.1.1.11"), derNull);
    serialCounter += 1;
    const qcTypeOids = { esign: "1", eseal: "2", web: "3" };
    const qcStatements = sequence(
        oid("1.3.6.1.5.5.7.1.3"),
        octetString(
            sequence(
                sequence(oid("0.4.0.1862.1.1")),
                ...(options.noQscd ? [] : [sequence(oid("0.4.0.1862.1.4"))]),
                ...(options.qcTypes
                    ? [
                          sequence(
                              oid("0.4.0.1862.1.6"),
                              sequence(
                                  ...options.qcTypes.map((type) =>
                                      oid(`0.4.0.1862.1.6.${qcTypeOids[type]}`),
                                  ),
                              ),
                          ),
                      ]
                    : []),
            ),
        ),
    );
    const extensions = [
        ...(options.ca
            ? [
                  sequence(
                      oid("2.5.29.19"),
                      derTrue,
                      octetString(sequence(derTrue)),
                  ),
              ]
            : []),
        ...(options.extendedKeyUsage
            ? [
                  sequence(
                      oid("2.5.29.37"),
                      octetString(sequence(...options.extendedKeyUsage.map(oid))),
                  ),
              ]
            : []),
        ...(options.ocspUrl
            ? [
                  sequence(
                      oid("1.3.6.1.5.5.7.1.1"),
                      octetString(
                          sequence(
                              sequence(
                                  oid("1.3.6.1.5.5.7.48.1"),
                                  der(0x86, Buffer.from(options.ocspUrl, "latin1")),
                              ),
                          ),
                      ),
                  ),
              ]
            : []),
        ...(options.crlUrl
            ? [
                  sequence(
                      oid("2.5.29.31"),
                      octetString(
                          sequence(
                              sequence(
                                  contextConstructed(
                                      0,
                                      contextConstructed(
                                          0,
                                          der(0x86, Buffer.from(options.crlUrl, "latin1")),
                                      ),
                                  ),
                              ),
                          ),
                      ),
                  ),
              ]
            : []),
        ...(options.qualified ? [qcStatements] : []),
    ];
    const tbs = sequence(
        contextConstructed(0, smallInteger(2)),
        unsignedInteger(Buffer.from([serialCounter >> 8, serialCounter & 0xff])),
        algorithm,
        name(options.issuer),
        sequence(
            utcTime(options.notBefore ?? new Date(Date.now() - 86_400_000)),
            utcTime(options.notAfter ?? new Date(Date.now() + 365 * 86_400_000)),
        ),
        name(options.subject, options.organization),
        options.publicKey.export({ type: "spki", format: "der" }),
        ...(extensions.length > 0
            ? [contextConstructed(3, sequence(...extensions))]
            : []),
    );
    const signature = sign(
        "sha256",
        tbs,
        isEc ? { key: options.signerKey, dsaEncoding: "der" } : options.signerKey,
    );
    return sequence(
        tbs,
        algorithm,
        der(TAG.BIT_STRING, Buffer.from([0]), signature),
    );
}

export type TestIdentity = SigningIdentity & { ca: Buffer };

/** A signer certificate issued by a throwaway CA. */
export function makeIdentity(
    kind: KeyKind,
    options: {
        subject?: string;
        organization?: string;
        qualified?: boolean;
        notAfter?: Date;
    } = {},
): TestIdentity {
    const caKeys = makeKeyPair("rsa");
    const ca = makeCertificate({
        subject: "Test Qualified CA",
        issuer: "Test Qualified CA",
        publicKey: caKeys.publicKey,
        signerKey: caKeys.privateKey,
    });
    const keys = makeKeyPair(kind);
    const certificate = makeCertificate({
        subject: options.subject ?? "Mgr. Jiří Žluťoučký",
        organization: options.organization,
        issuer: "Test Qualified CA",
        publicKey: keys.publicKey,
        signerKey: caKeys.privateKey,
        qualified: options.qualified,
        notAfter: options.notAfter,
    });
    return { privateKey: keys.privateKey, certificate, chain: [ca], ca };
}

/**
 * A PKCS#12 file holding an RSA identity, as a browser or Windows exports it.
 * `undefined` protects it with no password bytes at all, as some programs do
 * for a file exported without a password; `""` with the empty string.
 */
export function makePkcs12(
    identity: TestIdentity,
    password: string | undefined,
    algorithm: "3des" | "aes256" = "aes256",
): Buffer {
    const key = forge.pki.privateKeyFromPem(
        identity.privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    );
    const certs = [identity.certificate, ...identity.chain].map((certificate) =>
        forge.pki.certificateFromAsn1(
            forge.asn1.fromDer(
                forge.util.createBuffer(certificate.toString("binary")),
            ),
        ),
    );
    const asn1 = forge.pkcs12.toPkcs12Asn1(key, certs, password as string, { algorithm });
    return Buffer.from(forge.asn1.toDer(asn1).getBytes(), "binary");
}

export async function makePdf(
    options: { objectStreams?: boolean; pages?: number; rotation?: number } = {},
): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < (options.pages ?? 2); i += 1) {
        const page = doc.addPage([595, 842]);
        page.drawText(`Page ${i + 1}`, { x: 60, y: 760, size: 18, font });
        if (options.rotation) page.setRotation(degrees(options.rotation));
    }
    return doc.save({ useObjectStreams: options.objectStreams ?? true });
}

// ---------------------------------------------------------------------------
// A stand-in RFC 3161 authority
// ---------------------------------------------------------------------------

const OID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_TST_INFO = "1.2.840.113549.1.9.16.1.4";

export type FakeAuthority = {
    fetch: TimestampFetch;
    requests: { url: string; headers: Record<string, string> }[];
};

export function fakeAuthority(
    options: {
        time?: Date;
        httpStatus?: number;
        pkiStatus?: number;
        /** The free text an authority sends with a refusal. */
        statusText?: string;
        /** Answer for a different digest than the one asked. */
        wrongImprint?: boolean;
        wrongNonce?: boolean;
        garbage?: boolean;
    } = {},
): FakeAuthority {
    const requests: FakeAuthority["requests"] = [];
    const fetch: TimestampFetch = async (url, init) => {
        requests.push({ url, headers: init.headers });
        const reply = (body: Buffer, status = options.httpStatus ?? 200) => ({
            status,
            arrayBuffer: async () =>
                body.buffer.slice(
                    body.byteOffset,
                    body.byteOffset + body.byteLength,
                ) as ArrayBuffer,
        });
        if (options.httpStatus && options.httpStatus >= 300)
            return reply(Buffer.from("denied"));
        if (options.garbage) return reply(Buffer.from("<html>not a token</html>"));
        const [, imprint, nonce] = children(readNode(init.body).value);
        const [algorithm, digest] = children(imprint.value);
        const time = (options.time ?? new Date())
            .toISOString()
            .replace(/[-:T]/g, "")
            .slice(0, 14);
        const tstInfo = sequence(
            smallInteger(1),
            oid("1.2.3.4.1"),
            sequence(
                algorithm.raw,
                octetString(
                    options.wrongImprint
                        ? createHash("sha256").update("other").digest()
                        : digest.value,
                ),
            ),
            smallInteger(7),
            der(0x18, Buffer.from(`${time}Z`, "latin1")),
            options.wrongNonce ? smallInteger(1) : nonce.raw,
        );
        const token = sequence(
            oid(OID_SIGNED_DATA),
            contextConstructed(
                0,
                sequence(
                    smallInteger(3),
                    setOf(algorithm.raw),
                    sequence(
                        oid(OID_TST_INFO),
                        contextConstructed(0, octetString(tstInfo)),
                    ),
                    setOf(),
                ),
            ),
        );
        const status = options.statusText
            ? sequence(
                  smallInteger(options.pkiStatus ?? 0),
                  sequence(der(0x0c, Buffer.from(options.statusText, "utf8"))),
              )
            : sequence(smallInteger(options.pkiStatus ?? 0));
        return reply(
            (options.pkiStatus ?? 0) > 1 ? sequence(status) : sequence(status, token),
        );
    };
    return { fetch, requests };
}

// ---------------------------------------------------------------------------
// Checking what a PDF carries
// ---------------------------------------------------------------------------

export type EmbeddedSignature = {
    kind: "signature" | "timestamp";
    /** The bytes the signature covers end here. */
    coveredLength: number;
    /** The content digest in the signature equals the digest of the file. */
    digestMatches: boolean;
    /** The signature value verifies under the embedded signer certificate. */
    signatureValid: boolean;
    signerSubject: string | null;
    hasSigningCertificateV2: boolean;
    hasSignatureTimestamp: boolean;
    certificateCount: number;
};

function trimDer(padded: Buffer): Buffer {
    return Buffer.from(readNode(padded).raw);
}

function checkSignedData(cms: Buffer, content: Buffer): Omit<EmbeddedSignature, "kind" | "coveredLength"> {
    const signedData = children(readNode(children(readNode(cms).value)[1].value).value);
    const certificates = children(
        signedData.find((node) => node.tag === 0xa0)!.value,
    ).map((node) => new X509Certificate(node.raw));
    const signerInfo = children(
        children(signedData[signedData.length - 1].value)[0].value,
    );
    const serial = BigInt(`0x${children(signerInfo[1].value)[1].value.toString("hex")}`);
    const signer = certificates.find(
        (certificate) => BigInt(`0x${certificate.serialNumber}`) === serial,
    )!;
    const digestOid = decodeOid(children(signerInfo[2].value)[0].value);
    const digest = { "2.16.840.1.101.3.4.2.1": "sha256", "2.16.840.1.101.3.4.2.2": "sha384", "2.16.840.1.101.3.4.2.3": "sha512" }[digestOid]!;
    const signedAttributes = signerInfo[3];
    const attributes = children(signedAttributes.value).map((attribute) => {
        const [type, values] = children(attribute.value);
        return { type: decodeOid(type.value), value: children(values.value)[0] };
    });
    const messageDigest = attributes.find((a) => a.type === "1.2.840.113549.1.9.4")!;
    const signatureValue = signerInfo[5].value;
    const isEc = signer.publicKey.asymmetricKeyType === "ec";
    return {
        digestMatches: messageDigest.value.value.equals(
            createHash(digest).update(content).digest(),
        ),
        signatureValid: verify(
            digest,
            der(TAG.SET, signedAttributes.value),
            isEc ? { key: signer.publicKey, dsaEncoding: "der" } : signer.publicKey,
            signatureValue,
        ),
        signerSubject: /^CN=(.*)$/m.exec(signer.subject)?.[1] ?? null,
        hasSigningCertificateV2: attributes.some(
            (a) => a.type === "1.2.840.113549.1.9.16.2.47",
        ),
        hasSignatureTimestamp: signerInfo.some((node) => node.tag === 0xa1),
        certificateCount: certificates.length,
    };
}

/** Every signature dictionary in the file, checked against the file's bytes. */
export function embeddedSignatures(pdf: Uint8Array): EmbeddedSignature[] {
    const buffer = Buffer.from(pdf);
    const text = buffer.toString("latin1");
    const found: EmbeddedSignature[] = [];
    for (const match of text.matchAll(
        /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g,
    )) {
        const [a, b, c, d] = match.slice(1).map(Number);
        const content = Buffer.concat([
            buffer.subarray(a, a + b),
            buffer.subarray(c, c + d),
        ]);
        const cms = trimDer(
            Buffer.from(buffer.subarray(a + b + 1, c - 1).toString("latin1"), "hex"),
        );
        const around = text.slice(Math.max(0, match.index - 200), match.index);
        if (around.includes("ETSI.RFC3161")) {
            const signedData = children(readNode(children(readNode(cms).value)[1].value).value);
            const tstInfo = children(
                readNode(readNode(children(signedData[2].value)[1].value).value).value,
            );
            const imprint = children(tstInfo[2].value)[1].value;
            found.push({
                kind: "timestamp",
                coveredLength: c + d,
                digestMatches: imprint.equals(
                    createHash("sha256").update(content).digest(),
                ),
                signatureValid: true,
                signerSubject: null,
                hasSigningCertificateV2: false,
                hasSignatureTimestamp: false,
                certificateCount: 0,
            });
        } else {
            found.push({
                kind: "signature",
                coveredLength: c + d,
                ...checkSignedData(cms, content),
            });
        }
    }
    return found;
}
