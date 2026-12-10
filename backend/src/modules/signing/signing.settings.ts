// A user's signing setup: uploaded certificates, the timestamp authority and
// the look of a visible signature.
//
// The PKCS#12 file, a stored certificate password and the authority's
// password are encrypted before they reach the database and are never
// returned to the client: the API only ever describes them.

import { decryptString, encryptString } from "../../lib/mcp/client";
import { parseProfileImageDataUrl } from "../../lib/profileImage";
import {
    failure,
    internalFailure,
    ok,
    type ServiceResult,
} from "../../lib/serviceResult";
import type { Db } from "../../lib/supabase";
import {
    DEFAULT_SIGNATURE_STYLE,
    MAX_SIGNATURE_NOTE_LENGTH,
    type SignatureLayout,
    type SignatureStyle,
} from "./signing.appearance";
import {
    Pkcs12Error,
    describeCertificate,
    openPkcs12,
    type CertificateSummary,
    type SigningIdentity,
} from "./signing.pkcs12";
import {
    DEFAULT_TIMESTAMP_AUTHORITY_URL,
    type TimestampAuthority,
} from "./signing.tsa";

export const MAX_PKCS12_BYTES = 100 * 1024;
const MAX_CERTIFICATES = 10;

const CERTIFICATE_COLUMNS =
    "id, label, subject_name, subject_organization, issuer_name, serial_number, not_before, not_after, fingerprint_sha256, key_algorithm, qualified, qscd, created_at, encrypted_password";

export type CertificateView = CertificateSummary & {
    id: string;
    label: string;
    created_at: string;
    /** Signing does not ask for the password: it is stored, or the file has none. */
    password_stored: boolean;
    /** False for a file exported without a password. */
    has_password: boolean;
};

export type SigningSettingsView = {
    certificates: CertificateView[];
    timestamp: {
        /** The person's own authority; null while the default one is used. */
        url: string | null;
        /** The authority used while `url` is null. */
        default_url: string;
        username: string | null;
        password_stored: boolean;
    };
    /** Whether signatures get a timestamp without being asked each time. */
    add_timestamp: boolean;
    style: SignatureStyle;
    /** PNG or JPEG data URL, or null. */
    image: string | null;
};

type CertificateRow = Record<string, unknown>;

/**
 * What `encrypted_password` holds for a file that has no password: the
 * encryption of the empty string, which is the empty string.
 */
const NO_PASSWORD = "";

function certificateView(row: CertificateRow): CertificateView {
    return {
        id: row.id as string,
        label: row.label as string,
        subject_name: row.subject_name as string,
        subject_organization: (row.subject_organization as string | null) ?? null,
        issuer_name: row.issuer_name as string,
        serial_number: row.serial_number as string,
        not_before: new Date(row.not_before as string).toISOString(),
        not_after: new Date(row.not_after as string).toISOString(),
        fingerprint_sha256: row.fingerprint_sha256 as string,
        key_algorithm: row.key_algorithm as string,
        qualified: row.qualified === true,
        qscd: row.qscd === true,
        created_at: new Date(row.created_at as string).toISOString(),
        password_stored: typeof row.encrypted_password === "string",
        has_password: row.encrypted_password !== NO_PASSWORD,
    };
}

const PKCS12_DETAILS: Record<Pkcs12Error["reason"], string> = {
    wrong_password: "The certificate password is not correct.",
    invalid_file: "The file is not a PKCS#12 certificate (.p12 or .pfx).",
    no_private_key:
        "The file contains no private key. Export the certificate together with its private key.",
    no_certificate: "The file contains no certificate for its private key.",
    unsupported_key: "Only RSA and elliptic-curve keys can be used for signing.",
};

export function pkcs12Failure(error: Pkcs12Error) {
    return failure("validation", PKCS12_DETAILS[error.reason]);
}

// ---------------------------------------------------------------------------
// Style
// ---------------------------------------------------------------------------

const LAYOUTS: SignatureLayout[] = ["text", "image_and_text", "image"];

