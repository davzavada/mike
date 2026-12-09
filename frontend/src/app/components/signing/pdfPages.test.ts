import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    SupersededRenderError,
    base64ToBytes,
    loadPdf,
    readFileAsBase64,
    readFileAsDataUrl,
} from "./pdfPages";

const pdfjs = vi.hoisted(() => ({
    getDocument: vi.fn(),
}));
vi.mock("@/app/components/shared/views/highlightQuote", () => ({
    getPdfJs: async () => ({ getDocument: pdfjs.getDocument }),
    STANDARD_FONT_DATA_URL: "fonts/",
}));

function fakeDocument(options: { render?: () => { promise: Promise<void>; cancel: () => void } } = {}) {
    const cancel = vi.fn();
    const render =
        options.render ?? (() => ({ promise: Promise.resolve(), cancel }));
    const page = {
        getViewport: ({ scale }: { scale: number }) => ({
            width: 600 * scale,
            height: 800 * scale,
        }),
        render: vi.fn(render),
    };
    const destroy = vi.fn().mockResolvedValue(undefined);
    pdfjs.getDocument.mockReturnValue({
        promise: Promise.resolve({ numPages: 3, getPage: vi.fn().mockResolvedValue(page) }),
        destroy,
    });
    return { page, destroy, cancel };
}

describe("pdfPages", () => {
    beforeEach(() => {
        pdfjs.getDocument.mockReset();
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
            {} as unknown as CanvasRenderingContext2D,
        );
    });

    it("decodes base64 into bytes", () => {
        expect(Array.from(base64ToBytes("AAEC/w=="))).toEqual([0, 1, 2, 255]);
    });

    it("reads a picked file as base64 and as a data URL", async () => {
        const file = new File([new Uint8Array([0, 1, 2])], "a.p12", {
            type: "application/x-pkcs12",
        });

        await expect(readFileAsBase64(file)).resolves.toBe("AAEC");
        await expect(readFileAsDataUrl(file)).resolves.toBe(
            "data:application/x-pkcs12;base64,AAEC",
        );
    });

    it("hands PDF.js a copy, so the caller's bytes stay usable", async () => {
        fakeDocument();
        const bytes = new Uint8Array([37, 80, 68, 70]);

        const pdf = await loadPdf(bytes);

        expect(pdf.pageCount).toBe(3);
        const given = pdfjs.getDocument.mock.calls[0][0].data as Uint8Array;
        expect(Array.from(given)).toEqual([37, 80, 68, 70]);
        expect(given).not.toBe(bytes);
        await loadPdf(bytes.buffer);
        expect(pdfjs.getDocument.mock.calls[1][0].data).toBeInstanceOf(Uint8Array);
    });

    it("draws a page at the asked width and answers with its size in points", async () => {
        const { page } = fakeDocument();
        const pdf = await loadPdf(new Uint8Array(4));
        const canvas = document.createElement("canvas");

        const size = await pdf.renderPage(2, canvas, 300);

        expect(size).toEqual({ width: 600, height: 800 });
        // 300 CSS pixels of a 600-point page, at this screen's pixel ratio.
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        expect(canvas.width).toBe(Math.round(300 * ratio));
        expect(canvas.height).toBe(Math.round(400 * ratio));
        expect(page.render).toHaveBeenCalledTimes(1);
    });

    it("cancels a page still being painted before painting the next", async () => {
        let finish: () => void = () => undefined;
        const cancel = vi.fn(() => finish());
        const { page } = fakeDocument({
            render: () => ({
                promise: new Promise<void>((resolve) => {
                    finish = resolve;
                }),
                cancel,
            }),
        });
        const pdf = await loadPdf(new Uint8Array(4));
        const canvas = document.createElement("canvas");

        const first = pdf.renderPage(1, canvas, 300);
        await vi.waitFor(() => expect(page.render).toHaveBeenCalledTimes(1));
        const second = pdf.renderPage(2, canvas, 300);
        await vi.waitFor(() => expect(page.render).toHaveBeenCalledTimes(2));
        expect(cancel).toHaveBeenCalledTimes(1);
        finish();
        await Promise.all([first, second]);
    });

    it("paints one page at a time when calls arrive together, and only the newest", async () => {
        // PDF.js refuses a canvas that is still being painted. Two calls in
        // the same tick used to both pass the check and paint together.
        let painting = 0;
        let overlapped = false;
        const { page } = fakeDocument({
            render: () => {
                painting += 1;
                if (painting > 1) overlapped = true;
                return {
                    promise: new Promise<void>((resolve) => setTimeout(resolve, 5)).then(() => {
                        painting -= 1;
                    }),
                    cancel: vi.fn(),
                };
            },
        });
        const pdf = await loadPdf(new Uint8Array(4));
        const canvas = document.createElement("canvas");

        const first = pdf.renderPage(1, canvas, 320);
        const second = pdf.renderPage(1, canvas, 480);
        const third = pdf.renderPage(1, canvas, 600);

        await expect(first).rejects.toBeInstanceOf(SupersededRenderError);
        await expect(second).rejects.toBeInstanceOf(SupersededRenderError);
        await expect(third).resolves.toEqual({ width: 600, height: 800 });
        expect(overlapped).toBe(false);
        expect(page.render).toHaveBeenCalledTimes(1);
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        expect(canvas.width).toBe(Math.round(600 * ratio));
    });

    it("keeps painting after a page failed", async () => {
        const { page } = fakeDocument();
        page.render.mockImplementationOnce(() => ({
            promise: Promise.reject(new Error("broken page")),
            cancel: vi.fn(),
        }));
        const pdf = await loadPdf(new Uint8Array(4));
        const canvas = document.createElement("canvas");

        await expect(pdf.renderPage(1, canvas, 300)).rejects.toThrow("broken page");
        await expect(pdf.renderPage(2, canvas, 300)).resolves.toEqual({ width: 600, height: 800 });
    });

    it("stops painting and releases the document when destroyed", async () => {
        const { destroy } = fakeDocument();
        const pdf = await loadPdf(new Uint8Array(4));

        pdf.destroy();

        expect(destroy).toHaveBeenCalledTimes(1);
    });
});
