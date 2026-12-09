import { PDFDocument } from "@cantoo/pdf-lib";
import { describe, expect, it } from "vitest";
import { countPdfSignatures } from "../../../lib/pdfSignatures";
import {
    DEFAULT_SIGNATURE_STYLE,
    renderAppearance,
} from "../signing.appearance";
import {
    PdfSigningError,
    listPdfSignatures,
    signPdf,
    timestampPdf,
    widgetBox,
    type Timestamper,
    type VisibleSignature,
} from "../signing.pdf";
import { requestTimestampForDigest } from "../signing.tsa";
import {
    embeddedSignatures,
    fakeAuthority,
    makeIdentity,
    makePdf,
} from "./signingTestKit";

const rsa = makeIdentity("rsa");
const ec = makeIdentity("ec", { subject: "EC Signer" });

function timestamper(time = new Date("2026-12-09T13:05:12Z")): Timestamper {
    const authority = fakeAuthority({ time });
    return async (digest) =>
        (
            await requestTimestampForDigest(
                { url: "https://tsa.example/tsr" },
                "sha256",
                digest,
                authority.fetch,
            )
        ).token;
}

const visible: VisibleSignature = {
    placement: { pageIndex: 1, x: 0.55, y: 0.82, width: 0.38, height: 0.1 },
    render: (width, height) =>
        renderAppearance(
            DEFAULT_SIGNATURE_STYLE,
            {
                signerName: "Mgr. Jiří Žluťoučký",
                issuerName: "Test Qualified CA",
                signingTime: new Date("2026-12-09T13:05:12Z"),
                timeZone: "Europe/Prague",
                reason: null,
                location: null,
                image: null,
            },
            width,
            height,
        ),
};

async function reasonOf(run: Promise<unknown>): Promise<string> {
    try {
        await run;
    } catch (error) {
        if (error instanceof PdfSigningError) return error.reason;
        throw error;
    }
    return "no error";
}

describe("signPdf", () => {
    it.each([
        ["cross-reference streams", true],
        ["a classic cross-reference table", false],
    ])("signs a PDF that uses %s", async (_name, objectStreams) => {
        const original = await makePdf({ objectStreams });
        const signed = await signPdf(original, {
            identity: rsa,
            signingTime: new Date(),
            signerName: "Mgr. Jiří Žluťoučký",
            visible,
        });

        // The original bytes are untouched: the signature is an update
        // appended after them.
        expect(signed.subarray(0, original.length).equals(Buffer.from(original))).toBe(true);
        expect(embeddedSignatures(signed)).toEqual([
            {
                kind: "signature",
                coveredLength: signed.length,
                digestMatches: true,
                signatureValid: true,
                signerSubject: "Mgr. Jiří Žluťoučký",
                hasSigningCertificateV2: true,
                hasSignatureTimestamp: false,
                certificateCount: 2,
            },
        ]);
        // Still a PDF other software can open, with its pages intact.
        const reopened = await PDFDocument.load(signed);
        expect(reopened.getPageCount()).toBe(2);
    });

    it("signs with an elliptic-curve key", async () => {
        const signed = await signPdf(await makePdf(), {
            identity: ec,
            signingTime: new Date(),
        });
        expect(embeddedSignatures(signed)).toMatchObject([
            { digestMatches: true, signatureValid: true, signerSubject: "EC Signer" },
        ]);
    });

    it("attaches a signature timestamp when asked", async () => {
        const signed = await signPdf(await makePdf(), {
            identity: rsa,
            signingTime: new Date(),
            timestamper: timestamper(),
        });
        expect(embeddedSignatures(signed)).toMatchObject([
            { signatureValid: true, hasSignatureTimestamp: true },
        ]);
        expect(await listPdfSignatures(signed)).toMatchObject([
            {
                kind: "signature",
                signer_name: "Mgr. Jiří Žluťoučký",
                timestamped_at: "2026-12-09T13:05:12.000Z",
            },
        ]);
    });

    it("keeps earlier signatures valid when the PDF is signed again", async () => {
        const first = await signPdf(await makePdf(), {
            identity: rsa,
            signingTime: new Date("2026-12-09T13:05:00Z"),
            reason: "Souhlasím s obsahem",
            location: "Praha",
            visible,
        });
        const second = await signPdf(first, {
            identity: ec,
            signingTime: new Date("2026-12-09T13:05:05Z"),
        });
        const stamped = await timestampPdf(second, timestamper());

        expect(stamped.subarray(0, first.length).equals(first)).toBe(true);
        const found = embeddedSignatures(stamped);
        expect(found.map((s) => [s.kind, s.digestMatches, s.signatureValid])).toEqual([
            ["signature", true, true],
            ["signature", true, true],
            ["timestamp", true, true],
        ]);
        expect(found.map((s) => s.coveredLength)).toEqual([
            first.length,
            second.length,
            stamped.length,
        ]);

        // The files list marks signed documents from this cheaper count; it
        // has to agree with what the parsed file says.
        expect(countPdfSignatures(stamped)).toEqual({ signatures: 2, timestamps: 1 });
        expect(countPdfSignatures(first)).toEqual({ signatures: 1, timestamps: 0 });

        const listed = await listPdfSignatures(stamped);
        expect(listed.map((s) => [s.kind, s.field_name, s.signer_name])).toEqual([
            ["signature", "Signature1", "Mgr. Jiří Žluťoučký"],
            ["signature", "Signature2", "EC Signer"],
            ["timestamp", "Signature3", null],
        ]);
        expect(listed[0]).toMatchObject({
            reason: "Souhlasím s obsahem",
            location: "Praha",
        });
    });

    it("refuses a page that does not exist", async () => {
        expect(
            await reasonOf(
                signPdf(await makePdf({ pages: 1 }), {
                    identity: rsa,
                    signingTime: new Date(),
                    visible,
                }),
            ),
        ).toBe("page_out_of_range");
    });

    it("refuses bytes that are not a PDF", async () => {
        expect(
            await reasonOf(
                signPdf(Buffer.from("plain text"), {
                    identity: rsa,
                    signingTime: new Date(),
                }),
            ),
        ).toBe("unreadable");
    });

    it("refuses an encrypted PDF", async () => {
        const doc = await PDFDocument.load(await makePdf());
        await doc.encrypt({ userPassword: "tajne", ownerPassword: "tajne" });
        const encrypted = await doc.save();
        expect(
            await reasonOf(
                signPdf(encrypted, { identity: rsa, signingTime: new Date() }),
            ),
        ).toBe("encrypted");
    });
});

