// Fixtures shared by the signing components' tests.

import type {
    SignatureStyle,
    SigningCertificate,
    SigningSettings,
} from "@/app/lib/mikeApi";
import { MikeApiError } from "@/app/lib/mikeApi";

export const STYLE: SignatureStyle = {
    layout: "text",
    language: "cs",
    show_label: true,
    show_name: true,
    show_date: true,
    show_reason: false,
    show_location: false,
    show_issuer: true,
    default_reason: "",
    default_location: "",
    custom_text: "",
    border: true,
    background: false,
    font_size: 9,
    color: "#1f2937",
};

export function certificate(
    overrides: Partial<SigningCertificate> = {},
): SigningCertificate {
    return {
        id: "11111111-1111-4111-8111-111111111111",
        label: "Jana Nováková",
        created_at: "2026-12-01T10:00:00.000Z",
        password_stored: false,
        has_password: true,
        subject_name: "Jana Nováková",
        subject_organization: null,
        issuer_name: "PostSignum Qualified CA 4",
        serial_number: "0A1B",
        not_before: "2026-01-01T00:00:00.000Z",
        not_after: "2099-01-01T00:00:00.000Z",
        fingerprint_sha256: "ab".repeat(32),
        key_algorithm: "RSA 2048",
        qualified: true,
        qscd: false,
        ...overrides,
    };
}

export function settings(overrides: Partial<SigningSettings> = {}): SigningSettings {
    return {
        certificates: [certificate()],
        timestamp: {
            url: null,
            default_url: "https://timestamp.sectigo.com/qualified",
            username: null,
            password_stored: false,
        },
        add_timestamp: true,
        style: STYLE,
        image: null,
        ...overrides,
    };
}

export function apiError(message: string, status = 400, code?: string): MikeApiError {
    return new MikeApiError({ message, status, code });
}

export const mfaError = () =>
    apiError("Verify first.", 403, "mfa_verification_required");
