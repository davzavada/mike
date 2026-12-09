import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SignaturePlacement } from "@/app/lib/mikeApi";
import type { LoadedPdf } from "./pdfPages";
import {
    DEFAULT_PAGE_SIZE,
    SignaturePlacementEditor,
    clampBox,
    cornerPlacement,
} from "./SignaturePlacementEditor";

vi.mock("./SignaturePreview", () => ({
    SignaturePreview: ({ width, height }: { width: number; height: number }) => (
        <div data-testid="preview" data-width={width} data-height={height} />
    ),
}));

const START: SignaturePlacement = { page: 2, x: 0.5, y: 0.5, width: 0.3, height: 0.1 };

function setup(options: { placement?: SignaturePlacement; disabled?: boolean; fail?: boolean } = {}) {
    const renderPage = options.fail
        ? vi.fn().mockRejectedValue(new Error("broken page"))
        : vi.fn().mockResolvedValue({ width: 600, height: 800 });
    const pdf: LoadedPdf = { pageCount: 3, renderPage, destroy: vi.fn() };
    const seen: SignaturePlacement[] = [];
    function Harness() {
        const [placement, setPlacement] = useState(options.placement ?? START);
        return (
            <SignaturePlacementEditor
                pdf={pdf}
                placement={placement}
                disabled={options.disabled}
                onChange={(next) => {
                    seen.push(next);
                    setPlacement(next);
                }}
            />
        );
    }
    render(<Harness />);
    return { renderPage, seen, last: () => seen[seen.length - 1] };
}

const box = () => screen.getByRole("group", { name: /^Signature position/ });

describe("clampBox", () => {
    it("keeps the box on the page and no smaller than a signature", () => {
        expect(clampBox({ x: 0.9, y: -0.2, width: 0.3, height: 0.1 })).toEqual({
            x: 0.7,
            y: 0,
            width: 0.3,
            height: 0.1,
        });
        const tiny = clampBox({ x: 0.1, y: 0.1, width: 0.01, height: 0.001 });
        expect(tiny.width).toBe(0.12);
        expect(tiny.height).toBe(0.025);
        expect(clampBox({ x: 0, y: 0, width: 4, height: 4 })).toEqual({
            x: 0,
            y: 0,
            width: 1,
            height: 1,
        });
    });
});

describe("cornerPlacement", () => {
    it("puts a signature of the natural shape in the asked corner", () => {
        const bottomRight = cornerPlacement("bottom-right", DEFAULT_PAGE_SIZE);
        const topLeft = cornerPlacement("top-left", DEFAULT_PAGE_SIZE);

        expect(bottomRight.x + bottomRight.width).toBeCloseTo(0.94);
        expect(bottomRight.y).toBeGreaterThan(0.8);
        expect(topLeft.x).toBeCloseTo(0.06);
        expect(topLeft.y).toBeLessThan(0.1);
        // 220 x 80 points on the page, whatever the page's own shape.
        const widthPt = bottomRight.width * DEFAULT_PAGE_SIZE.width;
        const heightPt = bottomRight.height * DEFAULT_PAGE_SIZE.height;
        expect(widthPt / heightPt).toBeCloseTo(220 / 80);
    });
});

