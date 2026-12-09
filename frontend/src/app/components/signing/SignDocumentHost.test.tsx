import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SignedDocumentResult } from "@/app/lib/mikeApi";
import {
    SignDocumentHost,
    canSignFileType,
    openSignDocument,
} from "./SignDocumentHost";

const RESULT: SignedDocumentResult = {
    output: "copy",
    file: { filename: "a (podepsáno).pdf", document_id: "d2", version_id: "v1" },
};

vi.mock("next/dynamic", () => ({
    default: () =>
        function SignDocumentModal({
            documentId,
            filename,
            onClose,
            onSigned,
        }: {
            documentId: string;
            filename: string;
            onClose: () => void;
            onSigned?: (result: SignedDocumentResult) => void;
        }) {
            return (
                <div role="dialog" aria-label={`Sign ${filename}`} data-document={documentId}>
                    <button onClick={() => onSigned?.(RESULT)}>Signed</button>
                    <button onClick={onClose}>Close</button>
                </div>
            );
        },
}));

describe("canSignFileType", () => {
    it("offers signing for PDFs and Word files only", () => {
        expect(canSignFileType("pdf")).toBe(true);
        expect(canSignFileType("docx")).toBe(true);
        expect(canSignFileType("doc")).toBe(true);
        expect(canSignFileType("xlsx")).toBe(false);
        expect(canSignFileType(null)).toBe(false);
        expect(canSignFileType(undefined)).toBe(false);
    });
});

describe("SignDocumentHost", () => {
    it("shows nothing until signing is asked for", () => {
        render(<SignDocumentHost />);

        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("opens the dialog for the asked document and reports the result to the asker", () => {
        const onSigned = vi.fn();
        render(<SignDocumentHost />);

        act(() => openSignDocument({ documentId: "d1", filename: "Smlouva.pdf", onSigned }));

        const dialog = screen.getByRole("dialog", { name: "Sign Smlouva.pdf" });
        expect(dialog).toHaveAttribute("data-document", "d1");
        fireEvent.click(screen.getByRole("button", { name: "Signed" }));
        expect(onSigned).toHaveBeenCalledWith(RESULT);
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("does nothing when no host is mounted", () => {
        const { unmount } = render(<SignDocumentHost />);
        unmount();

        expect(() =>
            openSignDocument({ documentId: "d1", filename: "a.pdf" }),
        ).not.toThrow();
    });
});
