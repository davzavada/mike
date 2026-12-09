// Opens a PKCS#12 file (.p12 / .pfx): the private key, its certificate and
// the issuer chain that travels with it.
//
// node-forge only decrypts the container (it knows the legacy 3DES / RC2
// schemes Windows and older OpenSSL exports use as well as PBES2). The key
// goes straight into node:crypto, which does the signing, so RSA and EC keys
// both work even though forge itself cannot use an EC key.

import {
    X509Certificate,
    createPrivateKey,
    type KeyObject,
} from "node:crypto";
import forge from "node-forge";
import { DerParseError, children, decodeOid, readNode } from "./signing.der";

export type SigningIdentity = {
    privateKey: KeyObject;
    /** The signer's certificate, DER. */
    certificate: Buffer;
    /** The other certificates from the file, signer's issuer first. */
    chain: Buffer[];
};

export type CertificateSummary = {
    subject_name: string;
    subject_organization: string | null;
    issuer_name: string;
    serial_number: string;
    not_before: string;
    not_after: string;
    fingerprint_sha256: string;
    key_algorithm: string;
    /** The certificate declares itself an EU qualified certificate (QcCompliance). */
    qualified: boolean;
    /** The key lives on a qualified signature creation device (QcSSCD). */
    qscd: boolean;
};

export type Pkcs12Failure =
    | "wrong_password"
    | "invalid_file"
    | "no_private_key"
    | "no_certificate"
    | "unsupported_key";

export class Pkcs12Error extends Error {
    constructor(
        readonly reason: Pkcs12Failure,
        options?: { cause?: unknown },
    ) {
        super(`PKCS#12 could not be opened: ${reason}`, options);
        this.name = "Pkcs12Error";
    }
}

const OID_QC_STATEMENTS = "1.3.6.1.5.5.7.1.3";
const OID_QC_COMPLIANCE = "0.4.0.1862.1.1";
const OID_QC_SSCD = "0.4.0.1862.1.4";

function forgeDer(asn1: forge.asn1.Asn1): Buffer {
    return Buffer.from(forge.asn1.toDer(asn1).getBytes(), "binary");
}

function privateKeyFromBag(bag: forge.pkcs12.Bag): KeyObject | null {
    // An RSA key arrives decoded; any other key type is left as the raw
    // PrivateKeyInfo, which node:crypto reads directly.
    const info = bag.key
        ? forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(bag.key))
        : bag.asn1;
    if (!info) return null;
    try {
        return createPrivateKey({
            key: forgeDer(info),
            format: "der",
            type: "pkcs8",
        });
    } catch (cause) {
        throw new Pkcs12Error("unsupported_key", { cause });
    }
}

function certificateFromBag(bag: forge.pkcs12.Bag): Buffer | null {
    // forge keeps the original TBSCertificate, so re-serializing a decoded
    // certificate gives back the signed bytes.
    const asn1 = bag.cert ? forge.pki.certificateToAsn1(bag.cert) : bag.asn1;
    return asn1 ? forgeDer(asn1) : null;
}

/**
 * Decodes the container. A file exported without a password is protected
 * either with the empty string or with no password bytes at all, depending on
 * the program that wrote it, so an empty password tries both.
 */
function decodeContainer(file: Uint8Array, password: string): forge.pkcs12.Pkcs12Pfx {
    const attempts: (string | undefined)[] = password === "" ? ["", undefined] : [password];
    let failure: Pkcs12Error | null = null;
    for (const attempt of attempts) {
        try {
            const asn1 = forge.asn1.fromDer(
                forge.util.createBuffer(Buffer.from(file).toString("binary")),
            );
            return forge.pkcs12.pkcs12FromAsn1(asn1, false, attempt);
        } catch (cause) {
            const message = cause instanceof Error ? cause.message : "";
            failure = new Pkcs12Error(
                /password|MAC could not be verified/i.test(message)
                    ? "wrong_password"
                    : "invalid_file",
                { cause },
            );
            if (failure.reason !== "wrong_password") break;
        }
    }
    throw failure ?? new Pkcs12Error("invalid_file");
}

