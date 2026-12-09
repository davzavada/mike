/**
 * What the files list says about a document whose file carries electronic
 * signatures or document timestamps; null when it carries neither, which
 * includes files that were never checked. The counts come from the stored
 * file. Nothing checks the signatures here, and the sentence says so.
 */
export function signedLabel(
    signatureCount: number | null | undefined,
    timestampCount: number | null | undefined,
): string | null {
    const signatures = signatureCount ?? 0;
    const timestamps = timestampCount ?? 0;
    if (signatures < 1 && timestamps < 1) return null;
    if (signatures < 1) {
        return "Timestamped, without a signature. Validity is not checked here.";
    }
    if (signatures === 1) {
        return timestamps > 0
            ? "Electronically signed and timestamped. Validity is not checked here."
            : "Electronically signed. Validity is not checked here.";
    }
    return timestamps > 0
        ? `Electronically signed ${signatures} times and timestamped. Validity is not checked here.`
        : `Electronically signed ${signatures} times. Validity is not checked here.`;
}
