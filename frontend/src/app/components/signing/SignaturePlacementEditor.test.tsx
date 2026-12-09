import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SignaturePlacement } from "@/app/lib/mikeApi";
import type { LoadedPdf } from "./pdfPages";
import {
    DEFAULT_PAGE_SIZE,
    SignaturePlacementEditor,
    boxBetween,
    clampBox,
    cornerPlacement,
} from "./SignaturePlacementEditor";

vi.mock("./SignaturePreview", () => ({
    SignaturePreview: ({ width, height }: { width: number; height: number }) => (
        <div data-testid="preview" data-width={width} data-height={height} />
    ),
}));

const START: SignaturePlacement = { page: 2, x: 0.5, y: 0.5, width: 0.3, height: 0.1 };

function setup(
    options: {
        placement?: SignaturePlacement;
        disabled?: boolean;
        fail?: boolean;
        maxPageHeight?: string;
    } = {},
) {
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
                maxPageHeight={options.maxPageHeight}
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
const page = () => screen.getByTestId("signature-page");

describe("boxBetween", () => {
    it("spans two points whichever way they were drawn, and stays on the page", () => {
        expect(boxBetween({ x: 0.6, y: 0.7 }, { x: 0.2, y: 0.5 })).toEqual({
            x: 0.2,
            y: 0.5,
            width: expect.closeTo(0.4),
            height: expect.closeTo(0.2),
        });
        expect(boxBetween({ x: 0.5, y: 0.5 }, { x: 1.4, y: -0.3 })).toEqual({
            x: 0.5,
            y: 0,
            width: 0.5,
            height: 0.5,
        });
    });
});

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

    it("marks a new field by dragging across the page, and the signature fills it", () => {
        const { seen, last } = setup();

        fireEvent.pointerDown(page(), { pointerId: 3, clientX: 40, clientY: 80 });
        // Under a few pixels it is still a click.
        fireEvent.pointerMove(page(), { pointerId: 3, clientX: 42, clientY: 81 });
        expect(screen.queryByTestId("signature-draft")).not.toBeInTheDocument();
        fireEvent.pointerMove(page(), { pointerId: 3, clientX: 240, clientY: 280 });
        expect(screen.getByTestId("signature-draft")).toHaveStyle({
            left: "10%",
            top: "10%",
            width: "50%",
            height: "25%",
        });
        // Nothing is placed until the pointer lets go.
        expect(seen).toEqual([]);
        fireEvent.pointerUp(page(), { pointerId: 3, clientX: 240, clientY: 280 });

        expect(last().page).toBe(2);
        expect(last().x).toBeCloseTo(0.1);
        expect(last().y).toBeCloseTo(0.1);
        expect(last().width).toBeCloseTo(0.5);
        expect(last().height).toBeCloseTo(0.25);
        expect(screen.queryByTestId("signature-draft")).not.toBeInTheDocument();
        expect(box()).toHaveStyle({ left: "10%", top: "10%", width: "50%", height: "25%" });
    });

    it("draws from any corner and gives a field too small to read the least a signature needs", () => {
        const { last } = setup();

        fireEvent.pointerDown(page(), { pointerId: 3, clientX: 300, clientY: 600 });
        fireEvent.pointerMove(page(), { pointerId: 3, clientX: 280, clientY: 592 });
        fireEvent.pointerUp(page(), { pointerId: 3, clientX: 280, clientY: 592 });

        expect(last().x).toBeCloseTo(0.7);
        expect(last().y).toBeCloseTo(0.74);
        expect(last().width).toBeCloseTo(0.12);
        expect(last().height).toBeCloseTo(0.025);
    });

    it("moves the box to where the page is clicked, keeping its size", () => {
        const { last } = setup();

        fireEvent.pointerDown(page(), { pointerId: 3, clientX: 100, clientY: 200 });
        fireEvent.pointerUp(page(), { pointerId: 3, clientX: 101, clientY: 200 });

        expect(last()).toMatchObject({ width: 0.3, height: 0.1 });
        expect(last().x).toBeCloseTo(0.1);
        expect(last().y).toBeCloseTo(0.2);
    });

    it("moves the box on a tap and leaves a finger's swipe to scroll the dialog", () => {
        const { seen, last } = setup();

        fireEvent.pointerDown(page(), { pointerId: 4, pointerType: "touch", clientX: 200, clientY: 400 });
        fireEvent.pointerMove(page(), { pointerId: 4, pointerType: "touch", clientX: 200, clientY: 300 });
        expect(screen.queryByTestId("signature-draft")).not.toBeInTheDocument();
        fireEvent.pointerUp(page(), { pointerId: 4, pointerType: "touch", clientX: 200, clientY: 300 });
        expect(seen).toEqual([]);

        fireEvent.pointerDown(page(), { pointerId: 5, pointerType: "touch", clientX: 200, clientY: 400 });
        fireEvent.pointerUp(page(), { pointerId: 5, pointerType: "touch", clientX: 200, clientY: 400 });
        expect(last().x).toBeCloseTo(0.35);
        expect(last().y).toBeCloseTo(0.45);
    });

    it("drops a field whose drawing the browser cancels, and ignores other pointers and buttons", () => {
        const { seen } = setup();

        fireEvent.pointerDown(page(), { pointerId: 3, clientX: 40, clientY: 80 });
        fireEvent.pointerMove(page(), { pointerId: 9, clientX: 240, clientY: 280 });
        fireEvent.pointerUp(page(), { pointerId: 9, clientX: 240, clientY: 280 });
        fireEvent.pointerCancel(page(), { pointerId: 9 });
        fireEvent.pointerMove(page(), { pointerId: 3, clientX: 240, clientY: 280 });
        expect(screen.getByTestId("signature-draft")).toBeInTheDocument();
        fireEvent.pointerCancel(page(), { pointerId: 3 });
        expect(screen.queryByTestId("signature-draft")).not.toBeInTheDocument();

        // The right button opens the browser's menu; it marks nothing.
        fireEvent.pointerDown(page(), { pointerId: 3, button: 2, clientX: 40, clientY: 80 });
        fireEvent.pointerUp(page(), { pointerId: 3, button: 2, clientX: 40, clientY: 80 });
        expect(seen).toEqual([]);
    });

    it("keeps the page under the height it is given", async () => {
        const { renderPage } = setup({ maxPageHeight: "(100dvh - 17rem)" });
        await waitFor(() => expect(renderPage).toHaveBeenCalled());

        await waitFor(() =>
            // The page is 600 by 800: three quarters as wide as it is tall.
            expect(page().style.maxWidth).toBe("calc(75dvh - 12.75rem)"),
        );
    });

    it("holds still while signing is under way", () => {
        const { seen } = setup({ disabled: true });

        fireEvent.keyDown(box(), { key: "ArrowLeft" });
        fireEvent.pointerDown(box(), { pointerId: 1, clientX: 100, clientY: 100 });
        fireEvent.pointerMove(box(), { pointerId: 1, clientX: 140, clientY: 180 });
        fireEvent.pointerDown(page(), { pointerId: 3, clientX: 40, clientY: 80 });
        fireEvent.pointerMove(page(), { pointerId: 3, clientX: 240, clientY: 280 });
        fireEvent.pointerUp(page(), { pointerId: 3, clientX: 240, clientY: 280 });

        expect(seen).toEqual([]);
        expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    });

    it("shimmers until the page is drawn, and again while the next one is", async () => {
        const { renderPage } = setup();

        expect(screen.getByTestId("signature-page-loading")).toBeInTheDocument();
        expect(screen.getByRole("img", { name: "Page 2" })).toHaveAttribute("aria-busy", "true");
        await waitFor(() =>
            expect(screen.queryByTestId("signature-page-loading")).not.toBeInTheDocument(),
        );

        let finish: (size: { width: number; height: number }) => void = () => undefined;
        renderPage.mockReturnValueOnce(
            new Promise((resolve) => {
                finish = resolve;
            }),
        );
        fireEvent.click(screen.getByRole("button", { name: "Next page" }));
        expect(screen.getByTestId("signature-page-loading")).toBeInTheDocument();
        finish({ width: 600, height: 800 });
        await waitFor(() =>
            expect(screen.queryByTestId("signature-page-loading")).not.toBeInTheDocument(),
        );
        expect(screen.getByRole("img", { name: "Page 3" })).toHaveAttribute("aria-busy", "false");
    });

    it("does not shimmer over the message when the page cannot be drawn", async () => {
        setup({ fail: true });

        await screen.findByText(/^This page could not be drawn\./);
        expect(screen.queryByTestId("signature-page-loading")).not.toBeInTheDocument();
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