describe("SignaturePlacementEditor", () => {
    beforeEach(() => {
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
            left: 0,
            top: 0,
            right: 400,
            bottom: 800,
            width: 400,
            height: 800,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        });
    });

    it("draws the chosen page and shows the box where the placement says", async () => {
        const { renderPage } = setup();

        await waitFor(() => expect(renderPage).toHaveBeenCalled());
        expect(renderPage.mock.calls[0][0]).toBe(2);
        expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
        expect(box()).toHaveStyle({ left: "50%", top: "50%", width: "30%", height: "10%" });
        // The preview is asked for in points of the measured page.
        await waitFor(() =>
            expect(screen.getByTestId("preview")).toHaveAttribute("data-width", "180"),
        );
        expect(screen.getByTestId("preview")).toHaveAttribute("data-height", "80");
    });

    it("turns the pages, and stops at the first and the last", async () => {
        const { last } = setup();

        fireEvent.click(screen.getByRole("button", { name: "Next page" }));
        expect(last().page).toBe(3);
        expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
        fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
        fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
        expect(last().page).toBe(1);
        expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
        // Turning a page keeps the box where it was.
        expect(last()).toMatchObject({ x: 0.5, y: 0.5, width: 0.3, height: 0.1 });
    });

    it("moves the box with the arrow keys and resizes it with Shift", () => {
        const { last } = setup();

        fireEvent.keyDown(box(), { key: "ArrowLeft" });
        expect(last().x).toBeCloseTo(0.49);
        fireEvent.keyDown(box(), { key: "ArrowDown" });
        expect(last().y).toBeCloseTo(0.51);
        fireEvent.keyDown(box(), { key: "ArrowRight", shiftKey: true });
        expect(last().width).toBeCloseTo(0.31);
        fireEvent.keyDown(box(), { key: "ArrowUp", shiftKey: true });
        expect(last().height).toBeCloseTo(0.09);
    });

    it("ignores other keys", () => {
        const { seen } = setup();

        fireEvent.keyDown(box(), { key: "a" });

        expect(seen).toEqual([]);
    });

    it("snaps the box into a corner", async () => {
        const { last, renderPage } = setup();
        await waitFor(() => expect(renderPage).toHaveBeenCalled());

        fireEvent.click(screen.getByRole("button", { name: "Top left" }));
        expect(last().x).toBeCloseTo(0.06);
        expect(last().y).toBeLessThan(0.1);
        fireEvent.click(screen.getByRole("button", { name: "Bottom right" }));
        expect(last().x + last().width).toBeCloseTo(0.94);
        expect(last().y + last().height).toBeGreaterThan(0.9);
        expect(last().page).toBe(2);
    });

    it("drags the box with a pointer and stops at the page's edge", () => {
        const { last } = setup();

        fireEvent.pointerDown(box(), { pointerId: 1, clientX: 100, clientY: 100 });
        fireEvent.pointerMove(box(), { pointerId: 1, clientX: 140, clientY: 180 });
        expect(last().x).toBeCloseTo(0.6);
        expect(last().y).toBeCloseTo(0.6);
        fireEvent.pointerMove(box(), { pointerId: 1, clientX: 900, clientY: 2000 });
        expect(last().x).toBeCloseTo(0.7);
        expect(last().y).toBeCloseTo(0.9);
        fireEvent.pointerUp(box(), { pointerId: 1 });
        const count = last();
        fireEvent.pointerMove(box(), { pointerId: 1, clientX: 0, clientY: 0 });
        expect(last()).toBe(count);
    });

    it("resizes the box by its corner handle, without leaving the page", () => {
        const { last } = setup();
        const handle = box().querySelector("span[aria-hidden='true']") as HTMLElement;

        fireEvent.pointerDown(handle, { pointerId: 2, clientX: 320, clientY: 480 });
        fireEvent.pointerMove(handle, { pointerId: 2, clientX: 360, clientY: 520 });
        expect(last().width).toBeCloseTo(0.4);
        expect(last().height).toBeCloseTo(0.15);
        expect(last().x).toBeCloseTo(0.5);
        fireEvent.pointerMove(handle, { pointerId: 2, clientX: 900, clientY: 2000 });
        expect(last().width).toBeCloseTo(0.5);
        expect(last().height).toBeCloseTo(0.5);
        fireEvent.pointerCancel(handle, { pointerId: 2 });
    });

    it("holds still while signing is under way", () => {
        const { seen } = setup({ disabled: true });

        fireEvent.keyDown(box(), { key: "ArrowLeft" });
        fireEvent.pointerDown(box(), { pointerId: 1, clientX: 100, clientY: 100 });
        fireEvent.pointerMove(box(), { pointerId: 1, clientX: 140, clientY: 180 });

        expect(seen).toEqual([]);
        expect(screen.getByRole("button", { name: "Top left" })).toBeDisabled();
    });

    it("still places the signature when the page cannot be drawn", async () => {
        const { last } = setup({ fail: true });

        expect(
            await screen.findByText(/^This page could not be drawn\./),
        ).toBeInTheDocument();
        fireEvent.keyDown(box(), { key: "ArrowRight" });
        expect(last().x).toBeCloseTo(0.51);
    });
});
