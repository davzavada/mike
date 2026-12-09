import { describe, expect, it } from "vitest";
import { Pkcs12Error, describeCertificate, openPkcs12 } from "../signing.pkcs12";
import { makeIdentity, makePkcs12 } from "./signingTestKit";

function reasonOf(run: () => unknown): string {
    try {
        run();
    } catch (error) {
        if (error instanceof Pkcs12Error) return error.reason;
        throw error;
    }
    return "no error";
}

describe("openPkcs12", () => {
    const identity = makeIdentity("rsa", {
        organization: "Advokátní kancelář Příklad",
        qualified: true,
    });

    it.each(["aes256", "3des"] as const)(
        "opens a file protected with %s",
        (algorithm) => {
            const opened = openPkcs12(
                makePkcs12(identity, "heslo123", algorithm),
                "heslo123",
            );
            expect(opened.certificate.equals(identity.certificate)).toBe(true);
            expect(opened.chain.map((c) => c.toString("hex"))).toEqual([
                identity.ca.toString("hex"),
            ]);
            expect(opened.privateKey.asymmetricKeyType).toBe("rsa");
        },
    );

    it("says when the password is wrong", () => {
        const file = makePkcs12(identity, "heslo123");
        expect(reasonOf(() => openPkcs12(file, "jine"))).toBe("wrong_password");
    });

    it.each([
        ["the empty string", ""],
        ["no password bytes", undefined],
    ])("opens a file exported without a password, protected with %s", (_, protection) => {
        // The older 3DES protection is the one that tells the two apart.
        const file = makePkcs12(identity, protection, "3des");
        expect(openPkcs12(file, "").certificate.equals(identity.certificate)).toBe(true);
        expect(reasonOf(() => openPkcs12(file, "heslo123"))).toBe("wrong_password");
    });

    it("does not open a protected file with an empty password", () => {
        const file = makePkcs12(identity, "heslo123");
        expect(reasonOf(() => openPkcs12(file, ""))).toBe("wrong_password");
    });

    it("says when the file is not PKCS#12", () => {
        expect(reasonOf(() => openPkcs12(Buffer.from("not a certificate"), "x"))).toBe(
            "invalid_file",
        );
    });
});

describe("describeCertificate", () => {
    it("reads the names, validity and the qualified statements", () => {
        const identity = makeIdentity("rsa", {
            organization: "Advokátní kancelář Příklad",
            qualified: true,
        });
        const summary = describeCertificate(identity.certificate);
        expect(summary).toMatchObject({
            subject_name: "Mgr. Jiří Žluťoučký",
            subject_organization: "Advokátní kancelář Příklad",
            issuer_name: "Test Qualified CA",
            key_algorithm: "RSA 2048",
            qualified: true,
            qscd: true,
        });
        expect(summary.fingerprint_sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(Date.parse(summary.not_after)).toBeGreaterThan(Date.now());
    });

    it("does not call an ordinary certificate qualified", () => {
        const summary = describeCertificate(makeIdentity("ec").certificate);
        expect(summary).toMatchObject({
            key_algorithm: "EC prime256v1",
            qualified: false,
            qscd: false,
        });
    });
});
