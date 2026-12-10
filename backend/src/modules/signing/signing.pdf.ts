// Puts a PAdES signature, or a document timestamp, into a PDF.
//
// The PDF is never rewritten: the signature field is appended as an
// incremental update, so signatures the file already carries stay valid and
// a document can be signed or timestamped any number of times.

import { X509Certificate, createHash } from "node:crypto";
import {
    PDFArray,
    PDFDict,
    PDFDocument,
    PDFHexString,
    PDFInvalidObject,
    PDFName,
    PDFNumber,
    PDFRef,
    PDFString,
    type PDFPage,
    type TransformationMatrix,
} from "@cantoo/pdf-lib";
import { digestForKey, signDetached, type DigestName } from "./signing.cms";
import { children, decodeOid, readNode } from "./signing.der";
import type { SigningIdentity } from "./signing.pkcs12";
import { readTimestampToken } from "./signing.tsa";

export type PdfSigningFailure =
    /** The bytes are not a PDF the library can read. */
    | "unreadable"
    /** The PDF is encrypted; signing would need its password. */
    | "encrypted"
    /** The requested page does not exist. */
    | "page_out_of_range"
    /** The finished signature is larger than the space reserved for it. */
    | "signature_too_large";

export class PdfSigningError extends Error {
    constructor(
        readonly reason: PdfSigningFailure,
        options?: { cause?: unknown },
    ) {
        super(`PDF could not be signed: ${reason}`, options);
        this.name = "PdfSigningError";
    }
}

/**
 * Where the visible signature goes: fractions of the page as a reader sees
 * it (rotation applied), measured from its top-left corner.
 */
export type SignaturePlacement = {
    /** Zero-based. */
    pageIndex: number;
    x: number;
    y: number;
    width: number;
    height: number;
};

export type VisibleSignature = {
    placement: SignaturePlacement;
    /** Renders the appearance as a one-page PDF of the given size in points. */
    render(width: number, height: number): Promise<Uint8Array>;
};

/** Asks an authority for an RFC 3161 token over a SHA-256 digest. */
export type Timestamper = (sha256Digest: Buffer) => Promise<Buffer>;

const BYTE_RANGE_SLOT = "**********";
const FIELD_NAME_PREFIX = "Signature";
// Print + Locked: the widget prints with the page and cannot be moved.
const WIDGET_FLAGS = 132;

type Placeholder = {
    pdf: Buffer;
    /** Offset of the "/ByteRange [...]" value's "[". */
    byteRangeStart: number;
    byteRangeLength: number;
    /** Offset of the "<" that opens /Contents, and of the byte after ">". */
    contentsStart: number;
    contentsEnd: number;
};

function lastCrossReferenceIsStream(pdf: Uint8Array): boolean | null {
    const tail = Buffer.from(
        pdf.buffer,
        pdf.byteOffset + Math.max(0, pdf.byteLength - 2048),
        Math.min(2048, pdf.byteLength),
    ).toString("latin1");
    const match = /startxref\s+(\d+)\s*%%EOF\s*$/.exec(tail);
    if (!match) return null;
    const offset = Number(match[1]);
    if (!Number.isSafeInteger(offset) || offset >= pdf.byteLength) return null;
    const head = Buffer.from(
        pdf.buffer,
        pdf.byteOffset + offset,
        Math.min(16, pdf.byteLength - offset),
    ).toString("latin1");
    return !head.trimStart().startsWith("xref");
}

async function loadForUpdate(pdf: Uint8Array): Promise<PDFDocument> {
    let doc: PDFDocument;
    try {
        doc = await PDFDocument.load(pdf, {
            forIncrementalUpdate: true,
            updateMetadata: false,
            ignoreEncryption: true,
        });
    } catch (cause) {
        throw new PdfSigningError("unreadable", { cause });
    }
    if (doc.isEncrypted) throw new PdfSigningError("encrypted");
    return doc;
}

