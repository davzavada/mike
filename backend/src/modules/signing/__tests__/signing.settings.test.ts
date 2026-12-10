import { beforeEach, describe, expect, it, vi } from "vitest";
import { tableDb } from "../../../__tests__/helpers/tableDb";
import { DEFAULT_SIGNATURE_STYLE } from "../signing.appearance";
import {
    addCertificate,
    getSigningSettings,
    loadSigningPreferences,
    normalizeStyle,
    openStoredCertificate,
    removeCertificate,
    saveSigningSettings,
    updateCertificate,
} from "../signing.settings";
import { DEFAULT_TIMESTAMP_AUTHORITY_URL } from "../signing.tsa";
import { makeIdentity, makePkcs12 } from "./signingTestKit";

const USER = "11111111-1111-4111-8111-111111111111";
const identity = makeIdentity("rsa", { qualified: true });
const file = makePkcs12(identity, "heslo123");

// A 1×1 PNG.
const PNG_DATA_URL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

beforeEach(() => {
    vi.stubEnv("USER_API_KEYS_ENCRYPTION_SECRET", "test-secret");
});

function database() {
    return tableDb({ user_signing_certificates: [], user_signing_settings: [] });
}

function failureOf(result: { ok: boolean }) {
    return result.ok ? null : (result as { kind: string; detail?: string });
}

describe("certificates", () => {
    it("stores an uploaded certificate encrypted and describes it", async () => {
        const { db, tables } = database();
        const added = await addCertificate(db, USER, {
            file,
            password: "heslo123",
            label: null,
            rememberPassword: false,
        });
        expect(added).toMatchObject({
            ok: true,
            data: {
                label: "Mgr. Jiří Žluťoučký",
                subject_name: "Mgr. Jiří Žluťoučký",
                issuer_name: "Test Qualified CA",
                qualified: true,
                password_stored: false,
                has_password: true,
            },
        });

        const [row] = tables.user_signing_certificates;
        // Neither the file nor the password reaches the database in the clear.
        expect(row.encrypted_pkcs12).not.toContain(file.toString("base64").slice(0, 40));
        expect(row.encrypted_password).toBeNull();
        expect(JSON.stringify(row)).not.toContain("heslo123");

        const listed = await getSigningSettings(db, USER);
        expect(listed.ok && listed.data.certificates).toHaveLength(1);
        // What the client gets describes the certificate and nothing more.
        expect(JSON.stringify(listed)).not.toMatch(/encrypted|pkcs12|iv|tag/);
    });

    it.each([
        ["a wrong password", file, "jine", "The certificate password is not correct."],
        [
            "a file that is not PKCS#12",
            Buffer.from("hello"),
            "x",
            "The file is not a PKCS#12 certificate (.p12 or .pfx).",
        ],
    ])("refuses %s", async (_name, bytes, password, detail) => {
        const { db, tables } = database();
        const result = await addCertificate(db, USER, {
            file: bytes,
            password,
            label: null,
            rememberPassword: true,
        });
        expect(failureOf(result)).toEqual({ ok: false, kind: "validation", detail });
        expect(tables.user_signing_certificates).toHaveLength(0);
    });

    it("opens a certificate with the typed or the stored password", async () => {
        const { db, tables } = database();
        const added = await addCertificate(db, USER, {
            file,
            password: "heslo123",
            label: "Podpisový",
            rememberPassword: false,
        });
        const id = added.ok ? added.data.id : "";

        expect(failureOf(await openStoredCertificate(db, USER, id, null))).toMatchObject({
            kind: "validation",
            detail: "Enter the certificate password.",
        });
        expect(failureOf(await openStoredCertificate(db, USER, id, "jine"))).toMatchObject({
            detail: "The certificate password is not correct.",
        });
        const opened = await openStoredCertificate(db, USER, id, "heslo123");
        expect(opened.ok && opened.data.identity.certificate.equals(identity.certificate)).toBe(true);

        // Storing a password is refused unless it opens the file.
        expect(
            failureOf(await updateCertificate(db, USER, id, { password: "jine" })),
        ).toMatchObject({ kind: "validation" });
        const remembered = await updateCertificate(db, USER, id, { password: "heslo123" });
        expect(remembered).toMatchObject({ ok: true, data: { password_stored: true } });
        expect(JSON.stringify(tables.user_signing_certificates)).not.toContain("heslo123");
        expect((await openStoredCertificate(db, USER, id, null)).ok).toBe(true);

        const forgotten = await updateCertificate(db, USER, id, { password: null, label: " Nový " });
        expect(forgotten).toMatchObject({
            ok: true,
            data: { password_stored: false, label: "Nový" },
        });
    });

    it("takes a certificate exported without a password and never asks for one", async () => {
        const { db, tables } = database();
        const added = await addCertificate(db, USER, {
            file: makePkcs12(identity, ""),
            password: "",
            label: null,
            rememberPassword: false,
        });
        expect(added).toMatchObject({
            ok: true,
            data: { password_stored: true, has_password: false },
        });
        const id = added.ok ? added.data.id : "";
        expect(tables.user_signing_certificates[0].encrypted_password).toBe("");

        const opened = await openStoredCertificate(db, USER, id, null);
        expect(opened.ok && opened.data.identity.certificate.equals(identity.certificate)).toBe(true);

        // There is no password to forget, so the mark stays.
        expect(await updateCertificate(db, USER, id, { password: null })).toMatchObject({
            ok: true,
            data: { password_stored: true, has_password: false },
        });
        expect(
            await updateCertificate(db, USER, id, { password: null, label: "Bez hesla" }),
        ).toMatchObject({ ok: true, data: { label: "Bez hesla", has_password: false } });
        expect((await openStoredCertificate(db, USER, id, null)).ok).toBe(true);
    });

    it("refuses an empty password for a protected certificate", async () => {
        const { db } = database();
        expect(
            failureOf(
                await addCertificate(db, USER, {
                    file,
                    password: "",
                    label: null,
                    rememberPassword: true,
                }),
            ),
        ).toMatchObject({ detail: "The certificate password is not correct." });
    });

    it("keeps one person's certificates from another", async () => {
        const { db } = database();
        const added = await addCertificate(db, USER, {
            file,
            password: "heslo123",
            label: null,
            rememberPassword: true,
        });
        const id = added.ok ? added.data.id : "";
        const other = "22222222-2222-4222-8222-222222222222";
        expect(failureOf(await openStoredCertificate(db, other, id, null))).toMatchObject({
            kind: "not_found",
        });
        expect(failureOf(await removeCertificate(db, other, id))).toMatchObject({
            kind: "not_found",
        });
        expect(await removeCertificate(db, USER, id)).toEqual({
            ok: true,
            data: { removed: true },
        });
    });
});