/** A stored or submitted style, with anything missing or odd set to the default. */
export function normalizeStyle(value: unknown): SignatureStyle {
    const input =
        value && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : {};
    const flag = (key: keyof SignatureStyle) =>
        typeof input[key] === "boolean"
            ? (input[key] as boolean)
            : (DEFAULT_SIGNATURE_STYLE[key] as boolean);
    // One line, cut to what a signature may carry, as the sign request is.
    const note = (key: "default_reason" | "default_location") =>
        typeof input[key] === "string"
            ? (input[key] as string)
                  .replace(/\s+/g, " ")
                  .trim()
                  .slice(0, MAX_SIGNATURE_NOTE_LENGTH)
                  .trimEnd()
            : "";
    const size = Number(input.font_size);
    return {
        layout: LAYOUTS.includes(input.layout as SignatureLayout)
            ? (input.layout as SignatureLayout)
            : DEFAULT_SIGNATURE_STYLE.layout,
        language: input.language === "en" ? "en" : input.language === "cs" ? "cs" : DEFAULT_SIGNATURE_STYLE.language,
        show_label: flag("show_label"),
        show_name: flag("show_name"),
        show_date: flag("show_date"),
        show_reason: flag("show_reason"),
        show_location: flag("show_location"),
        show_issuer: flag("show_issuer"),
        default_reason: note("default_reason"),
        default_location: note("default_location"),
        custom_text:
            typeof input.custom_text === "string"
                ? input.custom_text
                      .split("\n")
                      .slice(0, 3)
                      .map((line) => line.slice(0, 120))
                      .join("\n")
                : "",
        border: flag("border"),
        background: flag("background"),
        font_size:
            Number.isFinite(size) && size >= 5 && size <= 24
                ? Math.round(size * 2) / 2
                : DEFAULT_SIGNATURE_STYLE.font_size,
        color:
            typeof input.color === "string" && /^#[0-9a-f]{6}$/i.test(input.color)
                ? input.color.toLowerCase()
                : DEFAULT_SIGNATURE_STYLE.color,
    };
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

type SettingsRow = {
    tsa_url: string | null;
    tsa_username: string | null;
    encrypted_tsa_password: string | null;
    tsa_password_iv: string | null;
    tsa_password_tag: string | null;
    add_timestamp: boolean | null;
    style: unknown;
    signature_image: string | null;
};

const SETTINGS_COLUMNS =
    "tsa_url, tsa_username, encrypted_tsa_password, tsa_password_iv, tsa_password_tag, add_timestamp, style, signature_image";

async function loadSettingsRow(
    db: Db,
    userId: string,
): Promise<{ row: SettingsRow | null; error: unknown }> {
    const { data, error } = await db
        .from("user_signing_settings")
        .select(SETTINGS_COLUMNS)
        .eq("user_id", userId)
        .maybeSingle();
    return { row: (data as SettingsRow | null) ?? null, error };
}

export async function getSigningSettings(
    db: Db,
    userId: string,
): Promise<ServiceResult<SigningSettingsView>> {
    const { data: certificates, error: certificatesError } = await db
        .from("user_signing_certificates")
        .select(CERTIFICATE_COLUMNS)
        .eq("user_id", userId)
        .order("created_at", { ascending: true });
    if (certificatesError) return internalFailure(certificatesError);
    const { row, error } = await loadSettingsRow(db, userId);
    if (error) return internalFailure(error);
    return ok({
        certificates: ((certificates ?? []) as CertificateRow[]).map(certificateView),
        timestamp: {
            url: row?.tsa_url ?? null,
            default_url: DEFAULT_TIMESTAMP_AUTHORITY_URL,
            username: row?.tsa_username ?? null,
            password_stored: !!row?.encrypted_tsa_password,
        },
        add_timestamp: row?.add_timestamp !== false,
        style: normalizeStyle(row?.style),
        image: row?.signature_image ?? null,
    });
}

/** What signing needs from the settings, secrets decrypted. */
export type SigningPreferences = {
    /** The person's own authority, or the default one. */
    timestampAuthority: TimestampAuthority;
    /** Whether a signature gets a timestamp when the caller does not say. */
    addTimestamp: boolean;
    style: SignatureStyle;
    image: Buffer | null;
};

export async function loadSigningPreferences(
    db: Db,
    userId: string,
): Promise<ServiceResult<SigningPreferences>> {
    const { row, error } = await loadSettingsRow(db, userId);
    if (error) return internalFailure(error);
    const imageMatch = row?.signature_image
        ? /^data:image\/(?:png|jpeg);base64,(.+)$/.exec(row.signature_image)
        : null;
    return ok({
        timestampAuthority: row?.tsa_url
            ? {
                  url: row.tsa_url,
                  username: row.tsa_username,
                  password: decryptString(
                      row.encrypted_tsa_password,
                      row.tsa_password_iv,
                      row.tsa_password_tag,
                  ),
              }
            : { url: DEFAULT_TIMESTAMP_AUTHORITY_URL },
        addTimestamp: row?.add_timestamp !== false,
        style: normalizeStyle(row?.style),
        image: imageMatch ? Buffer.from(imageMatch[1], "base64") : null,
    });
}

// ---------------------------------------------------------------------------
// Certificates
// ---------------------------------------------------------------------------

export async function addCertificate(
    db: Db,
    userId: string,
    input: {
        file: Buffer;
        password: string;
        label: string | null;
        rememberPassword: boolean;
    },
): Promise<ServiceResult<CertificateView>> {
    if (input.file.length === 0 || input.file.length > MAX_PKCS12_BYTES)
        return failure(
            "validation",
            "The certificate file is too large. A .p12 or .pfx file is at most 100 KB.",
        );
    let summary: CertificateSummary;
    try {
        summary = describeCertificate(
            openPkcs12(input.file, input.password).certificate,
        );
    } catch (error) {
        if (error instanceof Pkcs12Error) return pkcs12Failure(error);
        return internalFailure(error);
    }

    const { count, error: countError } = await db
        .from("user_signing_certificates")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId);
    if (countError) return internalFailure(countError);
    if ((count ?? 0) >= MAX_CERTIFICATES)
        return failure(
            "conflict",
            "You have reached the limit of stored certificates. Remove one first.",
        );

    const file = encryptString(input.file.toString("base64"));
    // A file without a password has nothing to ask for, or to keep secret.
    const password =
        input.rememberPassword || input.password === ""
            ? encryptString(input.password)
            : null;
    const { data, error } = await db
        .from("user_signing_certificates")
        .upsert(
            {
                user_id: userId,
                label: (input.label?.trim() || summary.subject_name).slice(0, 120),
                encrypted_pkcs12: file.encrypted,
                pkcs12_iv: file.iv,
                pkcs12_tag: file.tag,
                encrypted_password: password?.encrypted ?? null,
                password_iv: password?.iv ?? null,
                password_tag: password?.tag ?? null,
                ...summary,
                // Uploading the same certificate again replaces the stored
                // file, so this is when the stored copy dates from.
                created_at: new Date().toISOString(),
            },
            { onConflict: "user_id,fingerprint_sha256" },
        )
        .select(CERTIFICATE_COLUMNS)
        .single();
    if (error || !data)
        return internalFailure(error ?? new Error("certificate_insert_returned_no_data"));
    return ok(certificateView(data as CertificateRow));
}