function textOf(value: unknown): string | null {
    if (value instanceof PDFString || value instanceof PDFHexString) {
        try {
            return value.decodeText();
        } catch {
            return null;
        }
    }
    return null;
}

/**
 * A dictionary entry when it has the expected type. Files in the wild put
 * other things there (a text field's /V is a string, a signature field's a
 * dictionary), and pdf-lib's typed lookup throws on those.
 */
function entryOf<T>(
    dict: PDFDict,
    name: string,
    type: Function & { prototype: T },
): T | undefined {
    const value = dict.lookup(PDFName.of(name));
    return value instanceof type ? (value as T) : undefined;
}

/** The form's top-level fields, as dictionaries. */
function topLevelFields(doc: PDFDocument): PDFDict[] {
    const acroForm = entryOf(doc.catalog, "AcroForm", PDFDict);
    const fields = acroForm && entryOf(acroForm, "Fields", PDFArray);
    if (!fields) return [];
    const dicts: PDFDict[] = [];
    for (let i = 0; i < fields.size(); i += 1) {
        const field = fields.lookup(i);
        if (field instanceof PDFDict) dicts.push(field);
    }
    return dicts;
}

function unusedFieldName(doc: PDFDocument): string {
    const taken = new Set(
        topLevelFields(doc).map((field) => textOf(field.get(PDFName.of("T")))),
    );
    for (let n = 1; ; n += 1) {
        const name = `${FIELD_NAME_PREFIX}${n}`;
        if (!taken.has(name)) return name;
    }
}

