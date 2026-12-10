/**
 * The name a signed or timestamped PDF is downloaded under:
 * "Contract.pdf" → "Contract (signed).pdf", in the signature's language.
 * The same rule the server applies to a signed copy (`copyFilename`).
 */
export function signedFilename(
    filename: string,
    kind: "sign" | "timestamp",
    language: "cs" | "en",
): string {
    const stem =
        filename
            .replace(/[\u0000-\u001f\u007f/\\]/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .replace(/\.[A-Za-z0-9]{1,5}$/, "")
            .slice(0, 180)
            .replace(/[. ]+$/, "") || "Document";
    const suffix =
        language === "cs"
            ? kind === "sign"
                ? "podepsáno"
                : "s časovým razítkem"
            : kind === "sign"
              ? "signed"
              : "timestamped";
    return `${stem} (${suffix}).pdf`;
}
