import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewSignatureAppearance } from "@/app/lib/mikeApi";
import { SignaturePreview } from "./SignaturePreview";
import { STYLE } from "./__tests__/signingTestKit";

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    previewSignatureAppearance: vi.fn(),
}));

const pdf = vi.hoisted(() => ({
    renderPage: vi.fn(),
    destroy: vi.fn(),
    loadPdf: vi.fn(),
}));
vi.mock("./pdfPages", () => ({
    loadPdf: pdf.loadPdf,
    base64ToBytes: (value: string) => new TextEncoder().encode(value),
}));

async function settle() {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
    });
}

describe("SignaturePreview", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.mocked(previewSignatureAppearance).mockReset();
        vi.mocked(previewSignatureAppearance).mockResolvedValue({ pdf_base64: "JVBERg==" });
        pdf.renderPage.mockReset().mockResolvedValue({ width: 220, height: 80 });
        pdf.destroy.mockReset();
        pdf.loadPdf.mockReset().mockResolvedValue({
            pageCount: 1,
            renderPage: pdf.renderPage,
            destroy: pdf.destroy,
        });
    });
    afterEach(() => vi.useRealTimers());

    it("asks the server to draw the style and paints its answer", async () => {
        render(<SignaturePreview style={STYLE} image={null} width={220.4} height={80} />);
        expect(previewSignatureAppearance).not.toHaveBeenCalled();

        await settle();

        expect(previewSignatureAppearance).toHaveBeenCalledTimes(1);
        expect(vi.mocked(previewSignatureAppearance).mock.calls[0][0]).toMatchObject({
            style: STYLE,
            image: null,
            width: 220,
            height: 80,
        });
        const canvas = screen.getByRole("img", { name: "Signature preview" });
        expect(pdf.renderPage).toHaveBeenCalledWith(1, canvas, 440);
    });

    it("gathers a burst of changes into one request for the last of them", async () => {
        const { rerender } = render(
            <SignaturePreview style={STYLE} image={null} width={220} height={80} />,
        );
        rerender(
            <SignaturePreview
                style={{ ...STYLE, border: false }}
                image={null}
                width={220}
                height={80}
            />,
        );

        await settle();

        expect(previewSignatureAppearance).toHaveBeenCalledTimes(1);
        expect(
            vi.mocked(previewSignatureAppearance).mock.calls[0][0].style?.border,
        ).toBe(false);
    });

    it("draws the saved style when none is given", async () => {
        render(<SignaturePreview width={200} height={60} fill />);

        await settle();

        const sent = vi.mocked(previewSignatureAppearance).mock.calls[0][0];
        expect(sent.style).toBeUndefined();
        expect(sent.image).toBeUndefined();
    });

    it("says so when the preview cannot be drawn", async () => {
        vi.mocked(previewSignatureAppearance).mockRejectedValue(new Error("offline"));
        render(<SignaturePreview style={STYLE} image={null} width={220} height={80} />);

        await settle();

        expect(screen.getByText("The preview could not be drawn.")).toBeInTheDocument();
    });

    it("releases the drawn PDF when it goes away", async () => {
        const { unmount } = render(
            <SignaturePreview style={STYLE} image={null} width={220} height={80} />,
        );
        await settle();

        unmount();

        expect(pdf.destroy).toHaveBeenCalledTimes(1);
    });
});
