"use client";

import { useEffect, useRef, useState } from "react";
import {
    previewSignatureAppearance,
    type SignatureStyle,
} from "@/app/lib/mikeApi";
import { cn } from "@/app/lib/utils";
import { base64ToBytes, loadPdf } from "./pdfPages";

/**
 * The visible signature as the server will draw it, so what is shown here is
 * what lands on the page: same fonts, same wrapping. Without `style` the
 * saved one is drawn.
 */
export function SignaturePreview({
    style,
    image,
    width,
    height,
    className,
    fill = false,
}: {
    style?: SignatureStyle;
    /** A data URL, null for none; absent for the saved image. */
    image?: string | null;
    /** The signature's size on the page, in points. */
    width: number;
    height: number;
    className?: string;
    /** Stretch to the parent box instead of keeping the natural size. */
    fill?: boolean;
}) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [failed, setFailed] = useState(false);
    // The request follows the style as a value, not as an object identity.
    const styleKey = style ? JSON.stringify(style) : "";
    const roundedWidth = Math.round(width);
    const roundedHeight = Math.round(height);

    useEffect(() => {
        const controller = new AbortController();
        let loaded: Awaited<ReturnType<typeof loadPdf>> | null = null;
        // A short wait gathers a drag or a burst of toggles into one request.
        const timer = window.setTimeout(() => {
            previewSignatureAppearance(
                {
                    style: styleKey ? (JSON.parse(styleKey) as SignatureStyle) : undefined,
                    image,
                    width: roundedWidth,
                    height: roundedHeight,
                    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                },
                controller.signal,
            )
                .then(async ({ pdf_base64 }) => {
                    if (controller.signal.aborted) return;
                    loaded = await loadPdf(base64ToBytes(pdf_base64));
                    const target = canvas.current;
                    if (controller.signal.aborted || !target) return;
                    // Drawn at twice the point size, so it stays sharp when
                    // the box is stretched over a zoomed page.
                    await loaded.renderPage(1, target, roundedWidth * 2);
                    if (!controller.signal.aborted) setFailed(false);
                })
                .catch(() => {
                    if (!controller.signal.aborted) setFailed(true);
                });
        }, 250);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
            loaded?.destroy();
        };
    }, [styleKey, image, roundedWidth, roundedHeight]);

    return (
        <div
            className={cn("relative", className)}
            style={
                fill
                    ? undefined
                    : { aspectRatio: `${roundedWidth} / ${roundedHeight}` }
            }
        >
            <canvas
                ref={canvas}
                role="img"
                aria-label="Signature preview"
                className="absolute inset-0 h-full w-full"
            />
            {failed ? (
                <p className="absolute inset-0 flex items-center justify-center px-2 text-center text-xs text-gray-500">
                    The preview could not be drawn.
                </p>
            ) : null}
        </div>
    );
}
