"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/app/lib/utils";
import {
    DEFAULT_SIDEBAR_WIDTH,
    MAX_SIDEBAR_WIDTH,
    MIN_SIDEBAR_WIDTH,
    getSidebarWidth,
    setSidebarWidth,
} from "@/app/lib/sidebarWidth";

const KEYBOARD_STEP_PX = 16;

/**
 * The open sidebar's right edge: drag it, or use the arrow keys while it has
 * focus, to make the sidebar narrower or wider. A double click, or Enter,
 * goes back to the usual width. Not offered on small screens, where the
 * sidebar lies over the page.
 */
export function SidebarResizeHandle({
    width,
    onDraggingChange,
}: {
    width: number;
    onDraggingChange?: (dragging: boolean) => void;
}) {
    const [dragging, setDragging] = useState(false);
    const start = useRef({ x: 0, width: DEFAULT_SIDEBAR_WIDTH });
    const onDraggingChangeRef = useRef(onDraggingChange);
    useEffect(() => {
        onDraggingChangeRef.current = onDraggingChange;
    }, [onDraggingChange]);

    useEffect(() => {
        if (!dragging) return;
        onDraggingChangeRef.current?.(true);
        const onMove = (event: PointerEvent) =>
            setSidebarWidth(
                start.current.width + event.clientX - start.current.x,
                false,
            );
        const onEnd = () => setDragging(false);
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onEnd);
        window.addEventListener("pointercancel", onEnd);
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
        return () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onEnd);
            window.removeEventListener("pointercancel", onEnd);
            document.body.style.cursor = "";
            document.body.style.userSelect = "";
            // The drag is over: remember where it ended.
            setSidebarWidth(getSidebarWidth());
            onDraggingChangeRef.current?.(false);
        };
    }, [dragging]);

    return (
        <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            aria-valuenow={width}
            aria-valuemin={MIN_SIDEBAR_WIDTH}
            aria-valuemax={MAX_SIDEBAR_WIDTH}
            tabIndex={0}
            title="Drag to resize"
            onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                start.current = { x: event.clientX, width };
                setDragging(true);
            }}
            onDoubleClick={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
            onKeyDown={(event) => {
                if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    setSidebarWidth(width - KEYBOARD_STEP_PX);
                } else if (event.key === "ArrowRight") {
                    event.preventDefault();
                    setSidebarWidth(width + KEYBOARD_STEP_PX);
                } else if (event.key === "Enter") {
                    event.preventDefault();
                    setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
                }
            }}
            // Nothing to look at until it is pointed at or focused; the strip
            // to grab reaches from the sidebar's edge into the gap beside it.
            className="group absolute inset-y-3 -right-2 z-10 hidden w-3 cursor-col-resize touch-none focus-visible:outline-none md:block"
        >
            <div
                className={cn(
                    "pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 rounded-full transition-colors group-focus-visible:bg-blue-600",
                    dragging ? "bg-blue-600" : "group-hover:bg-blue-600/60",
                )}
            />
        </div>
    );
}
