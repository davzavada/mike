import { describe, expect, it } from "vitest";
import { signedPdfBytes } from "../../__tests__/helpers/signedPdfBytes";
import { countPdfSignatures } from "../pdfSignatures";

describe("countPdfSignatures", () => {
    it("finds nothing in a file without signatures", () => {
        expect(countPdfSignatures(signedPdfBytes([]))).toEqual({
            signatures: 0,
            timestamps: 0,
        });
        expect(countPdfSignatures(new Uint8Array())).toEqual({
            signatures: 0,
            timestamps: 0,
        });
    });

    it("tells signatures from document timestamps", () => {
        const pdf = signedPdfBytes([
            "ETSI.CAdES.detached",
            "adbe.pkcs7.detached",
            "ETSI.RFC3161",
        ]);
        expect(countPdfSignatures(pdf)).toEqual({ signatures: 2, timestamps: 1 });
    });

    it("reads the kind whether it stands before or after the signature value", () => {
        const pdf = signedPdfBytes(["ETSI.RFC3161", "ETSI.CAdES.detached"], {
            subFilterFirst: false,
        });
        expect(countPdfSignatures(pdf)).toEqual({ signatures: 1, timestamps: 1 });
    });

    it("accepts a view into a larger buffer", () => {
        const pdf = signedPdfBytes(["ETSI.CAdES.detached"]);
        const padded = Buffer.concat([Buffer.alloc(7), pdf, Buffer.alloc(5)]);
        const view = new Uint8Array(padded.buffer, padded.byteOffset + 7, pdf.length);
        expect(countPdfSignatures(view)).toEqual({ signatures: 1, timestamps: 0 });
    });

    it.each([
        ["a placeholder that was never filled in", "/ByteRange [0 0 0 0]"],
        ["a range that runs past the file", "/ByteRange [0 20 40 999999]"],
        ["a range that does not start at the file's start", "/ByteRange [5 20 40 10]"],
        ["the words without a range", "/ByteRange is mentioned in this text"],
    ])("ignores %s", (_name, fragment) => {
        const pdf = Buffer.from(
            `%PDF-1.7\n1 0 obj\n<< /Type /Sig ${fragment} >>\nendobj\n${" ".repeat(60)}`,
            "latin1",
        );
        expect(countPdfSignatures(pdf)).toEqual({ signatures: 0, timestamps: 0 });
    });

    it("counts a signature once when its dictionary appears twice", () => {
        const pdf = signedPdfBytes(["ETSI.CAdES.detached"]);
        const dictionary = pdf.subarray(pdf.indexOf("2 0 obj"), pdf.indexOf("%%EOF"));
        // The copy stands before the original, so the original's byte range
        // still lies inside the file.
        const doubled = Buffer.concat([pdf, dictionary]);
        expect(countPdfSignatures(doubled)).toEqual({ signatures: 1, timestamps: 0 });
    });
});