describe("timestamp authority and style", () => {
    it("stores the authority with its password encrypted", async () => {
        const { db, tables } = database();
        const saved = await saveSigningSettings(db, USER, {
            timestamp: {
                url: " https://tsa.postsignum.cz:444/TSS/HttpTspServer/ ",
                username: "uzivatel",
                password: "tajne-heslo",
            },
        });
        expect(saved).toMatchObject({
            ok: true,
            data: {
                timestamp: {
                    url: "https://tsa.postsignum.cz:444/TSS/HttpTspServer/",
                    username: "uzivatel",
                    password_stored: true,
                },
            },
        });
        expect(JSON.stringify(tables.user_signing_settings)).not.toContain("tajne-heslo");
        expect(JSON.stringify(saved)).not.toContain("tajne-heslo");

        const preferences = await loadSigningPreferences(db, USER);
        expect(preferences.ok && preferences.data.timestampAuthority).toEqual({
            url: "https://tsa.postsignum.cz:444/TSS/HttpTspServer/",
            username: "uzivatel",
            password: "tajne-heslo",
        });
    });

    it.each(["ftp://tsa.example/", "tsa.example", "https://user:pw@tsa.example/"])(
        "refuses the address %s",
        async (url) => {
            const { db } = database();
            expect(
                failureOf(
                    await saveSigningSettings(db, USER, {
                        timestamp: { url, username: null },
                    }),
                ),
            ).toMatchObject({ kind: "validation" });
        },
    );

    it("goes back to the default authority when the address is removed", async () => {
        const { db } = database();
        await saveSigningSettings(db, USER, {
            timestamp: { url: "http://tsa.example/", username: "u", password: "p" },
        });
        const cleared = await saveSigningSettings(db, USER, {
            timestamp: { url: "", username: "u" },
        });
        expect(cleared).toMatchObject({
            ok: true,
            data: {
                timestamp: {
                    url: null,
                    default_url: DEFAULT_TIMESTAMP_AUTHORITY_URL,
                    username: null,
                    password_stored: false,
                },
            },
        });
        expect(await loadSigningPreferences(db, USER)).toMatchObject({
            ok: true,
            data: { timestampAuthority: { url: DEFAULT_TIMESTAMP_AUTHORITY_URL } },
        });
    });

    it("adds timestamps unless the person turns them off", async () => {
        const { db } = database();
        expect(await getSigningSettings(db, USER)).toMatchObject({
            ok: true,
            data: { add_timestamp: true },
        });
        expect(await loadSigningPreferences(db, USER)).toMatchObject({
            ok: true,
            data: { addTimestamp: true },
        });

        const off = await saveSigningSettings(db, USER, { add_timestamp: false });
        expect(off).toMatchObject({ ok: true, data: { add_timestamp: false } });
        expect(await loadSigningPreferences(db, USER)).toMatchObject({
            ok: true,
            data: { addTimestamp: false },
        });

        // Saving something else leaves the choice as it is.
        const later = await saveSigningSettings(db, USER, {
            timestamp: { url: "https://tsa.example/", username: null },
        });
        expect(later).toMatchObject({ ok: true, data: { add_timestamp: false } });
        const on = await saveSigningSettings(db, USER, { add_timestamp: true });
        expect(on).toMatchObject({ ok: true, data: { add_timestamp: true } });
    });

    it("stores the style and a PNG or JPEG image", async () => {
        const { db } = database();
        const saved = await saveSigningSettings(db, USER, {
            style: { ...DEFAULT_SIGNATURE_STYLE, layout: "image_and_text", color: "#0A3D91" },
            image: PNG_DATA_URL,
        });
        expect(saved).toMatchObject({
            ok: true,
            data: {
                style: { layout: "image_and_text", color: "#0a3d91" },
                image: PNG_DATA_URL,
            },
        });
        const preferences = await loadSigningPreferences(db, USER);
        expect(preferences.ok && preferences.data.image?.subarray(1, 4).toString()).toBe("PNG");

        expect(
            failureOf(
                await saveSigningSettings(db, USER, {
                    image: "data:image/svg+xml;base64,PHN2Zy8+",
                }),
            ),
        ).toMatchObject({ kind: "validation" });
        const removed = await saveSigningSettings(db, USER, { image: null });
        expect(removed.ok && removed.data.image).toBeNull();
    });
});

