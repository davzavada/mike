import { beforeEach, describe, expect, it } from "vitest";
import { signPdf, timestampPdf } from "../signing.pdf";
import { resetRevocationCache } from "../signing.revocation";
import { resetTrustedLists } from "../signing.trust";
import {
    validatePdfSignatures,
    type ValidationNetwork,
} from "../signing.validation";
import { makePdf } from "./signingTestKit";
import {
    OID_TIME_STAMPING,
    crlNetwork,
    fakeCrl,
    fakeLists,
    fakeResponder,
    identityOf,
    issue,
    makeAuthority,
    ocspNetwork,
    signingTimestamper,
    type Holder,
    type ListedService,
} from "./validationTestKit";

const DAY = 86_400_000;
const NOW = new Date("2026-12-10T10:00:00Z");
const SIGNED_AT = new Date("2026-12-09T13:05:12Z");
const CA_OCSP = "http://ocsp.ca.example";
const TSA_OCSP = "http://ocsp.tsa.example";

// A qualified authority for signatures and one for timestamps, both listed.
const qualifiedCa = makeAuthority("Test Qualified CA 4");
const timestampCa = makeAuthority("Test Time Stamping CA");
const stampingUnit = issue(timestampCa, "Test Qualified TSA Unit 1", {
    organization: "Test TSA s.r.o.",
    extendedKeyUsage: [OID_TIME_STAMPING],
    ocspUrl: TSA_OCSP,
});
const signer = issue(qualifiedCa, "JUDr. Eva Nováková", {
    organization: "Advokátní kancelář Nováková",
    qualified: true,
    qcTypes: ["esign"],
    ocspUrl: CA_OCSP,
});

const LISTED: ListedService[] = [
    {
        provider: "Test Trust Services a.s.",
        name: "Qualified certificates for signatures",
        type: "CA/QC",
        purposes: ["ForeSignatures", "ForeSeals"],
        certificates: [qualifiedCa],
    },
    { provider: "Test TSA s.r.o.", type: "TSA/QTST", certificates: [timestampCa] },
];

function network(
    options: {
        lists?: ReturnType<typeof fakeLists>;
        ca?: ReturnType<typeof fakeResponder>;
        tsa?: ReturnType<typeof fakeResponder>;
        crls?: Record<string, ReturnType<typeof fakeCrl>>;
    } = {},
): ValidationNetwork & {
    ca: ReturnType<typeof fakeResponder>;
    tsa: ReturnType<typeof fakeResponder>;
} {
    const ca = options.ca ?? fakeResponder(qualifiedCa);
    const tsa = options.tsa ?? fakeResponder(timestampCa);
    return {
        fetchList: (options.lists ?? fakeLists({ CZ: LISTED })).fetch,
        fetchOcsp: ocspNetwork({ [CA_OCSP]: ca, [TSA_OCSP]: tsa }),
        fetchCrl: crlNetwork(options.crls ?? {}),
        ca,
        tsa,
    };
}

async function signed(
    holder: Holder,
    options: {
        chain?: Holder[];
        stamp?: Parameters<typeof signingTimestamper> | null;
        signingTime?: Date;
    } = {},
): Promise<Buffer> {
    const stamp =
        options.stamp === undefined
            ? ([stampingUnit, { time: SIGNED_AT, carried: [timestampCa] }] as const)
            : options.stamp;
    return signPdf(await makePdf(), {
        identity: identityOf(holder, options.chain ?? [qualifiedCa]),
        signingTime: options.signingTime ?? SIGNED_AT,
        signerName: holder.name,
        timestamper: stamp ? signingTimestamper(...stamp) : null,
    });
}

const serialOf = (holder: Holder) => holder.x509.serialNumber.toUpperCase();

beforeEach(() => {
    resetTrustedLists();
    resetRevocationCache();
});