type WidgetBox = {
    page: PDFPage;
    /** The widget's /Rect in the page's own coordinates. */
    rect: [number, number, number, number];
    /** The appearance's size as the reader sees it. */
    width: number;
    height: number;
    /** Turns the upright appearance to match the page's rotation. */
    matrix: TransformationMatrix;
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export function widgetBox(doc: PDFDocument, placement: SignaturePlacement): WidgetBox {
    const pages = doc.getPages();
    const page = pages[placement.pageIndex];
    if (!page) throw new PdfSigningError("page_out_of_range");

    const crop = page.getCropBox();
    const rotation = ((page.getRotation().angle % 360) + 360) % 360;
    const quarterTurned = rotation === 90 || rotation === 270;
    const shownWidth = quarterTurned ? crop.height : crop.width;
    const shownHeight = quarterTurned ? crop.width : crop.height;

    const fx = clamp01(placement.x);
    const fy = clamp01(placement.y);
    const width = clamp01(Math.min(placement.width, 1 - fx)) * shownWidth;
    const height = clamp01(Math.min(placement.height, 1 - fy)) * shownHeight;
    // The box as the reader sees it, from the shown page's top-left corner.
    const left = fx * shownWidth;
    const top = fy * shownHeight;

    let x: number;
    let y: number;
    let w = width;
    let h = height;
    let matrix: TransformationMatrix = [1, 0, 0, 1, 0, 0];
    if (rotation === 90) {
        x = top;
        y = left;
        w = height;
        h = width;
        matrix = [0, 1, -1, 0, 0, 0];
    } else if (rotation === 180) {
        x = crop.width - left - width;
        y = top;
        matrix = [-1, 0, 0, -1, 0, 0];
    } else if (rotation === 270) {
        x = crop.width - top - height;
        y = crop.height - left - width;
        w = height;
        h = width;
        matrix = [0, -1, 1, 0, 0, 0];
    } else {
        x = left;
        y = crop.height - top - height;
    }
    const round = (value: number) => Math.round(value * 100) / 100;
    return {
        page,
        rect: [
            round(crop.x + x),
            round(crop.y + y),
            round(crop.x + x + w),
            round(crop.y + y + h),
        ],
        width,
        height,
        matrix,
    };
}

type PlaceholderOptions = {
    kind: "signature" | "timestamp";
    /** Bytes reserved for the CMS structure. */
    reservedBytes: number;
    signingTime?: Date;
    signerName?: string | null;
    reason?: string | null;
    location?: string | null;
    visible?: VisibleSignature | null;
};

async function addPlaceholder(
    pdf: Uint8Array,
    options: PlaceholderOptions,
): Promise<Placeholder> {
    const doc = await loadForUpdate(pdf);
    const context = doc.context;

    const byteRange = PDFArray.withContext(context);
    byteRange.push(PDFNumber.of(0));
    for (let i = 0; i < 3; i += 1) byteRange.push(PDFName.of(BYTE_RANGE_SLOT));

    const entries: Record<string, unknown> =
        options.kind === "timestamp"
            ? {
                  Type: "DocTimeStamp",
                  Filter: "Adobe.PPKLite",
                  SubFilter: "ETSI.RFC3161",
              }
            : {
                  Type: "Sig",
                  Filter: "Adobe.PPKLite",
                  SubFilter: "ETSI.CAdES.detached",
              };
    entries.ByteRange = byteRange;
    entries.Contents = PDFHexString.of("0".repeat(options.reservedBytes * 2));
    if (options.kind === "signature") {
        if (options.signingTime) entries.M = PDFString.fromDate(options.signingTime);
        if (options.signerName) entries.Name = PDFHexString.fromText(options.signerName);
        if (options.reason) entries.Reason = PDFHexString.fromText(options.reason);
        if (options.location)
            entries.Location = PDFHexString.fromText(options.location);
    }
    const signatureDict = context.obj(
        entries as Parameters<typeof context.obj>[0],
    ) as unknown as PDFDict;
    // Registered as opaque bytes: the dictionary must be written exactly as
    // serialized here (never inside an object stream), because the signature
    // is later patched into these bytes in place.
    const signatureBytes = new Uint8Array(signatureDict.sizeInBytes());
    signatureDict.copyBytesInto(signatureBytes, 0);
    const signatureRef = context.register(PDFInvalidObject.of(signatureBytes));

    let page = doc.getPages()[0];
    if (!page) throw new PdfSigningError("page_out_of_range");
    let rect: number[] = [0, 0, 0, 0];
    let appearanceRef: PDFRef;
    if (options.visible) {
        const box = widgetBox(doc, options.visible.placement);
        page = box.page;
        rect = box.rect;
        const rendered = await PDFDocument.load(
            await options.visible.render(box.width, box.height),
            { updateMetadata: false },
        );
        const [embedded] = await doc.embedPages(
            [rendered.getPage(0)],
            [undefined],
            [box.matrix],
        );
        appearanceRef = embedded.ref;
    } else {
        appearanceRef = context.register(
            context.formXObject([], { BBox: [0, 0, 0, 0], Resources: {} }),
        );
    }

    const widgetRef = context.register(
        context.obj({
            Type: "Annot",
            Subtype: "Widget",
            FT: "Sig",
            Rect: rect,
            V: signatureRef,
            T: PDFString.of(unusedFieldName(doc)),
            F: WIDGET_FLAGS,
            P: page.ref,
            AP: { N: appearanceRef },
        }),
    );

    const annotations = entryOf(page.node, "Annots", PDFArray);
    if (annotations) {
        annotations.push(widgetRef);
    } else {
        page.node.set(PDFName.of("Annots"), context.obj([widgetRef]));
    }

    const acroForm = doc.catalog.getOrCreateAcroForm();
    const flags = entryOf(acroForm.dict, "SigFlags", PDFNumber);
    // SignaturesExist | AppendOnly.
    acroForm.dict.set(
        PDFName.of("SigFlags"),
        PDFNumber.of((flags?.asNumber() ?? 0) | 3),
    );
    const fields = entryOf(acroForm.dict, "Fields", PDFArray);
    if (fields) {
        fields.push(widgetRef);
    } else {
        acroForm.dict.set(PDFName.of("Fields"), context.obj([widgetRef]));
    }

    const useObjectStreams = lastCrossReferenceIsStream(pdf);
    const saved = Buffer.from(
        await doc.save({
            ...(useObjectStreams === null ? {} : { useObjectStreams }),
            updateFieldAppearances: false,
            addDefaultPage: false,
        }),
    );

    // Only the appended update is searched: an earlier signature's
    // dictionary sits in the part that must not be touched.
    const dictOffset = saved.indexOf(signatureBytes, pdf.byteLength);
    if (dictOffset < 0) throw new PdfSigningError("unreadable");
    const dictText = Buffer.from(signatureBytes).toString("latin1");
    const byteRangeMatch = /\/ByteRange\s*(\[[^\]]*\])/.exec(dictText);
    const contentsMatch = /\/Contents\s*(<[0-9A-Fa-f]*>)/.exec(dictText);
    if (!byteRangeMatch || !contentsMatch) throw new PdfSigningError("unreadable");
    const contentsStart =
        dictOffset + contentsMatch.index + contentsMatch[0].indexOf("<");
    return {
        pdf: saved,
        byteRangeStart:
            dictOffset + byteRangeMatch.index + byteRangeMatch[0].indexOf("["),
        byteRangeLength: byteRangeMatch[1].length,
        contentsStart,
        contentsEnd: contentsStart + contentsMatch[1].length,
    };
}

