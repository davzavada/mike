import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
    DEFAULT_SIDEBAR_WIDTH,
    MAX_SIDEBAR_WIDTH,
    MIN_SIDEBAR_WIDTH,
    clampSidebarWidth,
    getSidebarWidth,
    resetSidebarWidthCache,
    setSidebarWidth,
    useSidebarWidth,
} from "@/app/lib/sidebarWidth";
import { SidebarResizeHandle } from "./SidebarResizeHandle";

const STORAGE_KEY = "mike.sidebarWidth";

function Harness({ onDraggingChange }: { onDraggingChange?: (dragging: boolean) => void }) {
    const width = useSidebarWidth();
    return <SidebarResizeHandle width={width} onDraggingChange={onDraggingChange} />;
}
const handle = () => screen.getByRole("separator", { name: "Resize sidebar" });

beforeEach(() => {
    window.localStorage.clear();
    resetSidebarWidthCache();
});
afterEach(() => {
    window.localStorage.clear();
    resetSidebarWidthCache();
});

it("starts at the usual width and reads a saved one, kept within its limits", () => {
    expect(getSidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH);
    window.localStorage.setItem(STORAGE_KEY, "9000");
    resetSidebarWidthCache();
    expect(getSidebarWidth()).toBe(MAX_SIDEBAR_WIDTH);
    window.localStorage.setItem(STORAGE_KEY, "not a number");
    resetSidebarWidthCache();
    expect(getSidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(clampSidebarWidth(10)).toBe(MIN_SIDEBAR_WIDTH);
});

it("follows the pointer while dragging and remembers the width once the drag ends", () => {
    const onDraggingChange = vi.fn();
    render(<Harness onDraggingChange={onDraggingChange} />);
    fireEvent.pointerDown(handle(), { button: 0, clientX: 260 });
    expect(onDraggingChange).toHaveBeenLastCalledWith(true);
    act(() => {
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 320 }));
    });
    expect(handle()).toHaveAttribute("aria-valuenow", String(DEFAULT_SIDEBAR_WIDTH + 60));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    act(() => {
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 5000 }));
    });
    expect(handle()).toHaveAttribute("aria-valuenow", String(MAX_SIDEBAR_WIDTH));
    act(() => {
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 300 }));
        window.dispatchEvent(new MouseEvent("pointerup"));
    });
    expect(onDraggingChange).toHaveBeenLastCalledWith(false);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(String(DEFAULT_SIDEBAR_WIDTH + 40));
    // The drag is over: the pointer no longer moves the edge.
    act(() => {
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 100 }));
    });
    expect(getSidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH + 40);
    expect(document.body.style.cursor).toBe("");
});

it("ignores other mouse buttons", () => {
    render(<Harness />);
    fireEvent.pointerDown(handle(), { button: 2, clientX: 260 });
    act(() => {
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 400 }));
    });
    expect(getSidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH);
});

it("resizes with the arrow keys and goes back to the usual width on Enter or a double click", () => {
    render(<Harness />);
    fireEvent.keyDown(handle(), { key: "ArrowRight" });
    fireEvent.keyDown(handle(), { key: "ArrowRight" });
    expect(handle()).toHaveAttribute("aria-valuenow", String(DEFAULT_SIDEBAR_WIDTH + 32));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(String(DEFAULT_SIDEBAR_WIDTH + 32));
    fireEvent.keyDown(handle(), { key: "Enter" });
    expect(handle()).toHaveAttribute("aria-valuenow", String(DEFAULT_SIDEBAR_WIDTH));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    act(() => setSidebarWidth(MIN_SIDEBAR_WIDTH));
    fireEvent.keyDown(handle(), { key: "ArrowLeft" });
    expect(handle()).toHaveAttribute("aria-valuenow", String(MIN_SIDEBAR_WIDTH));
    fireEvent.doubleClick(handle());
    expect(getSidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH);
});
