import { beforeEach, describe, expect, it } from "vitest";
import {
    checkRevocation,
    readCrl,
    readOcspResponse,
    resetRevocationCache,
    type OcspFetch,
    type RevocationNetwork,
} from "../signing.revocation";
import {
    OID_OCSP_SIGNING,
    fakeCrl,
    fakeResponder,
    issue,
    makeAuthority,
} from "./validationTestKit";

const URL = "http://ocsp.example";
const authority = makeAuthority("Revoking CA");
const holder = issue(authority, "Holder", { ocspUrl: URL });
const serial = holder.x509.serialNumber.toUpperCase();

const CRL_URL = "http://crl.example/ca.crl";
const listed = issue(authority, "Holder With List Only", { crlUrl: CRL_URL });
const both = issue(authority, "Holder With Both", { ocspUrl: URL, crlUrl: CRL_URL });

/** A network without revocation lists. */
function ocspOnly(fetchOcsp: OcspFetch): RevocationNetwork {
    return {
        fetchOcsp,
        fetchCrl: async () => {
            throw new Error("no list expected");
        },
    };
}

function listOnly(list: ReturnType<typeof fakeCrl>): RevocationNetwork {
    return {
        fetchOcsp: async () => {
            throw new Error("no responder expected");
        },
        fetchCrl: list.fetch,
    };
}

beforeEach(() => resetRevocationCache());

describe("checkRevocation", () => {
    it("reports a certificate the issuer vouches for", async () => {
        const producedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 3_600_000);
        const responder = fakeResponder(authority, { producedAt });
        expect(await checkRevocation(holder.x509, authority.x509, ocspOnly(responder.fetch))).toEqual({
            status: "good",
            checkedAt: producedAt,
        });
        expect(responder.requests).toEqual([URL]);
    });

    it("reports a revoked certificate with the time of revocation", async () => {
        const responder = fakeResponder(authority);
        responder.answers.set(serial, { revokedAt: new Date("2026-11-02T10:30:00Z") });
        expect(await checkRevocation(holder.x509, authority.x509, ocspOnly(responder.fetch))).toEqual({
            status: "revoked",
            revokedAt: new Date("2026-11-02T10:30:00Z"),
        });
    });

    it("reports a certificate the responder does not know", async () => {
        const responder = fakeResponder(authority);
        responder.answers.set(serial, "unknown");
        expect(await checkRevocation(holder.x509, authority.x509, ocspOnly(responder.fetch))).toEqual({
            status: "unknown",
            reason: "not_known",
        });
    });

    it("accepts an answer signed by a responder the issuer delegated", async () => {
        const delegate = issue(authority, "OCSP Responder", {
            extendedKeyUsage: [OID_OCSP_SIGNING],
        });
        const responder = fakeResponder(authority, { signer: delegate });
        expect(
            (await checkRevocation(holder.x509, authority.x509, ocspOnly(responder.fetch))).status,
        ).toBe("good");
    });

    it("rejects an answer signed by anyone else", async () => {
        // Another certificate of the same issuer, not marked for OCSP.
        const ordinary = issue(authority, "Somebody");
        // A responder certificate from another authority.
        const stranger = makeAuthority("Other CA");
        const foreign = issue(stranger, "Foreign Responder", {
            extendedKeyUsage: [OID_OCSP_SIGNING],
        });
        for (const signer of [ordinary, foreign, stranger]) {
            resetRevocationCache();
            const responder = fakeResponder(authority, { signer });
            expect(
                await checkRevocation(holder.x509, authority.x509, ocspOnly(responder.fetch)),
            ).toEqual({ status: "unknown", reason: "bad_response" });
        }
    });

    it("rejects an answer about another certificate", async () => {
        const other = issue(authority, "Other Holder", { ocspUrl: URL });
        const responder = fakeResponder(authority);
        let answer: Buffer | null = null;
        await checkRevocation(
            other.x509,
            authority.x509,
            ocspOnly(async (url, request) => {
                answer = await responder.fetch(url, request);
                return answer;
            }),
        );
        expect(readOcspResponse(answer as unknown as Buffer, holder.x509, authority.x509)).toEqual(
            { status: "unknown", reason: "bad_response" },
        );
    });

    it("says why it cannot tell", async () => {
        const responder = fakeResponder(authority);
        expect(await checkRevocation(holder.x509, null, ocspOnly(responder.fetch))).toEqual({
            status: "unknown",
            reason: "no_issuer",
        });
        const silent = issue(authority, "No Responder Named");
        expect(await checkRevocation(silent.x509, authority.x509, ocspOnly(responder.fetch))).toEqual({
            status: "unknown",
            reason: "no_responder",
        });
        expect(responder.requests).toEqual([]);

        expect(
            await checkRevocation(
                holder.x509,
                authority.x509,
                ocspOnly(fakeResponder(authority, { down: true }).fetch),
            ),
        ).toEqual({ status: "unknown", reason: "unreachable" });
        resetRevocationCache();
        expect(
            await checkRevocation(
                holder.x509,
                authority.x509,
                ocspOnly(fakeResponder(authority, { refuse: true }).fetch),
            ),
        ).toEqual({ status: "unknown", reason: "bad_response" });
        resetRevocationCache();
        expect(
            await checkRevocation(
                holder.x509,
                authority.x509,
                ocspOnly(async () => Buffer.from("<html>busy</html>")),
            ),
        ).toEqual({ status: "unknown", reason: "bad_response" });
    });

    it("does not take an old answer for a current one", async () => {
        // Past the time it says it is good until.
        const expired = fakeResponder(authority, {
            producedAt: new Date(Date.now() - 3 * 86_400_000),
            nextUpdate: new Date(Date.now() - 86_400_000),
        });
        expect(await checkRevocation(holder.x509, authority.x509, ocspOnly(expired.fetch))).toEqual({
            status: "unknown",
            reason: "bad_response",
        });
        resetRevocationCache();
        // Names no expiry and is older than a week.
        const stale = fakeResponder(authority, {
            producedAt: new Date(Date.now() - 30 * 86_400_000),
        });
        expect(await checkRevocation(holder.x509, authority.x509, ocspOnly(stale.fetch))).toEqual({
            status: "unknown",
            reason: "bad_response",
        });
        resetRevocationCache();
        const current = fakeResponder(authority, {
            producedAt: new Date(Date.now() - 3 * 86_400_000),
            nextUpdate: new Date(Date.now() + 86_400_000),
        });
        expect(
            (await checkRevocation(holder.x509, authority.x509, ocspOnly(current.fetch))).status,
        ).toBe("good");
        resetRevocationCache();
        // A revocation does not go stale.
        const revoked = fakeResponder(authority, {
            producedAt: new Date(Date.now() - 30 * 86_400_000),
        });
        revoked.answers.set(serial, { revokedAt: new Date("2026-01-05T00:00:00Z") });
        expect(
            (await checkRevocation(holder.x509, authority.x509, ocspOnly(revoked.fetch))).status,
        ).toBe("revoked");
    });

    it("remembers an answer instead of asking again", async () => {
        const responder = fakeResponder(authority);
        await checkRevocation(holder.x509, authority.x509, ocspOnly(responder.fetch));
        await checkRevocation(holder.x509, authority.x509, ocspOnly(responder.fetch));
        expect(responder.requests).toHaveLength(1);
    });
});