/** Writes the real byte range and returns the two signed spans. */
function fixByteRange(placeholder: Placeholder): [Buffer, Buffer] {
    const { pdf, contentsStart, contentsEnd } = placeholder;
    const value = `[0 ${contentsStart} ${contentsEnd} ${pdf.length - contentsEnd}]`;
    if (value.length > placeholder.byteRangeLength)
        throw new PdfSigningError("unreadable");
    pdf.write(
        value.padEnd(placeholder.byteRangeLength, " "),
        placeholder.byteRangeStart,
        "latin1",
    );
    return [pdf.subarray(0, contentsStart), pdf.subarray(contentsEnd)];
}

function writeContents(placeholder: Placeholder, cms: Buffer): Buffer {
    const room = placeholder.contentsEnd - placeholder.contentsStart - 2;
    const hex = cms.toString("hex");
    if (hex.length > room) throw new PdfSigningError("signature_too_large");
    placeholder.pdf.write(
        hex.padEnd(room, "0"),
        placeholder.contentsStart + 1,
        "latin1",
    );
    return placeholder.pdf;
}

function digestSpans(digest: DigestName, spans: [Buffer, Buffer]): Buffer {
    return createHash(digest).update(spans[0]).update(spans[1]).digest();
}

// A signature timestamp or a document timestamp from a qualified authority
// is 3–8 kB with its certificates; the reserve is generous because a token
// that does not fit cannot be asked for again without paying for another.
const TIMESTAMP_RESERVE = 20_000;
const SIGNATURE_RESERVE = 4_000;

export type SignPdfOptions = {
    identity: SigningIdentity;
    signingTime: Date;
    signerName?: string | null;
    reason?: string | null;
    location?: string | null;
    visible?: VisibleSignature | null;
    /** Adds a signature timestamp (PAdES B-T) when given. */
    timestamper?: Timestamper | null;
};

export async function signPdf(
    pdf: Uint8Array,
    options: SignPdfOptions,
): Promise<Buffer> {
    const { identity } = options;
    const certificatesSize = [identity.certificate, ...identity.chain].reduce(
        (sum, certificate) => sum + certificate.length,
        0,
    );
    const placeholder = await addPlaceholder(pdf, {
        kind: "signature",
        reservedBytes:
            SIGNATURE_RESERVE +
            certificatesSize +
            (options.timestamper ? TIMESTAMP_RESERVE : 0),
        signingTime: options.signingTime,
        signerName: options.signerName,
        reason: options.reason,
        location: options.location,
        visible: options.visible,
    });
    const digest = digestForKey(identity.privateKey);
    const pending = signDetached({
        contentDigest: digestSpans(digest, fixByteRange(placeholder)),
        digest,
        identity,
    });
    const token = options.timestamper
        ? await options.timestamper(
              createHash("sha256").update(pending.signatureValue).digest(),
          )
        : null;
    return writeContents(placeholder, pending.finish(token));
}

