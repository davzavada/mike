// Draws the visible part of a signature: a small one-page PDF the signing
// step embeds as the signature field's appearance. The look comes from the
// user's saved style (which lines to show, an optional image, border, colour).

import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, rgb, type PDFFont, type PDFImage } from "@cantoo/pdf-lib";

export type SignatureLayout = "text" | "image_and_text" | "image";

/** The longest reason or place a signature carries, typed when signing or stored as a default. */
export const MAX_SIGNATURE_NOTE_LENGTH = 200;

export type SignatureStyle = {
    layout: SignatureLayout;
    language: "cs" | "en";
    show_label: boolean;
    show_name: boolean;
    show_date: boolean;
    show_reason: boolean;
    show_location: boolean;
    show_issuer: boolean;
    /**
     * What the Sign dialog starts with as the reason and the place while
     * their line is shown. The person can still change either per signature.
     */
    default_reason: string;
    default_location: string;
    /** A free line under the name, e.g. a title or a bar registration number. */
    custom_text: string;
    border: boolean;
    background: boolean;
    /** Largest text size in points; the text shrinks to fit the box. */
    font_size: number;
    /** Text and border colour, "#rrggbb". */
    color: string;
};

export const DEFAULT_SIGNATURE_STYLE: SignatureStyle = {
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

export type AppearanceContent = {
    signerName: string;
    issuerName: string;
    signingTime: Date;
    timeZone: string;
    reason: string | null;
    location: string | null;
    /** PNG or JPEG bytes for the image layouts. */
    image: Uint8Array | null;
};

const LABELS = {
    cs: {
        signed: "Elektronicky podepsáno",
        date: "Datum",
        reason: "Důvod",
        location: "Místo",
        issuer: "Vydavatel",
    },
    en: {
        signed: "Digitally signed",
        date: "Date",
        reason: "Reason",
        location: "Location",
        issuer: "Issuer",
    },
} as const;

const FONT_DIR = path.resolve(__dirname, "../../../assets/fonts");
let fontFiles: Promise<{ regular: Buffer; bold: Buffer }> | null = null;

function loadFontFiles() {
    fontFiles ??= Promise.all([
        readFile(path.join(FONT_DIR, "Inter-Regular.ttf")),
        readFile(path.join(FONT_DIR, "Inter-SemiBold.ttf")),
    ]).then(([regular, bold]) => ({ regular, bold }));
    // A failed read must not be cached: the next signature tries again.
    fontFiles.catch(() => {
        fontFiles = null;
    });
    return fontFiles;
}

/** "9. 12. 2026 14:05:12 +01:00" in the given time zone. */
export function formatSigningTime(
    time: Date,
    timeZone: string,
    language: "cs" | "en",
): string {
    const format = (zone: string) =>
        new Intl.DateTimeFormat("en-GB", {
            timeZone: zone,
            year: "numeric",
            month: "numeric",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23",
            timeZoneName: "longOffset",
        }).formatToParts(time);
    let parts: Intl.DateTimeFormatPart[];
    try {
        parts = format(timeZone);
    } catch {
        parts = format("UTC");
    }
    const part = (type: Intl.DateTimeFormatPartTypes) =>
        parts.find((p) => p.type === type)?.value ?? "";
    const offset = part("timeZoneName").replace(/^(GMT|UTC)/, "") || "+00:00";
    const clock = `${part("hour")}:${part("minute")}:${part("second")}`;
    const date =
        language === "cs"
            ? `${Number(part("day"))}. ${Number(part("month"))}. ${part("year")}`
            : `${part("year")}-${part("month").padStart(2, "0")}-${part("day").padStart(2, "0")}`;
    return `${date} ${clock} ${offset}`;
}

type Line = { text: string; bold: boolean };

export function appearanceLines(
    style: SignatureStyle,
    content: AppearanceContent,
): Line[] {
    const labels = LABELS[style.language];
    const lines: Line[] = [];
    if (style.show_label) lines.push({ text: labels.signed, bold: false });
    if (style.show_name && content.signerName)
        lines.push({ text: content.signerName, bold: true });
    for (const custom of style.custom_text.split("\n")) {
        if (custom.trim()) lines.push({ text: custom.trim(), bold: false });
    }
    if (style.show_date) {
        lines.push({
            text: `${labels.date}: ${formatSigningTime(content.signingTime, content.timeZone, style.language)}`,
            bold: false,
        });
    }
    if (style.show_reason && content.reason)
        lines.push({ text: `${labels.reason}: ${content.reason}`, bold: false });
    if (style.show_location && content.location)
        lines.push({
            text: `${labels.location}: ${content.location}`,
            bold: false,
        });
    if (style.show_issuer && content.issuerName)
        lines.push({
            text: `${labels.issuer}: ${content.issuerName}`,
            bold: false,
        });
    return lines;
}

function parseColor(hex: string) {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!match) return rgb(0.12, 0.16, 0.22);
    return rgb(
        parseInt(match[1], 16) / 255,
        parseInt(match[2], 16) / 255,
        parseInt(match[3], 16) / 255,
    );
}

