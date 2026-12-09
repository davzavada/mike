import { X509Certificate, createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
    TimestampError,
    readTimestampToken,
    requestTimestampForDigest,
    timestampAuthorityRoots,
} from "../signing.tsa";
import { fakeAuthority } from "./signingTestKit";

const digest = createHash("sha256").update("signed bytes").digest();

async function reasonOf(run: Promise<unknown>): Promise<string> {
    try {
        await run;
    } catch (error) {
        if (error instanceof TimestampError) return error.reason;
        throw error;
    }
    return "no error";
}

describe("requestTimestampForDigest", () => {
    it("returns the token and the authority's time", async () => {
        const authority = fakeAuthority({ time: new Date("2026-12-09T13:05:12Z") });
        const result = await requestTimestampForDigest(
            { url: "https://tsa.example/tsr" },
            "sha256",
            digest,
            authority.fetch,
        );
        expect(result.time.toISOString()).toBe("2026-12-09T13:05:12.000Z");
        expect(readTimestampToken(result.token).imprint.equals(digest)).toBe(true);
        expect(authority.requests[0].headers).toMatchObject({
            "Content-Type": "application/timestamp-query",
        });
        expect(authority.requests[0].headers.Authorization).toBeUndefined();
    });

    it("sends the user name and password as HTTP Basic", async () => {
        const authority = fakeAuthority();
        await requestTimestampForDigest(
            { url: "https://tsa.example/tsr", username: "demoTSA", password: "tajné" },
            "sha256",
            digest,
            authority.fetch,
        );
        expect(authority.requests[0].headers.Authorization).toBe(
            `Basic ${Buffer.from("demoTSA:tajné", "utf8").toString("base64")}`,
        );
    });

    it.each([
        ["refused credentials", { httpStatus: 401 }, "unauthorized"],
        ["an HTTP error", { httpStatus: 500 }, "rejected"],
        ["a refusal status", { pkiStatus: 2 }, "rejected"],
        [
            "credentials refused inside the answer",
            { pkiStatus: 2, statusText: "not authenticated" },
            "unauthorized",
        ],
        [
            "a refusal for another stated cause",
            { pkiStatus: 2, statusText: "unsupported hash algorithm" },
            "rejected",
        ],
        ["a token for other data", { wrongImprint: true }, "invalid_response"],
        ["a token for another request", { wrongNonce: true }, "invalid_response"],
        ["an answer that is not a token", { garbage: true }, "invalid_response"],
    ] as const)("reports %s", async (_name, options, reason) => {
        const authority = fakeAuthority(options);
        expect(
            await reasonOf(
                requestTimestampForDigest(
                    { url: "https://tsa.example/tsr" },
                    "sha256",
                    digest,
                    authority.fetch,
                ),
            ),
        ).toBe(reason);
    });

    it("reports an authority that cannot be reached", async () => {
        expect(
            await reasonOf(
                requestTimestampForDigest(
                    { url: "https://tsa.example/tsr" },
                    "sha256",
                    digest,
                    async () => {
                        throw new Error("connect ECONNREFUSED");
                    },
                ),
            ),
        ).toBe("unreachable");
    });
});

describe("timestampAuthorityRoots", () => {
    it("ships the PostSignum root the authority's servers chain to", () => {
        const roots = timestampAuthorityRoots().map((pem) => new X509Certificate(pem));
        // The fingerprint PostSignum publishes for "PostSignum Root QCA 4".
        expect(roots.map((root) => root.fingerprint256.replaceAll(":", ""))).toEqual([
            "AC7F7862E685C7A7D9826A58EA32D183D4893FCC8F8FD6D900C9769A987E77F0",
        ]);
        expect(roots[0].ca).toBe(true);
        expect(roots[0].subject).toContain("CN=PostSignum Root QCA 4");
    });
});