type StoredCertificate = {
    view: CertificateView;
    file: Buffer;
    storedPassword: string | null;
};

async function loadStoredCertificate(
    db: Db,
    userId: string,
    certificateId: string,
): Promise<ServiceResult<StoredCertificate>> {
    const { data, error } = await db
        .from("user_signing_certificates")
        .select(
            `${CERTIFICATE_COLUMNS}, encrypted_pkcs12, pkcs12_iv, pkcs12_tag, password_iv, password_tag`,
        )
        .eq("user_id", userId)
        .eq("id", certificateId)
        .maybeSingle();
    if (error) return internalFailure(error);
    if (!data) return failure("not_found", "Certificate not found");
    const row = data as CertificateRow;
    const file = decryptString(
        row.encrypted_pkcs12 as string,
        row.pkcs12_iv as string,
        row.pkcs12_tag as string,
    );
    if (!file)
        return failure(
            "conflict",
            "The stored certificate can no longer be read. Remove it and upload it again.",
        );
    return ok({
        view: certificateView(row),
        file: Buffer.from(file, "base64"),
        storedPassword:
            row.encrypted_password === NO_PASSWORD
                ? ""
                : decryptString(
                      row.encrypted_password as string | null,
                      row.password_iv as string | null,
                      row.password_tag as string | null,
                  ),
    });
}

/** Opens a stored certificate with the stored password, or the one given. */
export async function openStoredCertificate(
    db: Db,
    userId: string,
    certificateId: string,
    password: string | null,
): Promise<ServiceResult<{ identity: SigningIdentity; view: CertificateView }>> {
    const stored = await loadStoredCertificate(db, userId, certificateId);
    if (!stored.ok) return stored;
    const secret = password ?? stored.data.storedPassword;
    try {
        return ok({
            // With nothing given and nothing stored, the file may still be
            // one that has no password.
            identity: openPkcs12(stored.data.file, secret ?? ""),
            view: stored.data.view,
        });
    } catch (error) {
        if (error instanceof Pkcs12Error) {
            if (secret === null && error.reason === "wrong_password")
                return failure("validation", "Enter the certificate password.");
            return pkcs12Failure(error);
        }
        return internalFailure(error);
    }
}