describe("checkRevocation with a revocation list", () => {
    const thisUpdate = new Date(Math.floor(Date.now() / 1000) * 1000 - 3_600_000);

    it("reads the list when the certificate names no responder", async () => {
        const list = fakeCrl(authority, { thisUpdate });
        list.revoked.set(issue(authority, "Somebody Else"), new Date("2026-03-01T00:00:00Z"));
        expect(await checkRevocation(listed.x509, authority.x509, listOnly(list))).toEqual({
            status: "good",
            checkedAt: thisUpdate,
        });
        expect(list.requests).toEqual([CRL_URL]);
    });

    it("reports a certificate the list names, with the time of revocation", async () => {
        for (const pem of [false, true]) {
            resetRevocationCache();
            const list = fakeCrl(authority, { pem });
            list.revoked.set(issue(authority, "Somebody Else"), new Date("2026-03-01T00:00:00Z"));
            list.revoked.set(listed, new Date("2026-11-02T10:30:00Z"));
            expect(await checkRevocation(listed.x509, authority.x509, listOnly(list))).toEqual({
                status: "revoked",
                revokedAt: new Date("2026-11-02T10:30:00Z"),
            });
        }
    });

    it("rejects a list of another issuer or one signed by anyone else", async () => {
        const stranger = makeAuthority("Other CA");
        // The right name under the wrong key, and another authority's own list.
        for (const list of [fakeCrl(authority, { signer: stranger }), fakeCrl(stranger)]) {
            resetRevocationCache();
            expect(await checkRevocation(listed.x509, authority.x509, listOnly(list))).toEqual({
                status: "unknown",
                reason: "bad_response",
            });
        }
        resetRevocationCache();
        expect(
            await checkRevocation(listed.x509, authority.x509, {
                ...listOnly(fakeCrl(authority)),
                fetchCrl: async () => Buffer.from("<html>not found</html>"),
            }),
        ).toEqual({ status: "unknown", reason: "bad_response" });
    });

    it("does not take an outdated list for a current one", async () => {
        const outdated = fakeCrl(authority, {
            thisUpdate: new Date(Date.now() - 3 * 86_400_000),
            nextUpdate: new Date(Date.now() - 86_400_000),
        });
        expect(await checkRevocation(listed.x509, authority.x509, listOnly(outdated))).toEqual({
            status: "unknown",
            reason: "bad_response",
        });
        resetRevocationCache();
        const undated = fakeCrl(authority, {
            thisUpdate: new Date(Date.now() - 30 * 86_400_000),
            nextUpdate: null,
        });
        expect(await checkRevocation(listed.x509, authority.x509, listOnly(undated))).toEqual({
            status: "unknown",
            reason: "bad_response",
        });
    });

    it("asks the responder first and falls back to the list", async () => {
        const list = fakeCrl(authority);
        const responder = fakeResponder(authority);
        const answered = await checkRevocation(both.x509, authority.x509, {
            fetchOcsp: responder.fetch,
            fetchCrl: list.fetch,
        });
        expect(answered.status).toBe("good");
        expect(list.requests).toEqual([]);

        for (const options of [{ down: true }, { refuse: true }]) {
            resetRevocationCache();
            list.revoked.set(both, new Date("2026-10-01T08:00:00Z"));
            expect(
                await checkRevocation(both.x509, authority.x509, {
                    fetchOcsp: fakeResponder(authority, options).fetch,
                    fetchCrl: list.fetch,
                }),
            ).toEqual({ status: "revoked", revokedAt: new Date("2026-10-01T08:00:00Z") });
        }
    });

    it("says nobody answered when neither the responder nor the list does", async () => {
        expect(
            await checkRevocation(both.x509, authority.x509, {
                fetchOcsp: fakeResponder(authority, { down: true }).fetch,
                fetchCrl: fakeCrl(authority, { down: true }).fetch,
            }),
        ).toEqual({ status: "unknown", reason: "unreachable" });
    });
});

