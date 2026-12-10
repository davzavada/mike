import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readPdfSignatureFields, signPdf } from "../signing.pdf";
import {
    certificateFacts,
    isIssuedBy,
    parseCms,
    pathAbove,
    verifyCms,
    verifyTimestampToken,
    type VerifiedDigest,
} from "../signing.verify";
import { makePdf } from "./signingTestKit";
import {
    identityOf,
    issue,
    makeAuthority,
    signingTimestamper,
} from "./validationTestKit";

const authority = makeAuthority("Verify CA");
const unit = issue(authority, "Verify TSA");
const TIME = new Date("2026-12-09T13:05:12Z");

async function signedField(kind: "rsa" | "ec") {
    const holder = issue(authority, `${kind} holder`, { kind });
    const pdf = await signPdf(await makePdf(), {
        identity: identityOf(holder, [authority]),
        signingTime: TIME,
        timestamper: signingTimestamper(unit, { time: TIME }),
    });
    const [field] = await readPdfSignatureFields(pdf);
    const [start, length, resume, rest] = field.byteRange as number[];
    const covered = Buffer.concat([
        pdf.subarray(start, start + length),
        pdf.subarray(resume, resume + rest),
    ]);
    return { holder, field, covered };
}

const digestOf = (bytes: Uint8Array) => (digest: VerifiedDigest) =>
    createHash(digest).update(bytes).digest();

describe("readPdfSignatureFields", () => {
    it("returns the signature with the bytes it covers", async () => {
        const { field } = await signedField("rsa");
        expect(field).toMatchObject({
            kind: "signature",
            subFilter: "ETSI.CAdES.detached",
            claimedTime: TIME.toISOString(),
        });
        expect(field.byteRange?.[0]).toBe(0);
        expect(field.cms?.[0]).toBe(0x30);
    });
});

describe("verifyCms", () => {
    it.each(["rsa", "ec"] as const)("verifies an %s signature over its bytes", async (kind) => {
        const { holder, field, covered } = await signedField(kind);
        const cms = parseCms(field.cms as Buffer);
        expect(cms.signerCertificate?.fingerprint256).toBe(holder.x509.fingerprint256);
        expect(cms.certificates).toHaveLength(2);
        expect(cms.timestampTokens).toHaveLength(1);
        expect(verifyCms(cms, digestOf(covered))).toBe("valid");
    });

    it("tells changed content from a forged signature value", async () => {
        const { field, covered } = await signedField("rsa");
        const cms = parseCms(field.cms as Buffer);
        const changed = Buffer.from(covered);
        changed[10] ^= 1;
        expect(verifyCms(cms, digestOf(changed))).toBe("content_changed");

        const forged = { ...cms, signature: Buffer.from(cms.signature) };
        forged.signature[5] ^= 1;
        expect(verifyCms(forged, digestOf(covered))).toBe("signature_invalid");

        // The digest attribute swapped for the changed content's: the
        // attributes no longer match what was signed.
        const at = (field.cms as Buffer).indexOf(cms.messageDigest as Buffer);
        const swapped = Buffer.from(field.cms as Buffer);
        digestOf(changed)("sha256").copy(swapped, at);
        expect(verifyCms(parseCms(swapped), digestOf(changed))).toBe("signature_invalid");
    });

    it("cannot verify without the signer's certificate", async () => {
        const { field, covered } = await signedField("rsa");
        const cms = parseCms(field.cms as Buffer);
        expect(verifyCms({ ...cms, signerCertificate: null }, digestOf(covered))).toBe(
            "no_certificate",
        );
    });

    it("rejects bytes that are not SignedData", () => {
        expect(() => parseCms(Buffer.from("not a signature"))).toThrow();
    });
});

describe("verifyTimestampToken", () => {
    it("verifies the authority's signature and what the token covers", async () => {
        const { field } = await signedField("rsa");
        const cms = parseCms(field.cms as Buffer);
        const [token] = cms.timestampTokens;
        const check = verifyTimestampToken(token, digestOf(cms.signature));
        expect(check.verdict).toBe("valid");
        expect(check.time).toEqual(TIME);
        expect(check.cms?.signerCertificate?.fingerprint256).toBe(unit.x509.fingerprint256);

        expect(verifyTimestampToken(token, digestOf(Buffer.from("else"))).verdict).toBe(
            "content_changed",
        );

        // The certified time rewritten inside the token.
        const edited = Buffer.from(token);
        const at = edited.indexOf("20261209130512Z");
        edited.write("20251209130512Z", at, "latin1");
        expect(verifyTimestampToken(edited, digestOf(cms.signature)).verdict).toBe(
            "content_changed",
        );
        expect(verifyTimestampToken(Buffer.from([0x30, 0x00]), digestOf(cms.signature))).toEqual({
            cms: null,
            time: null,
            verdict: "unreadable",
        });
    });
});

describe("certificateFacts", () => {
    it("reads what a certificate declares", () => {
        const holder = issue(authority, "Mgr. Jana Dvořáková", {
            organization: "Dvořáková s.r.o.",
            qualified: true,
            qcTypes: ["esign"],
            ocspUrl: "http://ocsp.example/x",
            notBefore: new Date("2026-01-01T00:00:00Z"),
            notAfter: new Date("2027-01-01T00:00:00Z"),
        });
        expect(certificateFacts(holder.x509)).toMatchObject({
            subjectName: "Mgr. Jana Dvořáková",
            organization: "Dvořáková s.r.o.",
            issuerName: "Verify CA",
            issuerOrganization: null,
            notBefore: new Date("2026-01-01T00:00:00Z"),
            notAfter: new Date("2027-01-01T00:00:00Z"),
            qcCompliance: true,
            qcQscd: true,
            qcTypes: ["esign"],
            ocspUrls: ["http://ocsp.example/x"],
        });
        expect(
            certificateFacts(issue(authority, "Plain", { qualified: true, noQscd: true }).x509),
        ).toMatchObject({ qcCompliance: true, qcQscd: false, qcTypes: [], ocspUrls: [] });
        expect(certificateFacts(issue(authority, "Plain").x509)).toMatchObject({
            qcCompliance: false,
            qcQscd: false,
        });
    });
});

describe("isIssuedBy", () => {
    it("needs the issuer's name, its key, and that it is an authority", () => {
        const holder = issue(authority, "Holder");
        expect(isIssuedBy(holder.x509, authority.x509)).toBe(true);
        expect(isIssuedBy(holder.x509, makeAuthority("Verify CA").x509)).toBe(false);
        expect(isIssuedBy(holder.x509, makeAuthority("Other CA").x509)).toBe(false);
        // An ordinary certificate that signed another one is no authority.
        const forged = issue(holder, "Forged");
        expect(isIssuedBy(forged.x509, holder.x509)).toBe(false);
    });

    it("builds the path a pool allows", () => {
        const intermediate = issue(authority, "Intermediate", { ca: true });
        const holder = issue(intermediate, "Holder");
        expect(
            pathAbove(holder.x509, [authority.x509, holder.x509, intermediate.x509]).map(
                (certificate) => certificate.fingerprint256,
            ),
        ).toEqual([intermediate.x509.fingerprint256, authority.x509.fingerprint256]);
        expect(pathAbove(holder.x509, [authority.x509])).toEqual([]);
    });
});