describe("validatePdfSignatures", () => {
    it("reports nothing for a PDF nobody signed, without calling anyone", async () => {
        const lists = fakeLists({ CZ: LISTED });
        const result = await validatePdfSignatures(await makePdf(), network({ lists }));
        expect(result).toEqual({ signatures: [], modified_after_signing: false });
        expect(lists.requests).toEqual([]);
    });

    it("finds a qualified signature with a qualified timestamp valid", async () => {
        const pdf = await signed(signer);
        const net = network();
        const result = await validatePdfSignatures(pdf, net, { now: NOW });
        expect(result.modified_after_signing).toBe(false);
        expect(result.signatures).toEqual([
            {
                kind: "signature",
                field_name: expect.any(String),
                status: "valid",
                reasons: [],
                signer_name: "JUDr. Eva Nováková",
                signer_organization: "Advokátní kancelář Nováková",
                signed_at: SIGNED_AT.toISOString(),
                time_source: "timestamp",
                level: "qualified",
                seal: false,
                issuer_name: "Test Qualified CA 4",
                issuer_organization: null,
                timestamp: {
                    status: "valid",
                    reasons: [],
                    time: SIGNED_AT.toISOString(),
                    authority_name: "Test Qualified TSA Unit 1",
                    authority_organization: "Test TSA s.r.o.",
                    issuer_name: "Test Time Stamping CA",
                    qualified: true,
                },
            },
        ]);
        expect(net.ca.requests).toEqual([CA_OCSP]);
        expect(net.tsa.requests).toEqual([TSA_OCSP]);
    });

    it("verifies an elliptic-curve signature the same way", async () => {
        const ecSigner = issue(qualifiedCa, "EC Signer", {
            kind: "ec",
            qualified: true,
            ocspUrl: CA_OCSP,
        });
        const result = await validatePdfSignatures(await signed(ecSigner), network(), {
            now: NOW,
        });
        expect(result.signatures[0]).toMatchObject({ status: "valid", level: "qualified" });
    });

    it("calls a signature recognized when the key is not in a qualified device", async () => {
        const holder = issue(qualifiedCa, "Bez Prostředku", {
            qualified: true,
            noQscd: true,
            ocspUrl: CA_OCSP,
        });
        const result = await validatePdfSignatures(await signed(holder), network(), {
            now: NOW,
        });
        expect(result.signatures[0]).toMatchObject({ status: "valid", level: "recognized" });
    });

    it("marks a certificate for seals", async () => {
        const holder = issue(qualifiedCa, "Úřad pro pečetě", {
            qualified: true,
            qcTypes: ["eseal"],
            ocspUrl: CA_OCSP,
        });
        const result = await validatePdfSignatures(await signed(holder), network(), {
            now: NOW,
        });
        expect(result.signatures[0]).toMatchObject({
            status: "valid",
            level: "qualified",
            seal: true,
        });

        // The same certificate under an authority listed for signatures only.
        resetTrustedLists();
        const lists = fakeLists({
            CZ: [{ ...LISTED[0], purposes: ["ForeSignatures"] }, LISTED[1]],
        });
        const narrower = await validatePdfSignatures(
            await signed(holder),
            network({ lists }),
            { now: NOW },
        );
        expect(narrower.signatures[0]).toMatchObject({
            status: "valid",
            level: "advanced",
            seal: true,
        });
    });

    it("calls a signature advanced when its certificate is not qualified", async () => {
        // The certificate says nothing about being qualified, and the list
        // names its issuer for ordinary certificates only.
        const commercialCa = makeAuthority("Test Commercial CA");
        const holder = issue(commercialCa, "Komerční Podpis", { ocspUrl: CA_OCSP });
        const lists = fakeLists({
            CZ: [...LISTED, { type: "CA/PKC", certificates: [commercialCa] }],
        });
        const result = await validatePdfSignatures(
            await signed(holder, { chain: [commercialCa] }),
            network({ lists, ca: fakeResponder(commercialCa) }),
            { now: NOW },
        );
        expect(result.signatures[0]).toMatchObject({ status: "valid", level: "advanced" });
    });

    it("does not take a certificate's own word for being qualified", async () => {
        // It declares itself qualified, but its issuer is listed for
        // ordinary certificates.
        const commercialCa = makeAuthority("Test Commercial CA");
        const holder = issue(commercialCa, "Samozvaný", {
            qualified: true,
            ocspUrl: CA_OCSP,
        });
        const lists = fakeLists({ CZ: [{ type: "CA/PKC", certificates: [commercialCa] }] });
        const result = await validatePdfSignatures(
            await signed(holder, { chain: [commercialCa], stamp: null }),
            network({ lists, ca: fakeResponder(commercialCa) }),
            { now: NOW },
        );
        expect(result.signatures[0]).toMatchObject({ status: "valid", level: "advanced" });
    });

    it("does not count an authority listed for website certificates alone", async () => {
        const lists = fakeLists({
            CZ: [
                {
                    type: "CA/QC",
                    purposes: ["ForWebSiteAuthentication"],
                    certificates: [qualifiedCa],
                },
                LISTED[1],
            ],
        });
        const result = await validatePdfSignatures(
            await signed(signer),
            network({ lists }),
            { now: NOW },
        );
        expect(result.signatures[0]).toMatchObject({ status: "valid", level: "advanced" });
    });

    it("cannot confirm a signature whose issuer is on no trusted list", async () => {
        const stranger = makeAuthority("Unlisted CA");
        const unknown = identityOf(
            issue(stranger, "Neznámý", { qualified: true, ocspUrl: CA_OCSP }),
            [stranger],
        );
        const pdf = await signPdf(await makePdf(), {
            identity: unknown,
            signingTime: SIGNED_AT,
        });
        const net = network();
        const result = await validatePdfSignatures(pdf, net, { now: NOW });
        expect(result.signatures[0]).toMatchObject({
            status: "indeterminate",
            reasons: ["not_trusted"],
            level: "advanced",
            signed_at: SIGNED_AT.toISOString(),
            time_source: "signer",
            timestamp: null,
        });
        // Nobody vouches for the certificate, so its addresses are not called.
        expect(net.ca.requests).toEqual([]);
    });

    it("does not let an ordinary certificate vouch for another", async () => {
        // The holder of a genuine certificate issues one for somebody else
        // and puts both into the signature.
        const genuine = issue(qualifiedCa, "Skutečný Držitel", {
            qualified: true,
            ocspUrl: CA_OCSP,
        });
        const forged = issue(genuine, "Podvržená Osoba", {
            qualified: true,
            ocspUrl: CA_OCSP,
        });
        const pdf = await signed(forged, { chain: [genuine, qualifiedCa], stamp: null });
        const result = await validatePdfSignatures(pdf, network(), { now: NOW });
        expect(result.signatures[0]).toMatchObject({
            status: "indeterminate",
            reasons: ["not_trusted"],
        });
    });

    it("finds a document changed inside the signed bytes invalid", async () => {
        const pdf = await signed(signer);
        const at = pdf.indexOf("Page 1") >= 0 ? pdf.indexOf("Page 1") : 20;
        pdf[at] ^= 0x01;
        const result = await validatePdfSignatures(pdf, network(), { now: NOW });
        expect(result.signatures[0]).toMatchObject({
            status: "invalid",
            reasons: ["content_changed"],
            level: null,
            signer_name: "JUDr. Eva Nováková",
        });
    });

    it("notes content added after the last signature", async () => {
        const pdf = Buffer.concat([
            await signed(signer),
            Buffer.from("\n% added later\n%%EOF\n"),
        ]);
        const result = await validatePdfSignatures(pdf, network(), { now: NOW });
        expect(result.modified_after_signing).toBe(true);
        expect(result.signatures[0].status).toBe("valid");
    });

    describe("revocation", () => {
        it("leaves a revoked certificate open when no timestamp fixes the time", async () => {
            const net = network();
            net.ca.answers.set(serialOf(signer), { revokedAt: new Date("2026-12-01T00:00:00Z") });
            const result = await validatePdfSignatures(
                await signed(signer, { stamp: null }),
                net,
                { now: NOW },
            );
            expect(result.signatures[0]).toMatchObject({
                status: "indeterminate",
                reasons: ["certificate_revoked"],
            });
        });

        it("accepts a signature timestamped before its certificate was revoked", async () => {
            const net = network();
            net.ca.answers.set(serialOf(signer), {
                revokedAt: new Date(SIGNED_AT.getTime() + 3_600_000),
            });
            const result = await validatePdfSignatures(await signed(signer), net, {
                now: NOW,
            });
            expect(result.signatures[0]).toMatchObject({ status: "valid", reasons: [] });
        });

        it("rejects a signature timestamped after its certificate was revoked", async () => {
            const net = network();
            net.ca.answers.set(serialOf(signer), {
                revokedAt: new Date(SIGNED_AT.getTime() - 3_600_000),
            });
            const result = await validatePdfSignatures(await signed(signer), net, {
                now: NOW,
            });
            expect(result.signatures[0]).toMatchObject({
                status: "invalid",
                reasons: ["certificate_revoked"],
            });
        });

        it("says so when the issuer cannot be asked", async () => {
            const result = await validatePdfSignatures(
                await signed(signer, { stamp: null }),
                network({ ca: fakeResponder(qualifiedCa, { down: true }) }),
                { now: NOW },
            );
            expect(result.signatures[0]).toMatchObject({
                status: "indeterminate",
                reasons: ["revocation_unknown"],
                level: "qualified",
            });
        });
    });

    describe("expired certificates", () => {
        const expired = issue(qualifiedCa, "Loňský Podpis", {
            qualified: true,
            ocspUrl: CA_OCSP,
            notBefore: new Date("2025-01-01T00:00:00Z"),
            notAfter: new Date("2026-01-01T00:00:00Z"),
        });
        const whileValid = new Date("2025-06-01T08:00:00Z");
        /** An issuer that still answers for certificates expired since 2020. */
        const keeping = () =>
            network({
                ca: fakeResponder(qualifiedCa, {
                    keptSince: new Date("2020-01-01T00:00:00Z"),
                }),
            });

        it("stay valid when a timestamp proves the signature is older", async () => {
            const pdf = await signed(expired, {
                signingTime: whileValid,
                stamp: [stampingUnit, { time: whileValid, carried: [timestampCa] }],
            });
            const result = await validatePdfSignatures(pdf, keeping(), { now: NOW });
            expect(result.signatures[0]).toMatchObject({
                status: "valid",
                reasons: [],
                signed_at: whileValid.toISOString(),
                time_source: "timestamp",
            });
        });

        it("are left open when the issuer no longer answers for them", async () => {
            // Signed in time, but an issuer that drops expired certificates
            // cannot say today whether this one was revoked before.
            const pdf = await signed(expired, {
                signingTime: whileValid,
                stamp: [stampingUnit, { time: whileValid, carried: [timestampCa] }],
            });
            const result = await validatePdfSignatures(pdf, network(), { now: NOW });
            expect(result.signatures[0]).toMatchObject({
                status: "indeterminate",
                reasons: ["revocation_not_kept"],
                time_source: "timestamp",
                timestamp: { status: "valid" },
            });
        });

        it("are left open without a timestamp", async () => {
            const pdf = await signed(expired, { signingTime: whileValid, stamp: null });
            const result = await validatePdfSignatures(pdf, network(), { now: NOW });
            expect(result.signatures[0]).toMatchObject({
                status: "indeterminate",
                reasons: ["certificate_expired"],
                time_source: "signer",
            });
        });

        it("are rejected when the timestamp is from after the expiry", async () => {
            const pdf = await signed(expired, { signingTime: whileValid });
            const result = await validatePdfSignatures(pdf, network(), { now: NOW });
            expect(result.signatures[0]).toMatchObject({
                status: "invalid",
                reasons: ["certificate_expired"],
            });
        });

        it("are proven older by a document timestamp added later", async () => {
            const bare = await signed(expired, { signingTime: whileValid, stamp: null });
            const pdf = await timestampPdf(
                bare,
                signingTimestamper(stampingUnit, {
                    time: new Date("2025-07-01T00:00:00Z"),
                    carried: [timestampCa],
                }),
            );
            const result = await validatePdfSignatures(pdf, keeping(), { now: NOW });
            expect(result.signatures.map((entry) => [entry.kind, entry.status])).toEqual([
                ["signature", "valid"],
                ["timestamp", "valid"],
            ]);
            expect(result.signatures[0]).toMatchObject({
                // The signer's own word: the document timestamp only says
                // the signature is no younger than itself.
                signed_at: whileValid.toISOString(),
                time_source: "signer",
            });
            expect(result.signatures[1]).toMatchObject({
                signer_name: null,
                level: null,
                signed_at: "2025-07-01T00:00:00.000Z",
                timestamp: { qualified: true, authority_name: "Test Qualified TSA Unit 1" },
            });
        });
    });

    describe("timestamps", () => {
        it("from an authority on no list prove nothing, and the signature stands on today", async () => {
            const publicCa = makeAuthority("Public Time Stamping CA R41");
            const publicUnit = issue(publicCa, "Public Time Stamping Signer R37", {
                extendedKeyUsage: [OID_TIME_STAMPING],
            });
            const pdf = await signed(signer, {
                stamp: [publicUnit, { time: SIGNED_AT, carried: [publicCa] }],
            });
            const result = await validatePdfSignatures(pdf, network(), { now: NOW });
            expect(result.signatures[0]).toMatchObject({
                status: "valid",
                time_source: "signer",
                timestamp: {
                    status: "indeterminate",
                    reasons: ["not_trusted"],
                    authority_name: "Public Time Stamping Signer R37",
                    issuer_name: "Public Time Stamping CA R41",
                    qualified: false,
                },
            });
        });

        it("are checked against the revocation list when the authority runs no responder", async () => {
            const TSA_CRL = "http://crl.tsa.example/tsa.crl";
            const unit = issue(timestampCa, "Test Qualified TSA Unit 2", {
                extendedKeyUsage: [OID_TIME_STAMPING],
                crlUrl: TSA_CRL,
            });
            const pdf = await signed(signer, {
                stamp: [unit, { time: SIGNED_AT, carried: [timestampCa] }],
            });
            const list = fakeCrl(timestampCa);
            const result = await validatePdfSignatures(
                pdf,
                network({ crls: { [TSA_CRL]: list } }),
                { now: NOW },
            );
            expect(result.signatures[0]).toMatchObject({
                status: "valid",
                timestamp: { status: "valid", reasons: [], qualified: true },
            });
            expect(list.requests).toEqual([TSA_CRL]);

            resetRevocationCache();
            list.revoked.set(unit, new Date("2026-01-01T00:00:00Z"));
            const revoked = await validatePdfSignatures(
                pdf,
                network({ crls: { [TSA_CRL]: list } }),
                { now: NOW },
            );
            expect(revoked.signatures[0].timestamp).toMatchObject({
                status: "invalid",
                reasons: ["certificate_revoked"],
            });
        });

        it("listed without the qualified status are valid but not qualified", async () => {
            const lists = fakeLists({
                CZ: [LISTED[0], { type: "TSA", certificates: [timestampCa] }],
            });
            const result = await validatePdfSignatures(
                await signed(signer),
                network({ lists }),
                { now: NOW },
            );
            expect(result.signatures[0].timestamp).toMatchObject({
                status: "valid",
                qualified: false,
            });
        });

        it("made over another signature are invalid", async () => {
            const pdf = await signed(signer, {
                stamp: [
                    stampingUnit,
                    { time: SIGNED_AT, carried: [timestampCa], wrongImprint: true },
                ],
            });
            const result = await validatePdfSignatures(pdf, network(), { now: NOW });
            expect(result.signatures[0]).toMatchObject({
                status: "valid",
                time_source: "signer",
                timestamp: { status: "invalid", reasons: ["content_changed"] },
            });
        });

        it("signed with a certificate not issued for timestamping prove nothing", async () => {
            // A signing certificate from an authority listed for both
            // services must not pass for a timestamp unit.
            const both = makeAuthority("Test Universal CA");
            const person = issue(both, "Obyčejný Držitel", { ocspUrl: TSA_OCSP });
            const lists = fakeLists({
                CZ: [...LISTED, { type: "TSA/QTST", certificates: [both] }],
            });
            const pdf = await signed(signer, {
                stamp: [person, { time: SIGNED_AT, carried: [both] }],
            });
            const result = await validatePdfSignatures(pdf, network({ lists }), {
                now: NOW,
            });
            expect(result.signatures[0].timestamp).toMatchObject({
                status: "indeterminate",
                reasons: ["not_trusted"],
                qualified: false,
            });
        });

        it("from an authority whose supervision ended before are not trusted", async () => {
            const lists = fakeLists({
                CZ: [
                    LISTED[0],
                    {
                        type: "TSA/QTST",
                        status: "withdrawn",
                        since: "2026-06-01T00:00:00Z",
                        history: [{ status: "granted", since: "2017-01-01T00:00:00Z" }],
                        certificates: [timestampCa],
                    },
                ],
            });
            const result = await validatePdfSignatures(
                await signed(signer),
                network({ lists }),
                { now: NOW },
            );
            expect(result.signatures[0].timestamp).toMatchObject({
                status: "indeterminate",
                reasons: ["not_trusted"],
            });
        });
    });

    it("says the lists are unavailable instead of guessing", async () => {
        const net = network({ lists: fakeLists({}, { down: true }) });
        const result = await validatePdfSignatures(await signed(signer), net, { now: NOW });
        expect(result.signatures[0]).toMatchObject({
            status: "indeterminate",
            reasons: ["lists_unavailable"],
            level: null,
            signer_name: "JUDr. Eva Nováková",
            timestamp: { status: "indeterminate", reasons: ["lists_unavailable"] },
        });
        expect(net.ca.requests).toEqual([]);
    });

    it("does not wait for lists that never arrive", async () => {
        const never: ValidationNetwork = {
            fetchList: () => new Promise(() => undefined),
            fetchOcsp: network().fetchOcsp,
            fetchCrl: network().fetchCrl,
        };
        const result = await validatePdfSignatures(await signed(signer, { stamp: null }), never, {
            now: NOW,
            listsTimeoutMs: 20,
        });
        expect(result.signatures[0].reasons).toEqual(["lists_unavailable"]);
    });

    it("does not trust a byte range that leaves part of the file out", async () => {
        const pdf = await signed(signer, { stamp: null });
        // Shorten the first span by one byte: the gap no longer starts at
        // the signature's own "<".
        const text = pdf.toString("latin1");
        const match = /\/ByteRange\s*\[\s*0\s+(\d+)/.exec(text);
        if (!match) throw new Error("no byte range");
        const shorter = String(Number(match[1]) - 1).padStart(match[1].length, "0");
        const at = match.index + match[0].length - match[1].length;
        pdf.write(shorter, at, "latin1");
        const result = await validatePdfSignatures(pdf, network(), { now: NOW });
        expect(result.signatures[0]).toMatchObject({
            status: "indeterminate",
            reasons: ["unreadable"],
        });
    });

    it("validates each of several signatures", async () => {
        const second = issue(qualifiedCa, "Druhý Podepisující", {
            qualified: true,
            noQscd: true,
            ocspUrl: CA_OCSP,
        });
        const once = await signed(signer);
        const twice = await signPdf(once, {
            identity: identityOf(second, [qualifiedCa]),
            signingTime: new Date(SIGNED_AT.getTime() + DAY / 24),
            timestamper: null,
        });
        const result = await validatePdfSignatures(twice, network(), { now: NOW });
        expect(
            result.signatures.map((entry) => [entry.signer_name, entry.status, entry.level]),
        ).toEqual([
            ["JUDr. Eva Nováková", "valid", "qualified"],
            ["Druhý Podepisující", "valid", "recognized"],
        ]);
        expect(result.modified_after_signing).toBe(false);
    });
});
