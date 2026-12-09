import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SignedMark } from "./SignedMark";

describe("SignedMark", () => {
    it("renders nothing for a file without a signature or a timestamp", () => {
        const { container } = render(
            <SignedMark signatureCount={0} timestampCount={undefined} />,
        );
        expect(container).toBeEmptyDOMElement();
    });

    it("names a signed file to screen readers and on hover", () => {
        render(<SignedMark signatureCount={1} timestampCount={0} className="ml-1.5" />);

        const mark = screen.getByRole("img", {
            name: "Electronically signed. Validity is not checked here.",
        });
        expect(mark).toHaveAttribute(
            "title",
            "Electronically signed. Validity is not checked here.",
        );
        expect(mark).toHaveClass("ml-1.5");
        expect(mark.querySelector("svg")).toHaveClass("lucide-award");
    });

    it("shows a stamp for a file that carries a timestamp alone", () => {
        render(<SignedMark signatureCount={null} timestampCount={1} />);

        const mark = screen.getByRole("img", {
            name: "Timestamped, without a signature. Validity is not checked here.",
        });
        expect(mark.querySelector("svg")).toHaveClass("lucide-stamp");
    });
});
