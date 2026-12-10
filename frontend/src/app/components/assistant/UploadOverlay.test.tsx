import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { UploadOverlay } from "./UploadOverlay";

it("blurs the page behind a cover, and leaves it sharp behind a hint", () => {
    const { rerender } = render(<UploadOverlay open label="Drop here" />);
    expect(screen.getByText("Drop here").parentElement).toHaveClass(
        "backdrop-blur-md",
        "inset-0",
    );

    rerender(<UploadOverlay open variant="hint" label="Drop here" />);
    const hint = screen.getByText("Drop here");
    expect(hint.parentElement).not.toHaveClass("backdrop-blur-md");
    expect(hint.parentElement).not.toHaveClass("inset-0");
    expect(hint.parentElement).toHaveClass("pointer-events-none", "bottom-6");

    rerender(<UploadOverlay open={false} variant="hint" label="Drop here" />);
    expect(screen.queryByText("Drop here")).toBeNull();
});