/** Adds a document timestamp (PAdES DocTimeStamp) covering the whole file. */
export async function timestampPdf(
    pdf: Uint8Array,
    timestamper: Timestamper,
): Promise<Buffer> {
    const placeholder = await addPlaceholder(pdf, {
        kind: "timestamp",
        reservedBytes: TIMESTAMP_RESERVE,
    });
    const token = await timestamper(
        digestSpans("sha256", fixByteRange(placeholder)),
    );
    return writeContents(placeholder, token);
}

export type PdfSignatureInfo = {
    kind: "signature" | "timestamp";
    field_name: string | null;
    signer_name: string | null;
    /** The time the signer claimed, or the timestamp authority certified. */
    signed_at: string | null;
    /** A signature timestamp is attached, so `timestamped_at` is certified. */
    timestamped_at: string | null;
    reason: string | null;
    location: string | null;
};

function parsePdfDate(text: string | null): string | null {
    if (!text) return null;
    const match =
        /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([+\-Zz])(\d{2})?'?(\d{2})?'?)?/.exec(
            text,
        );
    if (!match) return null;
    const [, year, month, day, hour, minute, second, sign, zoneHour, zoneMinute] =
        match;
    let time = Date.UTC(
        Number(year),
        Number(month ?? "1") - 1,
        Number(day ?? "1"),
        Number(hour ?? "0"),
        Number(minute ?? "0"),
        Number(second ?? "0"),
    );
    if (sign === "+" || sign === "-") {
        const offset =
            (Number(zoneHour ?? "0") * 60 + Number(zoneMinute ?? "0")) * 60_000;
        time += sign === "+" ? -offset : offset;
    }
    return Number.isNaN(time) ? null : new Date(time).toISOString();
}

const OID_SIGNATURE_TIMESTAMP = "1.2.840.113549.1.9.16.2.14";

/** What the CMS in /Contents says: who signed, and any signature timestamp. */
function readCms(contents: Buffer): {
    signerName: string | null;
    timestampedAt: string | null;
} {
    const result = {
        signerName: null as string | null,
        timestampedAt: null as string | null,
    };
    try {
        const contentInfo = children(readNode(contents).value);
        const signedData = children(readNode(contentInfo[1].value).value);
        const certificates = signedData.find((node) => node.tag === 0xa0);
        const signerInfos = signedData[signedData.length - 1];
        const signerInfo = children(children(signerInfos.value)[0].value);
        const serial = children(signerInfo[1].value)[1]?.value;
        if (certificates && serial) {
            for (const node of children(certificates.value)) {
                const x509 = new X509Certificate(node.raw);
                const sameSerial =
                    BigInt(`0x${x509.serialNumber}`) ===
                    BigInt(`0x${serial.toString("hex") || "0"}`);
                if (!sameSerial) continue;
                const cn = /^CN=(.*)$/m.exec(x509.subject);
                result.signerName = cn ? cn[1] : x509.subject.split("\n").join(", ");
                break;
            }
        }
        const unsigned = signerInfo.find((node) => node.tag === 0xa1);
        if (unsigned) {
            for (const attr of children(unsigned.value)) {
                const [type, values] = children(attr.value);
                if (decodeOid(type.value) !== OID_SIGNATURE_TIMESTAMP) continue;
                const token = children(values.value)[0];
                result.timestampedAt = readTimestampToken(token.raw).time.toISOString();
            }
        }
    } catch {
        // An unreadable CMS leaves the fields empty; the listing still shows
        // that the document carries a signature.
    }
    return result;
}

