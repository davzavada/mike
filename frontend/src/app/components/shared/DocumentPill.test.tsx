import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DocumentPill } from "./DocumentPill";

describe("DocumentPill", () => {
    it("opens and removes the document from its own buttons", async () => {
        const onOpen = vi.fn();
        const onRemove = vi.fn();
        render(<DocumentPill filename="msa.docx" onOpen={onOpen} onRemove={onRemove} />);
        await userEvent.click(screen.getByRole("button", { name: "Open msa.docx" }));
        await userEvent.click(screen.getByRole("button", { name: "Remove msa.docx" }));
        expect(onOpen).toHaveBeenCalledOnce();
        expect(onRemove).toHaveBeenCalledOnce();
    });

    it("shows the name without its document extension", () => {
        render(<DocumentPill filename="msa.docx" onRemove={vi.fn()} />);
        expect(screen.getByText("msa")).toBeVisible();
        expect(screen.queryByText("msa.docx")).toBeNull();
    });

    it("reads a status after the name and can hold removal", () => {
        render(
            <DocumentPill filename="nda.pdf" status="Starting…" onRemove={vi.fn()} removeDisabled />,
        );
        expect(screen.getByTitle("nda.pdf · Starting…")).toHaveTextContent("nda, Starting…");
        expect(screen.getByRole("button", { name: "Remove nda.pdf" })).toBeDisabled();
        expect(screen.queryByRole("button", { name: "Open nda.pdf" })).toBeNull();
    });

    it("holds a spinner where the remove button goes while the document uploads", () => {
        const { container } = render(
            <DocumentPill filename="lease.pdf" status="Uploading" loading onRemove={vi.fn()} />,
        );
        expect(screen.getByTitle("lease.pdf · Uploading")).toHaveTextContent("lease, Uploading");
        expect(screen.queryByRole("button", { name: "Remove lease.pdf" })).toBeNull();
        const spinner = container.querySelector(".animate-spin");
        expect(spinner?.parentElement).toHaveClass("mx-1", "p-0.5");
        expect(spinner?.parentElement).toHaveAttribute("aria-hidden", "true");
    });
});
