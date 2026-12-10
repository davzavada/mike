import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    getDocumentPdfForSigning,
    getDocumentSigningState,
    getSigningSettings,
    signDocument,
    signUnsavedPdf,
    timestampDocument,
    timestampUnsavedPdf,
    type SigningSettings,
} from "@/app/lib/mikeApi";
import { showToast } from "@/app/components/ui/toast";
import { SignDocumentModal } from "./SignDocumentModal";
import { STYLE, apiError, certificate, settings } from "./__tests__/signingTestKit";

// The Sign dialog given a file from the person's computer instead of a
// stored document: it must not ask the server about any document, and the
// signed bytes go to the caller instead of into Mike.

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    getDocumentPdfForSigning: vi.fn(),
    getDocumentSigningState: vi.fn(),
    getSigningSettings: vi.fn(),
    signDocument: vi.fn(),
    signUnsavedPdf: vi.fn(),
    timestampDocument: vi.fn(),
    timestampUnsavedPdf: vi.fn(),
}));

vi.mock("@/app/components/ui/toast", () => ({ showToast: vi.fn() }));

const pdf = vi.hoisted(() => ({
    loadPdf: vi.fn(),
    readFileAsBase64: vi.fn(),
}));
vi.mock("./pdfPages", () => ({
    loadPdf: pdf.loadPdf,
    readFileAsBase64: pdf.readFileAsBase64,
}));

vi.mock("./SignaturePlacementEditor", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./SignaturePlacementEditor")>()),
    SignaturePlacementEditor: ({ placement }: { placement: { page: number } }) => (
        <button>{`Placement on page ${placement.page}`}</button>
    ),
}));

const FILE = new File(["%PDF-1.7 smlouva"], "Smlouva.pdf", { type: "application/pdf" });
const SIGNED = new Blob(["%PDF-1.7 signed"], { type: "application/pdf" });

function setup(options: { settings?: SigningSettings } = {}) {
    vi.mocked(getSigningSettings).mockResolvedValue(options.settings ?? settings());
    const onClose = vi.fn();
    const onSignedFile = vi.fn();
    render(
        <SignDocumentModal
            file={FILE}
            filename={FILE.name}
            onClose={onClose}
            onSignedFile={onSignedFile}
        />,
    );
    return { onClose, onSignedFile };
}

const signButton = () => screen.getByRole("button", { name: "Sign" });
const ready = () => screen.findByRole("button", { name: /^Placement on page/ });

