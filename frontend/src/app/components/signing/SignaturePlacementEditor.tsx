"use client";

import {
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    type KeyboardEvent,
    type PointerEvent as ReactPointerEvent,
} from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { GlassIconButtonUI, PillButtonUI } from "@mike/ui";
import type { SignaturePlacement } from "@/app/lib/mikeApi";
import type { LoadedPdf } from "./pdfPages";
import { SignaturePreview } from "./SignaturePreview";

/** The signature's natural shape: a little under three times as wide as tall. */
const SIGNATURE_ASPECT = 220 / 80;
const MARGIN = 0.06;
const MIN_WIDTH = 0.12;
const MIN_HEIGHT = 0.025;
/** One arrow-key step, as a fraction of the page. */
const KEY_STEP = 0.01;

type PageSize = { width: number; height: number };
type Box = Omit<SignaturePlacement, "page">;
export type SignatureCorner =
    | "top-left"
    | "top-right"
    | "bottom-left"
    | "bottom-right";

const CORNERS: { corner: SignatureCorner; label: string }[] = [
    { corner: "top-left", label: "Top left" },
    { corner: "top-right", label: "Top right" },
    { corner: "bottom-left", label: "Bottom left" },
    { corner: "bottom-right", label: "Bottom right" },
];

const clamp = (value: number, low: number, high: number) =>
    Math.min(high, Math.max(low, value));

/** Keeps a box inside the page and no smaller than a signature can be. */
export function clampBox(box: Box): Box {
    const width = clamp(box.width, MIN_WIDTH, 1);
    const height = clamp(box.height, MIN_HEIGHT, 1);
    return {
        width,
        height,
        x: clamp(box.x, 0, 1 - width),
        y: clamp(box.y, 0, 1 - height),
    };
}

/** A signature of the natural shape in a corner of a page of this size. */
export function cornerPlacement(
    corner: SignatureCorner,
    page: PageSize,
    width = 0.36,
): Box {
    const height = (width * page.width) / page.height / SIGNATURE_ASPECT;
    return clampBox({
        width,
        height,
        x: corner.endsWith("left") ? MARGIN : 1 - MARGIN - width,
        y: corner.startsWith("top")
            ? (MARGIN * page.width) / page.height
            : 1 - (MARGIN * page.width) / page.height - height,
    });
}

/** A4 portrait, until the page itself has been measured. */
export const DEFAULT_PAGE_SIZE: PageSize = { width: 595, height: 842 };

/**
 * A page of the document with the signature's box on it. The box is moved by
 * dragging (mouse or finger) or with the arrow keys, and resized by its
 * corner handle or with Shift and the arrow keys.
 */