/** One signature field as the file holds it, before anything is checked. */
export type PdfSignatureField = {
    kind: "signature" | "timestamp";
    fieldName: string | null;
    subFilter: string | null;
    /** /Name, /M, /Reason and /Location: what the signer wrote, unverified. */
    name: string | null;
    claimedTime: string | null;
    reason: string | null;
    location: string | null;
    /** The CMS or timestamp token in /Contents. */
    cms: Buffer | null;
    /** The two spans of the file the signature covers. */
    byteRange: [number, number, number, number] | null;
};

/** Every signature and document timestamp field of a PDF, in file order. */
export async function readPdfSignatureFields(
    pdf: Uint8Array,
): Promise<PdfSignatureField[]> {
    let doc: PDFDocument;
    try {
        doc = await PDFDocument.load(pdf, {
            updateMetadata: false,
            ignoreEncryption: true,
        });
    } catch (cause) {
        throw new PdfSigningError("unreadable", { cause });
    }
    const found: PdfSignatureField[] = [];
    const visit = (field: PDFDict, depth: number) => {
        const value = entryOf(field, "V", PDFDict);
        const type = field.get(PDFName.of("FT"));
        if (value && (type === PDFName.of("Sig") || value.has(PDFName.of("ByteRange")))) {
            const subFilter = value.get(PDFName.of("SubFilter"));
            const contents = value.get(PDFName.of("Contents"));
            const range = entryOf(value, "ByteRange", PDFArray);
            const numbers: number[] = [];
            if (range) {
                for (let i = 0; i < range.size(); i += 1) {
                    const entry = range.lookup(i);
                    if (entry instanceof PDFNumber) numbers.push(entry.asNumber());
                }
            }
            found.push({
                kind:
                    subFilter === PDFName.of("ETSI.RFC3161")
                        ? "timestamp"
                        : "signature",
                fieldName: textOf(field.get(PDFName.of("T"))),
                subFilter:
                    subFilter instanceof PDFName ? subFilter.decodeText() : null,
                name: textOf(value.get(PDFName.of("Name"))),
                claimedTime: parsePdfDate(textOf(value.get(PDFName.of("M")))),
                reason: textOf(value.get(PDFName.of("Reason"))),
                location: textOf(value.get(PDFName.of("Location"))),
                cms:
                    contents instanceof PDFHexString || contents instanceof PDFString
                        ? Buffer.from(contents.asBytes())
                        : null,
                byteRange:
                    numbers.length === 4 &&
                    numbers.every((n) => Number.isSafeInteger(n) && n >= 0)
                        ? (numbers as [number, number, number, number])
                        : null,
            });
        }
        if (depth >= 8) return;
        const kids = entryOf(field, "Kids", PDFArray);
        if (!kids) return;
        for (let i = 0; i < kids.size(); i += 1) {
            const kid = kids.lookup(i);
            if (kid instanceof PDFDict) visit(kid, depth + 1);
        }
    };
    for (const field of topLevelFields(doc)) visit(field, 0);
    return found;
}

/** The signatures and document timestamps a PDF already carries. */
export async function listPdfSignatures(pdf: Uint8Array): Promise<PdfSignatureInfo[]> {
    const found: PdfSignatureInfo[] = [];
    for (const field of await readPdfSignatureFields(pdf)) {
        let signerName = field.name;
        let signedAt = field.claimedTime;
        let timestampedAt: string | null = null;
        if (field.cms) {
            if (field.kind === "timestamp") {
                try {
                    timestampedAt = readTimestampToken(field.cms).time.toISOString();
                    signedAt = timestampedAt;
                } catch {
                    // Listed without a time.
                }
            } else {
                const cms = readCms(field.cms);
                signerName = cms.signerName ?? signerName;
                timestampedAt = cms.timestampedAt;
            }
        }
        found.push({
            kind: field.kind,
            field_name: field.fieldName,
            signer_name: field.kind === "timestamp" ? null : signerName,
            signed_at: signedAt,
            timestamped_at: timestampedAt,
            reason: field.reason,
            location: field.location,
        });
    }
    return found.sort((a, b) => (a.signed_at ?? "").localeCompare(b.signed_at ?? ""));
}