describe("revocation of a certificate that has expired", () => {
    const past = {
        notBefore: new Date("2020-01-01T00:00:00Z"),
        notAfter: new Date("2024-01-01T00:00:00Z"),
    };
    const lapsed = issue(authority, "Lapsed Holder", { ...past, ocspUrl: URL });
    const lapsedListed = issue(authority, "Lapsed Listed Holder", { ...past, crlUrl: CRL_URL });

    it("does not read today's silence as never revoked", async () => {
        expect(
            await checkRevocation(
                lapsed.x509,
                authority.x509,
                ocspOnly(fakeResponder(authority).fetch),
            ),
        ).toEqual({ status: "unknown", reason: "after_expiry" });
        expect(
            await checkRevocation(lapsedListed.x509, authority.x509, listOnly(fakeCrl(authority))),
        ).toEqual({ status: "unknown", reason: "after_expiry" });
    });

    it("trusts an issuer that says it keeps expired certificates", async () => {
        const keptSince = new Date("2021-06-01T00:00:00Z");
        expect(
            (
                await checkRevocation(
                    lapsed.x509,
                    authority.x509,
                    ocspOnly(fakeResponder(authority, { keptSince }).fetch),
                )
            ).status,
        ).toBe("good");
        expect(
            (
                await checkRevocation(
                    lapsedListed.x509,
                    authority.x509,
                    listOnly(fakeCrl(authority, { keptSince })),
                )
            ).status,
        ).toBe("good");
        // It keeps them only since after this one expired.
        expect(
            readCrl(
                await fakeCrl(authority, { keptSince: new Date("2025-01-01T00:00:00Z") }).fetch(
                    CRL_URL,
                ),
                lapsedListed.x509,
                authority.x509,
            ),
        ).toEqual({ status: "unknown", reason: "after_expiry" });
    });

    it("still reports a revocation", async () => {
        const list = fakeCrl(authority);
        list.revoked.set(lapsedListed, new Date("2023-05-05T00:00:00Z"));
        expect(await checkRevocation(lapsedListed.x509, authority.x509, listOnly(list))).toEqual({
            status: "revoked",
            revokedAt: new Date("2023-05-05T00:00:00Z"),
        });
    });
});
