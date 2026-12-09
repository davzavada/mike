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
import { GlassIconButtonUI } from "@mike/ui";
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
/** A press that travels less than this many pixels is a click, not a drag. */
const CLICK_SLOP_PX = 6;

type PageSize = { width: number; height: number };
type Box = Omit<SignaturePlacement, "page">;
export type SignatureCorner =
    | "top-left"
    | "top-right"
    | "bottom-left"
    | "bottom-right";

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

/** The rectangle between two points of the page, whichever way it was drawn. */
export function boxBetween(
    from: { x: number; y: number },
    to: { x: number; y: number },
): Box {
    const left = clamp(Math.min(from.x, to.x), 0, 1);
    const top = clamp(Math.min(from.y, to.y), 0, 1);
    return {
        x: left,
        y: top,
        width: clamp(Math.max(from.x, to.x), 0, 1) - left,
        height: clamp(Math.max(from.y, to.y), 0, 1) - top,
    };
}

/**
 * A page of the document with the signature's box on it. Dragging across the
 * page with a mouse or a pen marks a new box, and a click or a tap moves the
 * box there. The box itself is moved by dragging (mouse or finger) or with
 * the arrow keys, and resized by its corner handle or with Shift and the
 * arrow keys.
 */
export function SignaturePlacementEditor({
    pdf,
    placement,
    onChange,
    disabled = false,
    maxPageHeight,
}: {
    pdf: LoadedPdf;
    placement: SignaturePlacement;
    onChange: (placement: SignaturePlacement) => void;
    disabled?: boolean;
    /**
     * A CSS length the page must fit under, so the whole page stays in view
     * while the box is placed. Without it the page takes the full width.
     */
    maxPageHeight?: string;
}) {
    const frame = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
    const [frameWidth, setFrameWidth] = useState(0);
    const [renderFailed, setRenderFailed] = useState(false);
    // The page the canvas shows. Until it is the one asked for, the frame
    // shimmers instead of showing a blank sheet or the page before.
    const [paintedPage, setPaintedPage] = useState<number | null>(null);
    const drag = useRef<{
        mode: "move" | "resize";
        pointerId: number;
        startX: number;
        startY: number;
        box: Box;
    } | null>(null);
    // A press on the page itself: where it began, and the box being drawn.
    const press = useRef<{
        pointerId: number;
        clientX: number;
        clientY: number;
        origin: { x: number; y: number };
        drawing: boolean;
    } | null>(null);
    const [draft, setDraft] = useState<Box | null>(null);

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
                setPaintedPage(placement.page);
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

    const pageLoading = !renderFailed && paintedPage !== placement.page;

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

    function pagePoint(event: ReactPointerEvent<HTMLElement>) {
        const bounds = frame.current?.getBoundingClientRect();
        if (!bounds?.width || !bounds.height) return null;
        return {
            x: (event.clientX - bounds.left) / bounds.width,
            y: (event.clientY - bounds.top) / bounds.height,
        };
    }

    function startPress(event: ReactPointerEvent<HTMLDivElement>) {
        if (disabled || event.button > 0) return;
        const origin = pagePoint(event);
        if (!origin) return;
        // A finger on the page scrolls the dialog; only its tap is used.
        const drawing = event.pointerType !== "touch";
        if (drawing) {
            event.preventDefault();
            event.currentTarget.setPointerCapture?.(event.pointerId);
        }
        press.current = {
            pointerId: event.pointerId,
            clientX: event.clientX,
            clientY: event.clientY,
            origin,
            drawing,
        };
    }

    function movePress(event: ReactPointerEvent<HTMLDivElement>) {
        const current = press.current;
        if (!current?.drawing || current.pointerId !== event.pointerId) return;
        const point = pagePoint(event);
        if (!point) return;
        const travelled = Math.hypot(
            event.clientX - current.clientX,
            event.clientY - current.clientY,
        );
        if (draft || travelled >= CLICK_SLOP_PX) setDraft(boxBetween(current.origin, point));
    }

    function endPress(event: ReactPointerEvent<HTMLDivElement>) {
        const current = press.current;
        if (!current || current.pointerId !== event.pointerId) return;
        press.current = null;
        const travelled = Math.hypot(
            event.clientX - current.clientX,
            event.clientY - current.clientY,
        );
        if (draft) {
            // A marked field: the signature fills it.
            setDraft(null);
            update(draft);
        } else if (travelled < CLICK_SLOP_PX) {
            // A click or a tap: the box moves there, keeping its size.
            update({
                width: placement.width,
                height: placement.height,
                x: current.origin.x - placement.width / 2,
                y: current.origin.y - placement.height / 2,
            });
        }
    }

    function cancelPress(event: ReactPointerEvent<HTMLDivElement>) {
        if (press.current?.pointerId !== event.pointerId) return;
        press.current = null;
        setDraft(null);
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
            <div className="flex items-center justify-center gap-2">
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
            <div
                ref={frame}
                data-testid="signature-page"
                className={`relative mx-auto w-full select-none overflow-hidden rounded-lg bg-white ring-1 ring-gray-200 ${disabled ? "" : "cursor-crosshair"}`}
                style={{
                    aspectRatio: `${pageSize.width} / ${pageSize.height}`,
                    maxWidth: maxPageHeight
                        ? `calc(${maxPageHeight} * ${(pageSize.width / pageSize.height).toFixed(4)})`
                        : undefined,
                }}
                onPointerDown={startPress}
                onPointerMove={movePress}
                onPointerUp={endPress}
                onPointerCancel={cancelPress}
            >
                <canvas
                    ref={canvas}
                    role="img"
                    aria-label={`Page ${placement.page}`}
                    aria-busy={pageLoading}
                    className="absolute inset-0 h-full w-full"
                />
                {pageLoading ? (
                    <div
                        data-testid="signature-page-loading"
                        aria-hidden="true"
                        className="absolute inset-0 animate-pulse bg-app-surface"
                    />
                ) : null}
                {renderFailed ? (
                    // Opaque, so a half-painted page does not show through.
                    <p className="absolute inset-0 flex items-center justify-center bg-white px-4 text-center text-sm text-gray-500">
                        This page could not be drawn. The signature is still placed where the box is.
                    </p>
                ) : null}
                <div
                    role="group"
                    tabIndex={disabled ? -1 : 0}
                    aria-label="Signature position. Move it with the arrow keys, resize it with Shift and the arrow keys."
                    className={`absolute cursor-move touch-none rounded-sm bg-white/70 outline-none ring-2 ring-blue-500 focus-visible:ring-4 focus-visible:ring-blue-500/60 ${draft ? "opacity-40" : ""}`}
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
                {draft ? (
                    <div
                        aria-hidden="true"
                        data-testid="signature-draft"
                        className="pointer-events-none absolute rounded-sm border-2 border-dashed border-blue-600 bg-blue-500/10"
                        style={{
                            left: `${draft.x * 100}%`,
                            top: `${draft.y * 100}%`,
                            width: `${draft.width * 100}%`,
                            height: `${draft.height * 100}%`,
                        }}
                    />
                ) : null}
            </div>
            <p className="text-xs text-gray-500">
                Drag across the page to mark where the signature goes, or tap the page to move the box there. The box can be dragged, and its corner pulled to resize it.
            </p>
        </div>
    );
}
