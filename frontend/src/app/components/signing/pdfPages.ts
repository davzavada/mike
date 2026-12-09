// The little of PDF.js that signing needs: draw one page of a PDF on a
// canvas. Kept apart from PdfView, which builds a whole scrolling document
// with a text layer, and apart from the components so their tests can stand
// in for it.

import {
    getPdfJs,
    STANDARD_FONT_DATA_URL,
} from "@/app/components/shared/views/highlightQuote";

export type LoadedPdf = {
    pageCount: number;
    /**
     * Draws a page (1-based) at the given CSS width and answers with the
     * page's size in points, as displayed (rotation applied).
     */
    renderPage: (
        pageNumber: number,
        canvas: HTMLCanvasElement,
        cssWidth: number,
    ) => Promise<{ width: number; height: number }>;
    destroy: () => void;
};

/** A newer `renderPage` call took the canvas before this one painted. */
export class SupersededRenderError extends Error {
    constructor() {
        super("A newer render replaced this one");
        this.name = "SupersededRenderError";
    }
}

export async function loadPdf(data: ArrayBuffer | Uint8Array): Promise<LoadedPdf> {
    const lib = await getPdfJs();
    // PDF.js hands the buffer to its worker, so it gets a copy.
    const bytes =
        data instanceof Uint8Array ? data.slice() : new Uint8Array(data.slice(0));
    const task = lib.getDocument({
        data: bytes,
        standardFontDataUrl: STANDARD_FONT_DATA_URL,
    });
    const doc = await task.promise;
    let running: { cancel: () => void; promise: Promise<unknown> } | null = null;
    // One canvas, one render at a time: a second render on a canvas PDF.js is
    // still painting throws. Each call waits for the one before it to end,
    // whether that one was only fetching its page or already painting, and
    // a call that a newer one has overtaken by then does not paint at all.
    let latest = 0;
    let queue: Promise<unknown> = Promise.resolve();

    return {
        pageCount: doc.numPages,
        renderPage(pageNumber, canvas, cssWidth) {
            const turn = ++latest;
            running?.cancel();
            const result = queue.then(async () => {
                if (turn !== latest) throw new SupersededRenderError();
                const page = await doc.getPage(pageNumber);
                if (turn !== latest) throw new SupersededRenderError();
                const base = page.getViewport({ scale: 1 });
                const ratio = Math.min(window.devicePixelRatio || 1, 2);
                const viewport = page.getViewport({
                    scale: (cssWidth / base.width) * ratio,
                });
                canvas.width = Math.round(viewport.width);
                canvas.height = Math.round(viewport.height);
                const context = canvas.getContext("2d");
                if (context) {
                    const render = page.render({
                        canvas,
                        canvasContext: context,
                        viewport,
                    });
                    running = render;
                    try {
                        await render.promise;
                    } finally {
                        if (running === render) running = null;
                    }
                }
                return { width: base.width, height: base.height };
            });
            queue = result.catch(() => undefined);
            return result;
        },
        destroy() {
            running?.cancel();
            void task.destroy();
        },
    };
}

export function base64ToBytes(base64: string): Uint8Array {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1)
        bytes[index] = binary.charCodeAt(index);
    return bytes;
}

/** A picked file's content as base64, without the data-URL prefix. */
export function readFileAsBase64(file: Blob): Promise<string> {
    return readFileAsDataUrl(file).then((url) => url.slice(url.indexOf(",") + 1));
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error("file_read_failed"));
        reader.readAsDataURL(file);
    });
}