/** Opens the file. An empty password opens a file that has none. */
export function openPkcs12(file: Uint8Array, password: string): SigningIdentity {
    const container = decodeContainer(file, password);

    const bagsOf = (type: string) => container.getBags({ bagType: type })[type] ?? [];
    const keyBags = [
        ...bagsOf(forge.pki.oids.pkcs8ShroudedKeyBag),
        ...bagsOf(forge.pki.oids.keyBag),
    ];
    const privateKeys = keyBags
        .map(privateKeyFromBag)
        .filter((key): key is KeyObject => key !== null);
    if (privateKeys.length === 0) throw new Pkcs12Error("no_private_key");

    const certificates = bagsOf(forge.pki.oids.certBag)
        .map(certificateFromBag)
        .filter((der): der is Buffer => der !== null);
    if (certificates.length === 0) throw new Pkcs12Error("no_certificate");

    for (const privateKey of privateKeys) {
        const type = privateKey.asymmetricKeyType;
        if (type !== "rsa" && type !== "ec") continue;
        const index = certificates.findIndex((der) => {
            try {
                return new X509Certificate(der).checkPrivateKey(privateKey);
            } catch {
                return false;
            }
        });
        if (index < 0) continue;
        const certificate = certificates[index];
        return {
            privateKey,
            certificate,
            chain: orderChain(
                certificate,
                certificates.filter((_, i) => i !== index),
            ),
        };
    }
    const supported = privateKeys.some(
        (key) => key.asymmetricKeyType === "rsa" || key.asymmetricKeyType === "ec",
    );
    throw new Pkcs12Error(supported ? "no_certificate" : "unsupported_key");
}

/** Puts the issuer of `leaf` first, then that certificate's issuer, and so on. */
function orderChain(leaf: Buffer, others: Buffer[]): Buffer[] {
    const remaining = others.map((der) => ({ der, x509: new X509Certificate(der) }));
    const ordered: Buffer[] = [];
    let current = new X509Certificate(leaf);
    for (;;) {
        const index = remaining.findIndex(
            (candidate) =>
                candidate.x509.subject === current.issuer &&
                candidate.x509.fingerprint256 !== current.fingerprint256,
        );
        if (index < 0) break;
        const [next] = remaining.splice(index, 1);
        ordered.push(next.der);
        current = next.x509;
    }
    return [...ordered, ...remaining.map((candidate) => candidate.der)];
}

/** One attribute of a node:crypto distinguished name ("CN=…\nO=…"). */
function nameAttribute(name: string, key: string): string | null {
    for (const line of name.split("\n")) {
        const at = line.indexOf("=");
        if (at > 0 && line.slice(0, at) === key) return line.slice(at + 1);
    }
    return null;
}

function displayName(name: string): string {
    return (
        nameAttribute(name, "CN") ??
        nameAttribute(name, "O") ??
        name.split("\n").join(", ")
    );
}

/** The statement OIDs in the certificate's QcStatements extension. */
function qcStatements(certificate: Buffer): string[] {
    try {
        const tbs = children(readNode(certificate).value)[0];
        const extensions = children(tbs.value).find((node) => node.tag === 0xa3);
        if (!extensions) return [];
        for (const extension of children(readNode(extensions.value).value)) {
            const parts = children(extension.value);
            if (decodeOid(parts[0].value) !== OID_QC_STATEMENTS) continue;
            const statements = readNode(parts[parts.length - 1].value);
            return children(statements.value).map((statement) =>
                decodeOid(children(statement.value)[0].value),
            );
        }
        return [];
    } catch (error) {
        if (error instanceof DerParseError) return [];
        throw error;
    }
}

export function describeCertificate(certificate: Buffer): CertificateSummary {
    const x509 = new X509Certificate(certificate);
    const statements = qcStatements(certificate);
    const key = x509.publicKey;
    const details = key.asymmetricKeyDetails;
    return {
        subject_name: displayName(x509.subject),
        subject_organization: nameAttribute(x509.subject, "O"),
        issuer_name: displayName(x509.issuer),
        serial_number: x509.serialNumber,
        not_before: new Date(x509.validFrom).toISOString(),
        not_after: new Date(x509.validTo).toISOString(),
        fingerprint_sha256: x509.fingerprint256.replace(/:/g, "").toLowerCase(),
        key_algorithm:
            key.asymmetricKeyType === "ec"
                ? `EC ${details?.namedCurve ?? ""}`.trim()
                : `RSA ${details?.modulusLength ?? ""}`.trim(),
        qualified: statements.includes(OID_QC_COMPLIANCE),
        qscd: statements.includes(OID_QC_SSCD),
    };
}
