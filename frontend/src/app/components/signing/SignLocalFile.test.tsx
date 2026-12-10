import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { showToast } from "@/app/components/ui/toast";
import { downloadBlob } from "@/app/lib/downloadDocument";
import { MAX_UNSAVED_PDF_BYTES } from "@/app/lib/mikeApi";
import type { SignedFile } from "./SignDocumentModal";
import { SignLocalFile } from "./SignLocalFile";
import { signedFilename } from "./signedFilename";

vi.mock("@/app/components/ui/toast", () => ({ showToast: vi.fn() }));
vi.mock("@/app/lib/downloadDocument", () => ({ downloadBlob: vi.fn() }));

// The dialog is loaded on demand; here it is a stand-in that signs at once.
const dialog = vi.hoisted(() => ({
    result: null as unknown as SignedFile,
    opened: [] as File[],
}));
vi.mock("next/dynamic", () => ({
    default: () =>
        function SignDocumentModalStandIn({
            file,
            filename,
            onClose,
            onSignedFile,
        }: {
            file: File;
            filename: string;
            onClose: () => void;
            onSignedFile: (result: SignedFile) => void;
        }) {
            dialog.opened.push(file);
            return (
                <div role="dialog" aria-label={filename}>
                    <button
                        onClick={() => {
                            onSignedFile(dialog.result);
                            onClose();
                        }}
                    >
                        Sign in dialog
                    </button>
                    <button onClick={onClose}>Cancel dialog</button>
                </div>
            );
        },
}));

const SIGNED = new Blob(["signed"], { type: "application/pdf" });
const pdfFile = (name = "Smlouva o dílo.pdf", type = "application/pdf") =>
    new File(["%PDF-1.7"], name, { type });

const fileInput = () => screen.getByLabelText("PDF to sign") as HTMLInputElement;
const choose = (file: File) =>
    fireEvent.change(fileInput(), { target: { files: [file] } });

describe("signedFilename", () => {
    it("names the download after the file, in the signature's language", () => {
        expect(signedFilename("Smlouva o dílo.pdf", "sign", "cs")).toBe(
            "Smlouva o dílo (podepsáno).pdf",
        );
        expect(signedFilename("Contract.PDF", "sign", "en")).toBe(
            "Contract (signed).pdf",
        );
        expect(signedFilename("Contract.pdf", "timestamp", "en")).toBe(
            "Contract (timestamped).pdf",
        );
        expect(signedFilename("Plná moc.pdf", "timestamp", "cs")).toBe(
            "Plná moc (s časovým razítkem).pdf",
        );
        expect(signedFilename(" .pdf", "sign", "en")).toBe("Document (signed).pdf");
    });
});

describe("SignLocalFile", () => {
    beforeEach(() => {
        vi.mocked(showToast).mockReset();
        vi.mocked(downloadBlob).mockReset();
        dialog.opened = [];
        dialog.result = { blob: SIGNED, kind: "sign", language: "cs" };
    });

    it("says that the file is not saved, and links to the certificate settings", () => {
        render(<SignLocalFile />);

        expect(screen.getByText("Sign a PDF")).toBeInTheDocument();
        expect(screen.getByText(/Mike does not save it\./)).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Signing settings" })).toHaveAttribute(
            "href",
            "/settings/signing",
        );
        expect(fileInput().accept).toBe("application/pdf,.pdf");
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("opens the Sign dialog for a chosen PDF and downloads what comes back", () => {
        render(<SignLocalFile />);
        const file = pdfFile();

        choose(file);
        expect(screen.getByRole("dialog", { name: "Smlouva o dílo.pdf" })).toBeInTheDocument();
        expect(dialog.opened).toEqual([file]);
        fireEvent.click(screen.getByRole("button", { name: "Sign in dialog" }));

        expect(downloadBlob).toHaveBeenCalledWith(SIGNED, "Smlouva o dílo (podepsáno).pdf");
        expect(showToast).toHaveBeenCalledWith({
            tone: "success",
            message: "The signed PDF was downloaded.",
        });
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

        // The result stays at hand in case the browser held the download back.
        expect(screen.getByRole("status")).toHaveTextContent(
            "Smlouva o dílo (podepsáno).pdf was downloaded.",
        );
        fireEvent.click(screen.getByRole("button", { name: "Download again" }));
        expect(downloadBlob).toHaveBeenCalledTimes(2);
    });

    it("names a timestamped file as one", () => {
        dialog.result = { blob: SIGNED, kind: "timestamp", language: "en" };
        render(<SignLocalFile />);

        choose(pdfFile("Contract.pdf"));
        fireEvent.click(screen.getByRole("button", { name: "Sign in dialog" }));

        expect(downloadBlob).toHaveBeenCalledWith(SIGNED, "Contract (timestamped).pdf");
        expect(showToast).toHaveBeenCalledWith({
            tone: "success",
            message: "The timestamped PDF was downloaded.",
        });
    });

    it("takes a PDF dropped on the page", () => {
        render(<SignLocalFile />);
        const zone = screen.getByTestId("sign-local-file");
        const file = pdfFile("Plná moc.pdf", "");
        const dataTransfer = { types: ["Files"], files: [file], dropEffect: "none" };

        fireEvent.dragOver(zone, { dataTransfer });
        expect(zone).toHaveAttribute("data-drag-over", "true");
        expect(screen.getByText("Drop the PDF to sign it.")).toBeInTheDocument();
        fireEvent.drop(zone, { dataTransfer });

        expect(zone).not.toHaveAttribute("data-drag-over");
        expect(screen.getByRole("dialog", { name: "Plná moc.pdf" })).toBeInTheDocument();
    });

    it("refuses a file that is not a PDF, and one that is too large", () => {
        render(<SignLocalFile />);

        choose(new File(["PK"], "Smlouva.docx", { type: "application/msword" }));
        expect(screen.getByRole("alert")).toHaveTextContent(
            "Only a PDF can be signed here.",
        );
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

        const large = pdfFile("Velký.pdf");
        Object.defineProperty(large, "size", { value: MAX_UNSAVED_PDF_BYTES + 1 });
        choose(large);
        expect(screen.getByRole("alert")).toHaveTextContent(
            "This PDF is too large to sign here.",
        );
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

        // A good file clears the refusal.
        choose(pdfFile());
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    it("leaves nothing behind when the dialog is cancelled", () => {
        render(<SignLocalFile />);

        choose(pdfFile());
        fireEvent.click(screen.getByRole("button", { name: "Cancel dialog" }));

        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(downloadBlob).not.toHaveBeenCalled();
        expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });
});
