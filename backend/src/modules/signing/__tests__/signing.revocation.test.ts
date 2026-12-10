import { beforeEach, describe, expect, it } from "vitest";
import {
    checkRevocation,
    readOcspResponse,
    resetRevocationCache,
} from "../signing.revocation";
import {
    OID_OCSP_SIGNING,
    fakeResponder,
    issue,
    makeAuthority,
} from "./validationTestKit";

const URL = "http://ocsp.example";
const authority = makeAuthority("Revoking CA");
const holder = issue(authority, "Holder", { ocspUrl: URL });
const serial = holder.x509.serialNumber.toUpperCase();

beforeEach(() => resetRevocationCache());

describe("checkRevocation", () => {
    it("reports a certificate the issuer vouches for", async () => {
        const producedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 3_600_000);
        const responder = fakeResponder(authority, { producedAt });
        expect(await checkRevocation(holder.x509, authority.x509, responder.fetch)).toEqual({
            status: "good",
            checkedAt: producedAt,
        });
        expect(responder.requests).toEqual([URL]);
    });

    it("reports a revoked certificate with the time of revocation", async () => {
        const responder = fakeResponder(authority);
        responder.answers.set(serial, { revokedAt: new Date("2026-11-02T10:30:00Z") });
        expect(await checkRevocation(holder.x509, authority.x509, responder.fetch)).toEqual({
            status: "revoked",
            revokedAt: new Date("2026-11-02T10:30:00Z"),
        });
    });

    it("reports a certificate the responder does not know", async () => {
        const responder = fakeResponder(authority);
        responder.answers.set(serial, "unknown");
        expect(await checkRevocation(holder.x509, authority.x509, responder.fetch)).toEqual({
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
            (await checkRevocation(holder.x509, authority.x509, responder.fetch)).status,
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
                await checkRevocation(holder.x509, authority.x509, responder.fetch),
            ).toEqual({ status: "unknown", reason: "bad_response" });
        }
    });

    it("rejects an answer about another certificate", async () => {
        const other = issue(authority, "Other Holder", { ocspUrl: URL });
        const responder = fakeResponder(authority);
        let answer: Buffer | null = null;
        await checkRevocation(other.x509, authority.x509, async (url, request) => {
            answer = await responder.fetch(url, request);
            return answer;
        });
        expect(readOcspResponse(answer as unknown as Buffer, holder.x509, authority.x509)).toEqual(
            { status: "unknown", reason: "bad_response" },
        );
    });

    it("says why it cannot tell", async () => {
        const responder = fakeResponder(authority);
        expect(await checkRevocation(holder.x509, null, responder.fetch)).toEqual({
            status: "unknown",
            reason: "no_issuer",
        });
        const silent = issue(authority, "No Responder Named");
        expect(await checkRevocation(silent.x509, authority.x509, responder.fetch)).toEqual({
            status: "unknown",
            reason: "no_responder",
        });
        expect(responder.requests).toEqual([]);

        expect(
            await checkRevocation(
                holder.x509,
                authority.x509,
                fakeResponder(authority, { down: true }).fetch,
            ),
        ).toEqual({ status: "unknown", reason: "unreachable" });
        resetRevocationCache();
        expect(
            await checkRevocation(
                holder.x509,
                authority.x509,
                fakeResponder(authority, { refuse: true }).fetch,
            ),
        ).toEqual({ status: "unknown", reason: "bad_response" });
        resetRevocationCache();
        expect(
            await checkRevocation(holder.x509, authority.x509, async () =>
                Buffer.from("<html>busy</html>"),
            ),
        ).toEqual({ status: "unknown", reason: "bad_response" });
    });

    it("does not take an old answer for a current one", async () => {
        // Past the time it says it is good until.
        const expired = fakeResponder(authority, {
            producedAt: new Date(Date.now() - 3 * 86_400_000),
            nextUpdate: new Date(Date.now() - 86_400_000),
        });
        expect(await checkRevocation(holder.x509, authority.x509, expired.fetch)).toEqual({
            status: "unknown",
            reason: "bad_response",
        });
        resetRevocationCache();
        // Names no expiry and is older than a week.
        const stale = fakeResponder(authority, {
            producedAt: new Date(Date.now() - 30 * 86_400_000),
        });
        expect(await checkRevocation(holder.x509, authority.x509, stale.fetch)).toEqual({
            status: "unknown",
            reason: "bad_response",
        });
        resetRevocationCache();
        const current = fakeResponder(authority, {
            producedAt: new Date(Date.now() - 3 * 86_400_000),
            nextUpdate: new Date(Date.now() + 86_400_000),
        });
        expect(
            (await checkRevocation(holder.x509, authority.x509, current.fetch)).status,
        ).toBe("good");
        resetRevocationCache();
        // A revocation does not go stale.
        const revoked = fakeResponder(authority, {
            producedAt: new Date(Date.now() - 30 * 86_400_000),
        });
        revoked.answers.set(serial, { revokedAt: new Date("2026-01-05T00:00:00Z") });
        expect(
            (await checkRevocation(holder.x509, authority.x509, revoked.fetch)).status,
        ).toBe("revoked");
    });

    it("remembers an answer instead of asking again", async () => {
        const responder = fakeResponder(authority);
        await checkRevocation(holder.x509, authority.x509, responder.fetch);
        await checkRevocation(holder.x509, authority.x509, responder.fetch);
        expect(responder.requests).toHaveLength(1);
    });
});