export async function updateCertificate(
    db: Db,
    userId: string,
    certificateId: string,
    patch: { label?: string; password?: string | null },
): Promise<ServiceResult<CertificateView>> {
    const update: Record<string, unknown> = {};
    if (patch.label !== undefined) {
        const label = patch.label.trim().slice(0, 120);
        if (!label) return failure("validation", "Enter a name for the certificate.");
        update.label = label;
    }
    if (patch.password !== undefined) {
        if (patch.password === null) {
            // A file without a password keeps its mark: there is nothing to
            // forget, and without the mark signing would ask for a password.
            const stored = await loadStoredCertificate(db, userId, certificateId);
            if (!stored.ok) return stored;
            if (stored.data.view.has_password) {
                update.encrypted_password = null;
                update.password_iv = null;
                update.password_tag = null;
            } else if (Object.keys(update).length === 0) {
                return ok(stored.data.view);
            }
        } else {
            // Stored only once it is known to open the file.
            const opened = await openStoredCertificate(
                db,
                userId,
                certificateId,
                patch.password,
            );
            if (!opened.ok) return opened;
            const secret = encryptString(patch.password);
            update.encrypted_password = secret.encrypted;
            update.password_iv = secret.iv;
            update.password_tag = secret.tag;
        }
    }
    if (Object.keys(update).length === 0)
        return failure("validation", "Nothing to change.");
    const { data, error } = await db
        .from("user_signing_certificates")
        .update(update)
        .eq("user_id", userId)
        .eq("id", certificateId)
        .select(CERTIFICATE_COLUMNS)
        .maybeSingle();
    if (error) return internalFailure(error);
    if (!data) return failure("not_found", "Certificate not found");
    return ok(certificateView(data as CertificateRow));
}

export async function removeCertificate(
    db: Db,
    userId: string,
    certificateId: string,
): Promise<ServiceResult<{ removed: true }>> {
    const { data, error } = await db
        .from("user_signing_certificates")
        .delete()
        .eq("user_id", userId)
        .eq("id", certificateId)
        .select("id");
    if (error) return internalFailure(error);
    if (!data?.length) return failure("not_found", "Certificate not found");
    return ok({ removed: true });
}

// ---------------------------------------------------------------------------
// Timestamp authority and style
// ---------------------------------------------------------------------------

export type SigningSettingsPatch = {
    timestamp?: {
        url: string | null;
        username: string | null;
        /** Absent keeps the stored password; null removes it. */
        password?: string | null;
    };
    add_timestamp?: boolean;
    style?: SignatureStyle;
    /** A data URL, or null to remove the image. Absent keeps it. */
    image?: string | null;
};

function normalizeAuthorityUrl(value: string): string | null {
    let url: URL;
    try {
        url = new URL(value.trim());
    } catch {
        return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    url.hash = "";
    const text = url.toString();
    return text.length <= 500 ? text : null;
}

export async function saveSigningSettings(
    db: Db,
    userId: string,
    patch: SigningSettingsPatch,
): Promise<ServiceResult<SigningSettingsView>> {
    const update: Record<string, unknown> = {};
    if (patch.timestamp) {
        const { url, username, password } = patch.timestamp;
        if (url === null || !url.trim()) {
            update.tsa_url = null;
            update.tsa_username = null;
            update.encrypted_tsa_password = null;
            update.tsa_password_iv = null;
            update.tsa_password_tag = null;
        } else {
            const normalized = normalizeAuthorityUrl(url);
            if (!normalized)
                return failure(
                    "validation",
                    "Enter the timestamp authority's address as an http:// or https:// URL without a user name in it.",
                );
            update.tsa_url = normalized;
            update.tsa_username = username?.trim().slice(0, 200) || null;
            if (password !== undefined || !update.tsa_username) {
                const secret =
                    password && update.tsa_username ? encryptString(password) : null;
                update.encrypted_tsa_password = secret?.encrypted ?? null;
                update.tsa_password_iv = secret?.iv ?? null;
                update.tsa_password_tag = secret?.tag ?? null;
            }
        }
    }
    if (patch.add_timestamp !== undefined) update.add_timestamp = patch.add_timestamp;
    if (patch.style) update.style = normalizeStyle(patch.style);
    if (patch.image !== undefined) {
        if (patch.image === null) {
            update.signature_image = null;
        } else {
            const parsed = parseProfileImageDataUrl(patch.image, "signature image");
            if (!parsed.ok) return failure("validation", parsed.detail);
            if (parsed.contentType === "image/webp")
                return failure(
                    "validation",
                    "The signature image must be a PNG or JPEG image.",
                );
            update.signature_image = `data:${parsed.contentType};base64,${parsed.base64}`;
        }
    }
    if (Object.keys(update).length > 0) {
        const { error } = await db
            .from("user_signing_settings")
            .upsert(
                { user_id: userId, ...update, updated_at: new Date().toISOString() },
                { onConflict: "user_id" },
            );
        if (error) return internalFailure(error);
    }
    return getSigningSettings(db, userId);
}