export function SignaturePlacementEditor({
    pdf,
    placement,
    onChange,
    disabled = false,
}: {
    pdf: LoadedPdf;
    placement: SignaturePlacement;
    onChange: (placement: SignaturePlacement) => void;
    disabled?: boolean;
}) {
    const frame = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
    const [frameWidth, setFrameWidth] = useState(0);
    const [renderFailed, setRenderFailed] = useState(false);
    const drag = useRef<{
        mode: "move" | "resize";
        pointerId: number;
        startX: number;
        startY: number;
        box: Box;
    } | null>(null);

    useLayoutEffect(() => {
        const element = frame.current;
        if (!element) return;
        const measure = () => setFrameWidth(element.clientWidth);
        measure();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        const target = canvas.current;
        if (!target) return;
        let cancelled = false;
        // jsdom and a not-yet-laid-out frame report no width.
        pdf.renderPage(placement.page, target, frameWidth || 320)
            .then((size) => {
                if (cancelled) return;
                setRenderFailed(false);
                setPageSize((current) =>
                    current.width === size.width && current.height === size.height
                        ? current
                        : size,
                );
            })
            .catch(() => {
                if (!cancelled) setRenderFailed(true);
            });
        return () => {
            cancelled = true;
        };
    }, [pdf, placement.page, frameWidth]);

    const update = (box: Box) => onChange({ page: placement.page, ...clampBox(box) });

    function startDrag(event: ReactPointerEvent<HTMLElement>, mode: "move" | "resize") {
        if (disabled) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drag.current = {
            mode,
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            box: {
                x: placement.x,
                y: placement.y,
                width: placement.width,
                height: placement.height,
            },
        };
    }

    function moveDrag(event: ReactPointerEvent<HTMLElement>) {
        const current = drag.current;
        const element = frame.current;
        if (!current || !element || current.pointerId !== event.pointerId) return;
        const bounds = element.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        const dx = (event.clientX - current.startX) / bounds.width;
        const dy = (event.clientY - current.startY) / bounds.height;
        if (current.mode === "move") {
            update({ ...current.box, x: current.box.x + dx, y: current.box.y + dy });
        } else {
            update({
                ...current.box,
                width: Math.min(current.box.width + dx, 1 - current.box.x),
                height: Math.min(current.box.height + dy, 1 - current.box.y),
            });
        }
    }

    function endDrag(event: ReactPointerEvent<HTMLElement>) {
        if (drag.current?.pointerId === event.pointerId) drag.current = null;
    }

    function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (disabled) return;
        const direction: Record<string, [number, number]> = {
            ArrowLeft: [-1, 0],
            ArrowRight: [1, 0],
            ArrowUp: [0, -1],
            ArrowDown: [0, 1],
        };
        const step = direction[event.key];
        if (!step) return;
        event.preventDefault();
        const box = {
            x: placement.x,
            y: placement.y,
            width: placement.width,
            height: placement.height,
        };
        if (event.shiftKey) {
            update({
                ...box,
                width: Math.min(box.width + step[0] * KEY_STEP, 1 - box.x),
                height: Math.min(box.height + step[1] * KEY_STEP, 1 - box.y),
            });
        } else {
            update({
                ...box,
                x: box.x + step[0] * KEY_STEP,
                y: box.y + step[1] * KEY_STEP,
            });
        }
    }

    function turnTo(page: number) {
        onChange({ ...placement, page });
    }

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <GlassIconButtonUI
                        aria-label="Previous page"
                        disabled={disabled || placement.page <= 1}
                        onClick={() => turnTo(placement.page - 1)}
                    >
                        <ChevronLeft className="h-4 w-4" />
                    </GlassIconButtonUI>
                    <p className="text-sm tabular-nums text-gray-700" aria-live="polite">
                        {`Page ${placement.page} of ${pdf.pageCount}`}
                    </p>
                    <GlassIconButtonUI
                        aria-label="Next page"
                        disabled={disabled || placement.page >= pdf.pageCount}
                        onClick={() => turnTo(placement.page + 1)}
                    >
                        <ChevronRight className="h-4 w-4" />
                    </GlassIconButtonUI>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                    {CORNERS.map(({ corner, label }) => (
                        <PillButtonUI
                            key={corner}
                            tone="white"
                            size="xs"
                            disabled={disabled}
                            onClick={() =>
                                update(cornerPlacement(corner, pageSize))
                            }
                        >
                            {label}
                        </PillButtonUI>
                    ))}
                </div>
            </div>
            <div
                ref={frame}
                className="relative w-full select-none overflow-hidden rounded-lg bg-white ring-1 ring-gray-200"
                style={{ aspectRatio: `${pageSize.width} / ${pageSize.height}` }}
            >
                <canvas
                    ref={canvas}
                    role="img"
                    aria-label={`Page ${placement.page}`}
                    className="absolute inset-0 h-full w-full"
                />
                {renderFailed ? (
                    <p className="absolute inset-0 flex items-center justify-center px-4 text-center text-sm text-gray-500">
                        This page could not be drawn. The signature is still placed where the box is.
                    </p>
                ) : null}
                <div
                    role="group"
                    tabIndex={disabled ? -1 : 0}
                    aria-label="Signature position. Move it with the arrow keys, resize it with Shift and the arrow keys."
                    className="absolute cursor-move touch-none rounded-sm bg-white/70 outline-none ring-2 ring-blue-500 focus-visible:ring-4 focus-visible:ring-blue-500/60"
                    style={{
                        left: `${placement.x * 100}%`,
                        top: `${placement.y * 100}%`,
                        width: `${placement.width * 100}%`,
                        height: `${placement.height * 100}%`,
                    }}
                    onPointerDown={(event) => startDrag(event, "move")}
                    onPointerMove={moveDrag}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    onKeyDown={onKeyDown}
                >
                    <SignaturePreview
                        width={placement.width * pageSize.width}
                        height={placement.height * pageSize.height}
                        className="pointer-events-none h-full w-full"
                        fill
                    />
                    {/* Larger than it looks, so a finger finds it. */}
                    <span
                        aria-hidden="true"
                        className="absolute -bottom-3 -right-3 flex h-8 w-8 cursor-nwse-resize touch-none items-center justify-center"
                        onPointerDown={(event) => startDrag(event, "resize")}
                        onPointerMove={moveDrag}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                    >
                        <span className="h-3.5 w-3.5 rounded-full border-2 border-white bg-blue-600 shadow" />
                    </span>
                </div>
            </div>
            <p className="text-xs text-gray-500">
                Drag the box to where the signature belongs, and pull its corner to resize it.
            </p>
        </div>
    );
}