describe("widgetBox", () => {
    const placement = { pageIndex: 0, x: 0.5, y: 0.8, width: 0.4, height: 0.1 };

    it.each([
        // A4 is 595 × 842 points; the box is given as the reader sees it.
        [0, [297.5, 84.2, 535.5, 168.4], [1, 0, 0, 1, 0, 0]],
        [90, [476, 421, 535.5, 757.8], [0, 1, -1, 0, 0, 0]],
        [180, [59.5, 673.6, 297.5, 757.8], [-1, 0, 0, -1, 0, 0]],
        [270, [59.5, 84.2, 119, 421], [0, -1, 1, 0, 0, 0]],
    ])("places the box on a page rotated by %i°", async (rotation, rect, matrix) => {
        const doc = await PDFDocument.load(await makePdf({ rotation }));
        const box = widgetBox(doc, placement);
        expect(box.rect).toEqual(rect);
        expect(box.matrix).toEqual(matrix);
        // The appearance is drawn upright at the size the reader sees.
        const quarter = rotation === 90 || rotation === 270;
        expect(box.width).toBeCloseTo(0.4 * (quarter ? 842 : 595));
        expect(box.height).toBeCloseTo(0.1 * (quarter ? 595 : 842));
    });

    it("keeps a box that runs past the edge on the page", async () => {
        const doc = await PDFDocument.load(await makePdf());
        const box = widgetBox(doc, { pageIndex: 0, x: 0.9, y: 0.95, width: 0.5, height: 0.5 });
        expect(box.rect[2]).toBeLessThanOrEqual(595);
        expect(box.rect[1]).toBeGreaterThanOrEqual(0);
    });
});

describe("listPdfSignatures", () => {
    it("finds nothing in an unsigned PDF", async () => {
        expect(await listPdfSignatures(await makePdf())).toEqual([]);
    });

    it("reads past the filled form fields of a real-world PDF", async () => {
        // A text field keeps a string in /V, where a signature field keeps a
        // dictionary. Contract templates with fill-in fields look like this.
        const doc = await PDFDocument.load(await makePdf({ objectStreams: false }));
        const form = doc.getForm();
        const name = form.createTextField("party.name");
        name.setText("Jan Novák");
        name.addToPage(doc.getPage(0), { x: 60, y: 600, width: 200, height: 24 });
        const filled = await doc.save({ useObjectStreams: false });

        expect(await listPdfSignatures(filled)).toEqual([]);

        const signed = await signPdf(filled, {
            identity: rsa,
            signingTime: new Date("2026-12-09T13:05:00Z"),
            signerName: "Test Signer",
        });
        const found = await listPdfSignatures(signed);
        expect(found.map((entry) => entry.kind)).toEqual(["signature"]);
        const [signature] = embeddedSignatures(signed);
        expect(signature.digestMatches).toBe(true);
        expect(signature.signatureValid).toBe(true);
    });
});
