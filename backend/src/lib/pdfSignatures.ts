// Counts the electronic signatures a PDF carries without parsing the file.
//
// A signature dictionary cannot sit in a compressed object stream: its
// /ByteRange names byte offsets in the file itself, and the signature value
// fills the gap between the two ranges. Looking for /ByteRange in the raw
// bytes therefore finds every signature, in a file of any size, at the cost
// of one scan. The count says the file carries a signature. Whether the
// signature is valid is a separate question this does not answer.

export type PdfSignatureCounts = {
    /** Signatures made with a certificate. */
    signatures: number;
    /** Document timestamps (RFC 3161), which name no signer. */
    timestamps: number;
};

const MARKER = Buffer.from("/ByteRange", "latin1");
const RANGE = /^\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/;
const SUB_FILTER = /\/SubFilter\s*\/([A-Za-z0-9.]+)/;
/** A signature object larger than this is read only up to this many bytes. */
const MAX_OBJECT_BYTES = 2 * 1024 * 1024;

export function countPdfSignatures(pdf: Uint8Array): PdfSignatureCounts {
    const bytes = Buffer.isBuffer(pdf)
        ? pdf
        : Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength);
    const counts: PdfSignatureCounts = { signatures: 0, timestamps: 0 };
    const seen = new Set<string>();
    for (
        let at = bytes.indexOf(MARKER);
        at !== -1;
        at = bytes.indexOf(MARKER, at + MARKER.length)
    ) {
        const match = RANGE.exec(bytes.toString("latin1", at, at + 160));
        if (!match) continue;
        const [start, firstLength, secondStart, secondLength] = match
            .slice(1)
            .map(Number);
        // A placeholder that was never filled in has zeros here, and a range
        // that runs past the file is not a signature over this file.
        if (
            start !== 0 ||
            firstLength <= 0 ||
            secondStart <= firstLength ||
            secondStart + secondLength > bytes.length
        )
            continue;
        const key = `${firstLength}:${secondStart}:${secondLength}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const subFilter = SUB_FILTER.exec(signatureObject(bytes, at))?.[1];
        if (subFilter === "ETSI.RFC3161") counts.timestamps += 1;
        else counts.signatures += 1;
    }
    return counts;
}

/**
 * The text of the object a /ByteRange stands in, without the signature
 * value, so the /SubFilter read is this signature's and not a neighbour's.
 */
function signatureObject(bytes: Buffer, at: number): string {
    const objectStart = bytes.lastIndexOf("obj", at, "latin1");
    const objectEnd = bytes.indexOf("endobj", at, "latin1");
    const from = objectStart === -1 ? at : objectStart;
    const to = Math.min(
        objectEnd === -1 ? bytes.length : objectEnd,
        from + MAX_OBJECT_BYTES,
    );
    // The value is hex and runs to tens of kilobytes; the dictionary's other
    // entries stand before it or after it, depending on who wrote the file.
    return bytes.toString("latin1", from, to).replace(/<[0-9A-Fa-f\s]{64,}>/g, "");
}