/** Drops characters the font has no glyph for, so drawing never throws. */
function drawable(text: string, font: PDFFont): string {
    const known = new Set(font.getCharacterSet());
    return Array.from(text.normalize("NFC"))
        .map((char) => (known.has(char.codePointAt(0)!) ? char : " "))
        .join("")
        .replace(/\s+/g, " ")
        .trim();
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
    const rows: string[] = [];
    let row = "";
    for (const word of text.split(" ")) {
        const candidate = row ? `${row} ${word}` : word;
        if (row && font.widthOfTextAtSize(candidate, size) > width) {
            rows.push(row);
            row = word;
        } else {
            row = candidate;
        }
    }
    if (row) rows.push(row);
    return rows;
}

const LINE_HEIGHT = 1.28;
const MIN_FONT_SIZE = 3;

type Laid = { rows: { text: string; font: PDFFont }[]; size: number };

function layoutText(
    lines: Line[],
    fonts: { regular: PDFFont; bold: PDFFont },
    maxSize: number,
    width: number,
    height: number,
): Laid {
    for (let size = maxSize; ; size -= 0.25) {
        const rows = lines.flatMap((line) => {
            const font = line.bold ? fonts.bold : fonts.regular;
            return wrap(line.text, font, size, width).map((text) => ({ text, font }));
        });
        const fits =
            rows.length * size * LINE_HEIGHT <= height &&
            rows.every((row) => row.font.widthOfTextAtSize(row.text, size) <= width);
        if (fits || size <= MIN_FONT_SIZE) return { rows, size };
    }
}

function drawImageContained(
    page: ReturnType<PDFDocument["addPage"]>,
    image: PDFImage,
    box: { x: number; y: number; width: number; height: number },
) {
    const scale = Math.min(box.width / image.width, box.height / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    page.drawImage(image, {
        x: box.x + (box.width - width) / 2,
        y: box.y + (box.height - height) / 2,
        width,
        height,
    });
}

async function embedImage(doc: PDFDocument, bytes: Uint8Array): Promise<PDFImage | null> {
    try {
        const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
        return isPng ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    } catch {
        // An image the PDF library cannot read costs the picture, not the
        // signature.
        return null;
    }
}

/**
 * Renders the appearance as a one-page PDF of `width` × `height` points.
 */
export async function renderAppearance(
    style: SignatureStyle,
    content: AppearanceContent,
    width: number,
    height: number,
): Promise<Uint8Array> {
    const doc = await PDFDocument.create({ updateMetadata: false });
    // The font library is published as an ES module only.
    const { default: fontkit } = await import("@cantoo/fontkit");
    doc.registerFontkit(fontkit);
    const page = doc.addPage([width, height]);
    const color = parseColor(style.color);

    if (style.background) {
        page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(1, 1, 1) });
    }
    if (style.border) {
        const line = Math.min(0.75, Math.min(width, height) / 20);
        page.drawRectangle({
            x: line / 2,
            y: line / 2,
            width: width - line,
            height: height - line,
            borderColor: color,
            borderWidth: line,
        });
    }

    const padding = Math.min(6, Math.min(width, height) * 0.1);
    const inner = {
        x: padding,
        y: padding,
        width: Math.max(1, width - 2 * padding),
        height: Math.max(1, height - 2 * padding),
    };

    const image =
        style.layout !== "text" && content.image
            ? await embedImage(doc, content.image)
            : null;
    let textBox = inner;
    if (image && style.layout === "image") {
        drawImageContained(page, image, inner);
        return doc.save({ useObjectStreams: false });
    }
    if (image) {
        const imageWidth = inner.width * 0.38;
        drawImageContained(page, image, { ...inner, width: imageWidth });
        const gap = padding;
        textBox = {
            ...inner,
            x: inner.x + imageWidth + gap,
            width: Math.max(1, inner.width - imageWidth - gap),
        };
    }

    const files = await loadFontFiles();
    const fonts = {
        regular: await doc.embedFont(files.regular, { subset: true }),
        bold: await doc.embedFont(files.bold, { subset: true }),
    };
    const lines = appearanceLines(style, content)
        .map((line) => ({
            ...line,
            text: drawable(line.text, line.bold ? fonts.bold : fonts.regular),
        }))
        .filter((line) => line.text);
    if (lines.length > 0) {
        const laid = layoutText(
            lines,
            fonts,
            style.font_size,
            textBox.width,
            textBox.height,
        );
        const rowHeight = laid.size * LINE_HEIGHT;
        const blockHeight = laid.rows.length * rowHeight;
        // Vertically centred block; each row's baseline sits ~0.8 em down.
        let y = textBox.y + (textBox.height + blockHeight) / 2 - laid.size * 0.95;
        for (const row of laid.rows) {
            page.drawText(row.text, {
                x: textBox.x,
                y,
                size: laid.size,
                font: row.font,
                color,
            });
            y -= rowHeight;
        }
    }
    return doc.save({ useObjectStreams: false });
}