describe("SignDocumentModal with a file from the computer", () => {
    beforeEach(() => {
        for (const mock of [
            getDocumentPdfForSigning,
            getDocumentSigningState,
            getSigningSettings,
            signDocument,
            signUnsavedPdf,
            timestampDocument,
            timestampUnsavedPdf,
            showToast,
        ])
            vi.mocked(mock).mockReset();
        pdf.readFileAsBase64.mockReset().mockResolvedValue("JVBERi0=");
        pdf.loadPdf.mockReset().mockResolvedValue({
            pageCount: 3,
            renderPage: vi.fn(),
            destroy: vi.fn(),
        });
    });

    it("draws the file's own pages and asks the server about no document", async () => {
        setup();

        expect(await ready()).toHaveTextContent("Placement on page 3");
        expect(pdf.loadPdf).toHaveBeenCalledOnce();
        expect(new TextDecoder().decode(pdf.loadPdf.mock.calls[0][0])).toBe(
            "%PDF-1.7 smlouva",
        );
        expect(getDocumentSigningState).not.toHaveBeenCalled();
        expect(getDocumentPdfForSigning).not.toHaveBeenCalled();
    });

    it("signs a file with the saved reason and place when nothing else is typed", async () => {
        vi.mocked(signUnsavedPdf).mockResolvedValue(SIGNED);
        setup({
            settings: settings({
                certificates: [certificate({ password_stored: true })],
                style: {
                    ...STYLE,
                    show_reason: true,
                    show_location: true,
                    default_reason: "Souhlasím s obsahem",
                    default_location: "Praha",
                },
            }),
        });
        await ready();

        fireEvent.click(signButton());

        await waitFor(() => expect(signUnsavedPdf).toHaveBeenCalled());
        expect(vi.mocked(signUnsavedPdf).mock.calls[0][0]).toMatchObject({
            reason: "Souhlasím s obsahem",
            location: "Praha",
        });
    });

    it("signs the file and hands the signed bytes back, storing nothing", async () => {
        vi.mocked(signUnsavedPdf).mockResolvedValue(SIGNED);
        const { onClose, onSignedFile } = setup();
        await ready();

        fireEvent.change(screen.getByLabelText("Certificate password"), {
            target: { value: "heslo" },
        });
        fireEvent.click(signButton());

        await waitFor(() =>
            expect(onSignedFile).toHaveBeenCalledWith({
                blob: SIGNED,
                kind: "sign",
                language: "cs",
            }),
        );
        expect(pdf.readFileAsBase64).toHaveBeenCalledWith(FILE);
        expect(vi.mocked(signUnsavedPdf).mock.calls[0][0]).toMatchObject({
            fileBase64: "JVBERi0=",
            certificateId: certificate().id,
            password: "heslo",
            timestamp: true,
            placement: expect.objectContaining({ page: 3 }),
        });
        // The file's name is not part of the request.
        expect(JSON.stringify(vi.mocked(signUnsavedPdf).mock.calls[0][0])).not.toContain(
            "Smlouva",
        );
        expect(signDocument).not.toHaveBeenCalled();
        // The caller tells the person about the download.
        expect(showToast).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it("needs no password for a certificate that stores it or has none", async () => {
        vi.mocked(signUnsavedPdf).mockResolvedValue(SIGNED);
        setup({
            settings: settings({
                certificates: [certificate({ password_stored: true, has_password: false })],
            }),
        });
        await ready();

        expect(screen.queryByLabelText("Certificate password")).not.toBeInTheDocument();
        fireEvent.click(signButton());

        await waitFor(() => expect(signUnsavedPdf).toHaveBeenCalled());
        expect(vi.mocked(signUnsavedPdf).mock.calls[0][0].password).toBeNull();
    });

    it("offers no choice of where to save, and timestamps into a download", async () => {
        vi.mocked(timestampUnsavedPdf).mockResolvedValue(SIGNED);
        const { onSignedFile } = setup();
        await ready();
        fireEvent.click(screen.getByRole("button", { name: "Advanced" }));

        expect(screen.queryByText("Save the signed document as")).not.toBeInTheDocument();
        expect(
            screen.getByText(
                "Adds a document timestamp and downloads the file, with no signature of yours.",
            ),
        ).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Timestamp only" }));

        await waitFor(() =>
            expect(onSignedFile).toHaveBeenCalledWith({
                blob: SIGNED,
                kind: "timestamp",
                language: "cs",
            }),
        );
        expect(timestampUnsavedPdf).toHaveBeenCalledWith("JVBERi0=");
        expect(timestampDocument).not.toHaveBeenCalled();
    });

    it("shows the server's reason for a refused signature and stays open", async () => {
        vi.mocked(signUnsavedPdf).mockRejectedValue(
            apiError("This PDF is password-protected. Remove the protection before signing it."),
        );
        const { onClose, onSignedFile } = setup({
            settings: settings({
                certificates: [certificate({ password_stored: true })],
            }),
        });
        await ready();

        fireEvent.click(signButton());

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "This PDF is password-protected.",
        );
        expect(onSignedFile).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it("signs without drawing when the file's pages cannot be shown", async () => {
        pdf.loadPdf.mockRejectedValue(new Error("not a pdf"));
        vi.mocked(signUnsavedPdf).mockResolvedValue(SIGNED);
        setup({
            settings: settings({
                certificates: [certificate({ password_stored: true })],
            }),
        });

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "The pages could not be shown",
        );
        fireEvent.click(signButton());

        await waitFor(() => expect(signUnsavedPdf).toHaveBeenCalled());
        expect(vi.mocked(signUnsavedPdf).mock.calls[0][0].placement).toBeNull();
    });
});
