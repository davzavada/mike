// Signing and timestamping a PDF that is not stored.
//
// The Signing page sends a file from the person's computer. It is signed in
// memory and the signed bytes go straight back: no document row, no version,
// nothing in storage. The file's name never reaches the server, so the audit
// event says that a signature was made and with which certificate, and
// nothing about the file.

import { recordAudit } from "../../lib/audit";
import { failure, ok, type ServiceResult } from "../../lib/serviceResult";
import type { Db } from "../../lib/supabase";
import {
    signPdfBytes,
    signingFailure,
    timestamperFor,
    type SignPdfInput,
} from "./signing.documents";
import { timestampPdf } from "./signing.pdf";
import { loadSigningPreferences } from "./signing.settings";

/**
 * The largest PDF signed without storing it. The file arrives base64-encoded
 * in a JSON body, which the application caps at 50 MB, so the limit sits
 * under three quarters of that. Larger files are signed from a project.
 */
export const MAX_UNSAVED_PDF_BYTES = 30 * 1024 * 1024;

type Caller = { userId: string; userEmail: string | undefined };

/** A PDF's header may follow a little leading junk, as readers allow. */
function looksLikePdf(bytes: Uint8Array): boolean {
    return Buffer.from(
        bytes.buffer,
        bytes.byteOffset,
        Math.min(bytes.byteLength, 1024),
    ).includes("%PDF-");
}

function checkFile(pdf: Uint8Array): ServiceResult<null> {
    if (pdf.byteLength > MAX_UNSAVED_PDF_BYTES)
        return failure(
            "validation",
            "This PDF is too large to sign here. Files up to 30 MB can be signed without saving them.",
        );
    if (!looksLikePdf(pdf))
        return failure(
            "validation",
            "This file is not a PDF, so it cannot be signed.",
        );
    return ok(null);
}

export type SignedFileResult = { pdf: Buffer };

/** Signs a PDF from the person's computer and returns it without storing it. */
export async function signUnsavedPdf(
    db: Db,
    caller: Caller,
    input: SignPdfInput & { pdf: Uint8Array },
): Promise<ServiceResult<SignedFileResult>> {
    const checked = checkFile(input.pdf);
    if (!checked.ok) return checked;
    const { pdf, ...options } = input;
    const produced = await signPdfBytes(db, caller.userId, pdf, options);
    if (!produced.ok) return produced;
    const { signed, certificate } = produced.data;
    await recordAudit(db, {
        userId: caller.userId,
        userEmail: caller.userEmail,
        action: "file.signed",
        surface: "signing",
        detail: {
            certificate_subject: certificate.subject_name,
            certificate_serial: certificate.serial_number,
            qualified_certificate: certificate.qualified,
            timestamped: input.timestamp,
            stored: false,
        },
    });
    return ok({ pdf: signed });
}

/** Adds a document timestamp to a PDF from the person's computer. */
export async function timestampUnsavedPdf(
    db: Db,
    caller: Caller,
    input: { pdf: Uint8Array },
): Promise<ServiceResult<SignedFileResult>> {
    const checked = checkFile(input.pdf);
    if (!checked.ok) return checked;
    const preferences = await loadSigningPreferences(db, caller.userId);
    if (!preferences.ok) return preferences;
    let stamped: Buffer;
    try {
        stamped = await timestampPdf(
            input.pdf,
            timestamperFor(preferences.data.timestampAuthority),
        );
    } catch (error) {
        return signingFailure(error);
    }
    await recordAudit(db, {
        userId: caller.userId,
        userEmail: caller.userEmail,
        action: "file.timestamped",
        surface: "signing",
        detail: { stored: false },
    });
    return ok({ pdf: stamped });
}
