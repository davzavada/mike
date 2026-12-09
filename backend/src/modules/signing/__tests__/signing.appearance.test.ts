import { PDFDocument } from "@cantoo/pdf-lib";
import { describe, expect, it } from "vitest";
import {
    DEFAULT_SIGNATURE_STYLE,
    appearanceLines,
    formatSigningTime,
    renderAppearance,
    type AppearanceContent,
} from "../signing.appearance";

const content: AppearanceContent = {
    signerName: "Mgr. Jiří Žluťoučký",
    issuerName: "PostSignum Qualified CA 4",
    signingTime: new Date("2026-12-09T13:05:12Z"),
    timeZone: "Europe/Prague",
    reason: "Souhlasím s obsahem",
    location: "Praha",
    image: null,
};

// A 1×1 PNG.
const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
);

describe("formatSigningTime", () => {
    it("writes local time with its offset", () => {
        const time = new Date("2026-12-09T13:05:12Z");
        expect(formatSigningTime(time, "Europe/Prague", "cs")).toBe(
            "9. 12. 2026 14:05:12 +01:00",
        );
        expect(formatSigningTime(time, "Europe/Prague", "en")).toBe(
            "2026-12-09 14:05:12 +01:00",
        );
        expect(formatSigningTime(new Date("2026-07-01T10:00:00Z"), "Europe/Prague", "cs")).toBe(
            "1. 7. 2026 12:00:00 +02:00",
        );
    });

    it("falls back to UTC for a zone it does not know", () => {
        expect(formatSigningTime(new Date("2026-12-09T13:05:12Z"), "Mars/Olympus", "en")).toBe(
            "2026-12-09 13:05:12 +00:00",
        );
    });
});

describe("appearanceLines", () => {
    it("shows the lines the style turns on, in the style's language", () => {
        const lines = appearanceLines(
            {
                ...DEFAULT_SIGNATURE_STYLE,
                show_reason: true,
                show_location: true,
                custom_text: "advokát\nev. č. ČAK 12345",
            },
            content,
        );
        expect(lines.map((line) => line.text)).toEqual([
            "Elektronicky podepsáno",
            "Mgr. Jiří Žluťoučký",
            "advokát",
            "ev. č. ČAK 12345",
            "Datum: 9. 12. 2026 14:05:12 +01:00",
            "Důvod: Souhlasím s obsahem",
            "Místo: Praha",
            "Vydavatel: PostSignum Qualified CA 4",
        ]);
        expect(lines.filter((line) => line.bold).map((line) => line.text)).toEqual([
            "Mgr. Jiří Žluťoučký",
        ]);
    });

    it("leaves out what is turned off or empty", () => {
        const lines = appearanceLines(
            {
                ...DEFAULT_SIGNATURE_STYLE,
                language: "en",
                show_label: false,
                show_issuer: false,
                show_reason: true,
            },
            { ...content, reason: null },
        );
        expect(lines.map((line) => line.text)).toEqual([
            "Mgr. Jiří Žluťoučký",
            "Date: 2026-12-09 14:05:12 +01:00",
        ]);
    });
});

describe("renderAppearance", () => {
    it.each(["text", "image_and_text", "image"] as const)(
        "draws the %s layout at the requested size",
        async (layout) => {
            const pdf = await renderAppearance(
                { ...DEFAULT_SIGNATURE_STYLE, layout, background: true },
                { ...content, image: PNG },
                226,
                84,
            );
            const page = (await PDFDocument.load(pdf)).getPage(0);
            expect(page.getSize()).toEqual({ width: 226, height: 84 });
        },
    );

    it("survives text the font cannot draw and a box that is far too small", async () => {
        const pdf = await renderAppearance(
            DEFAULT_SIGNATURE_STYLE,
            { ...content, signerName: "王小明 😀 Novák" },
            30,
            8,
        );
        expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
    });

    it("draws the text even when the image cannot be read", async () => {
        const pdf = await renderAppearance(
            { ...DEFAULT_SIGNATURE_STYLE, layout: "image" },
            { ...content, image: Buffer.from("not an image") },
            200,
            80,
        );
        expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
    });
});