describe("normalizeStyle", () => {
    it("falls back to the defaults for anything missing or odd", () => {
        expect(normalizeStyle(null)).toEqual(DEFAULT_SIGNATURE_STYLE);
        expect(
            normalizeStyle({
                layout: "hologram",
                language: "de",
                font_size: 400,
                color: "red",
                show_date: "yes",
                custom_text: `${"x".repeat(200)}\n2\n3\n4`,
            }),
        ).toEqual({
            ...DEFAULT_SIGNATURE_STYLE,
            custom_text: `${"x".repeat(120)}\n2\n3`,
        });
    });

    it("keeps a default reason and place as one line, no longer than a signature carries", () => {
        expect(
            normalizeStyle({
                default_reason: "  Souhlasím\ns obsahem  ",
                default_location: `${"P".repeat(199)} raha`,
            }),
        ).toMatchObject({
            default_reason: "Souhlasím s obsahem",
            default_location: "P".repeat(199),
        });
        expect(
            normalizeStyle({ default_reason: 7, default_location: null }),
        ).toMatchObject({ default_reason: "", default_location: "" });
    });

    it("keeps valid choices", () => {
        expect(
            normalizeStyle({
                layout: "image",
                language: "en",
                font_size: 11.3,
                color: "#ABCDEF",
                border: false,
            }),
        ).toMatchObject({
            layout: "image",
            language: "en",
            font_size: 11.5,
            color: "#abcdef",
            border: false,
        });
    });
});
