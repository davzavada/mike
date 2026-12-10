import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    getDocumentPdfForSigning,
    getDocumentSigningState,
    getSigningSettings,
    signDocument,
    timestampDocument,
    type DocumentSigningState,
    type SignedDocumentResult,
    type SigningSettings,
} from "@/app/lib/mikeApi";
import { showToast } from "@/app/components/ui/toast";
import { SignDocumentModal, describeSignature } from "./SignDocumentModal";
import { STYLE, apiError, certificate, mfaError, settings } from "./__tests__/signingTestKit";

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    getDocumentPdfForSigning: vi.fn(),
    getDocumentSigningState: vi.fn(),
    getSigningSettings: vi.fn(),
    signDocument: vi.fn(),
    timestampDocument: vi.fn(),
}));

vi.mock("@/app/components/ui/toast", () => ({ showToast: vi.fn() }));

const pdf = vi.hoisted(() => ({ loadPdf: vi.fn(), destroy: vi.fn() }));
vi.mock("./pdfPages", () => ({ loadPdf: pdf.loadPdf }));

vi.mock("./SignaturePlacementEditor", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./SignaturePlacementEditor")>()),
    SignaturePlacementEditor: ({
        placement,
        onChange,
    }: {
        placement: { page: number };
        onChange: (placement: unknown) => void;
    }) => (
        <button
            onClick={() =>
                onChange({ page: 1, x: 0.1, y: 0.2, width: 0.3, height: 0.1 })
            }
        >
            {`Placement on page ${placement.page}`}
        </button>
    ),
}));

vi.mock("@/app/components/popups/MfaVerificationPopup", () => ({
    MfaVerificationPopup: ({ open, onVerified }: { open: boolean; onVerified: () => void }) =>
        open ? <button onClick={onVerified}>Verified</button> : null,
}));

const DOC = "33333333-3333-4333-8333-333333333333";
const STATE: DocumentSigningState = {
    is_pdf: true,
    can_add_version: true,
    can_save_copy: true,
    signatures: [],
};
const VERSION: SignedDocumentResult = {
    output: "version",
    document_id: DOC,
    version: { id: "v2", version_number: 2, filename: "Smlouva.pdf" },
};
const COPY: SignedDocumentResult = {
    output: "copy",
    file: { filename: "Smlouva (podepsáno).pdf", document_id: "d2", version_id: "v1" },
};
const TSA = {
    url: "https://tsa.example/tsr",
    default_url: "https://timestamp.sectigo.com/qualified",
    username: null,
    password_stored: false,
};

function setup(
    options: { settings?: SigningSettings; state?: DocumentSigningState } = {},
) {
    vi.mocked(getSigningSettings).mockResolvedValue(options.settings ?? settings());
    vi.mocked(getDocumentSigningState).mockResolvedValue(options.state ?? STATE);
    const onClose = vi.fn();
    const onSigned = vi.fn();
    const { unmount } = render(
        <SignDocumentModal
            documentId={DOC}
            filename="Smlouva.pdf"
            onClose={onClose}
            onSigned={onSigned}
        />,
    );
    return { onClose, onSigned, unmount };
}

const signButton = () => screen.getByRole("button", { name: "Sign" });
const ready = () => screen.findByRole("button", { name: /^Placement on page/ });
/** The timestamp, the saving choice, the reason and the place sit under Advanced. */
const openAdvanced = () => fireEvent.click(screen.getByRole("button", { name: "Advanced" }));

describe("describeSignature", () => {
    const base = {
        field_name: "Signature1",
        signer_name: "Jana Nováková",
        signed_at: null,
        timestamped_at: null,
        reason: null,
        location: null,
    };

    it("names the signer, and the time when the signature says it", () => {
        expect(describeSignature({ ...base, kind: "signature" })).toBe(
            "Signed by Jana Nováková",
        );
        expect(
            describeSignature({ ...base, kind: "signature", signer_name: null }),
        ).toBe("Signed by Unknown signer");
        expect(
            describeSignature({
                ...base,
                kind: "signature",
                signed_at: "2026-12-09T13:05:00.000Z",
            }),
        ).toMatch(/^Signed by Jana Nováková on /);
        expect(
            describeSignature({
                ...base,
                kind: "signature",
                signed_at: "2026-12-09T13:05:00.000Z",
                timestamped_at: "2026-12-09T13:05:02.000Z",
            }),
        ).toMatch(/^Signed by Jana Nováková, with a timestamp of /);
    });

    it("names a document timestamp", () => {
        expect(describeSignature({ ...base, kind: "timestamp" })).toBe(
            "Document timestamp",
        );
        expect(
            describeSignature({
                ...base,
                kind: "timestamp",
                timestamped_at: "2026-12-09T13:05:02.000Z",
            }),
        ).toMatch(/^Document timestamp of /);
    });
});

describe("SignDocumentModal", () => {
    beforeEach(() => {
        vi.mocked(getDocumentPdfForSigning).mockReset().mockResolvedValue(new ArrayBuffer(4));
        vi.mocked(getDocumentSigningState).mockReset();
        vi.mocked(getSigningSettings).mockReset();
        vi.mocked(signDocument).mockReset();
        vi.mocked(timestampDocument).mockReset();
        vi.mocked(showToast).mockReset();
        pdf.destroy.mockReset();
        pdf.loadPdf.mockReset().mockResolvedValue({
            pageCount: 4,
            renderPage: vi.fn(),
            destroy: pdf.destroy,
        });
    });

    it("sends a person without a certificate to the signing settings", async () => {
        setup({ settings: settings({ certificates: [] }) });

        expect(
            await screen.findByText("You have no signing certificate yet."),
        ).toBeInTheDocument();
        expect(
            screen.getByRole("link", { name: "Open signing settings" }),
        ).toHaveAttribute("href", "/settings/signing");
        expect(screen.queryByRole("button", { name: "Sign" })).not.toBeInTheDocument();
        expect(getDocumentPdfForSigning).not.toHaveBeenCalled();
    });

    it("holds the place of the page while the document, then its pages, load", async () => {
        let deliver: (bytes: ArrayBuffer) => void = () => undefined;
        vi.mocked(getDocumentPdfForSigning).mockReturnValue(
            new Promise((resolve) => {
                deliver = resolve;
            }),
        );
        setup();

        // Before anything is known the dialog already has its two columns.
        expect(screen.getByRole("status", { name: "Preparing the document" })).toBeInTheDocument();

        // The options are usable while the pages are still on their way.
        const pages = await screen.findByRole("status", { name: "Loading the pages" });
        expect(pages.style.aspectRatio).toBe("595 / 842");
        expect(screen.getByLabelText("Certificate password")).toBeInTheDocument();
        expect(screen.queryByRole("status", { name: "Preparing the document" })).not.toBeInTheDocument();

        deliver(new ArrayBuffer(4));
        await ready();
        expect(screen.queryByRole("status", { name: "Loading the pages" })).not.toBeInTheDocument();
    });

    it("says why when the document cannot be prepared", async () => {
        vi.mocked(getSigningSettings).mockResolvedValue(settings());
        vi.mocked(getDocumentSigningState).mockRejectedValue(
            apiError("This PDF is password-protected. Remove the protection before signing it."),
        );
        render(<SignDocumentModal documentId={DOC} filename="a.pdf" onClose={vi.fn()} />);

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "This PDF is password-protected.",
        );
        expect(screen.queryByRole("button", { name: "Sign" })).not.toBeInTheDocument();
    });

    it("signs with the typed password, a visible signature on the last page, as a new version", async () => {
        vi.mocked(signDocument).mockResolvedValue(VERSION);
        const { onClose, onSigned } = setup();

        // A signature usually closes a document.
        expect(await ready()).toHaveTextContent("Placement on page 4");
        expect(signButton()).toBeDisabled();
        fireEvent.change(screen.getByLabelText("Certificate password"), {
            target: { value: "heslo" },
        });
        openAdvanced();
        fireEvent.change(screen.getByLabelText("Reason (optional)"), {
            target: { value: "Souhlasím" },
        });
        fireEvent.click(signButton());

        await waitFor(() => expect(onSigned).toHaveBeenCalledWith(VERSION));
        const [documentId, input] = vi.mocked(signDocument).mock.calls[0];
        expect(documentId).toBe(DOC);
        expect(input).toMatchObject({
            certificateId: certificate().id,
            password: "heslo",
            timestamp: true,
            reason: "Souhlasím",
            location: "",
            output: "version",
        });
        expect(input.placement).toMatchObject({ page: 4 });
        expect(input.placement!.x + input.placement!.width).toBeCloseTo(0.94);
        expect(showToast).toHaveBeenCalledWith(
            expect.objectContaining({ tone: "success", message: "The document was signed." }),
        );
        expect(onClose).toHaveBeenCalled();
    });

    it("starts from the saved reason and place of the lines the signature shows, and signs with what is typed over them", async () => {
        vi.mocked(signDocument).mockResolvedValue(VERSION);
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
        openAdvanced();
        expect(screen.getByLabelText("Reason (optional)")).toHaveValue("Souhlasím s obsahem");
        expect(screen.getByLabelText("Place (optional)")).toHaveValue("Praha");
        fireEvent.change(screen.getByLabelText("Place (optional)"), {
            target: { value: "Brno" },
        });
        fireEvent.click(signButton());

        await waitFor(() => expect(signDocument).toHaveBeenCalled());
        expect(vi.mocked(signDocument).mock.calls[0][1]).toMatchObject({
            reason: "Souhlasím s obsahem",
            location: "Brno",
        });
    });

    it("leaves the reason and the place empty for a line that is switched off", async () => {
        setup({
            settings: settings({
                style: {
                    ...STYLE,
                    show_reason: false,
                    show_location: true,
                    default_reason: "Souhlasím s obsahem",
                    default_location: "",
                },
            }),
        });

        await ready();
        openAdvanced();
        expect(screen.getByLabelText("Reason (optional)")).toHaveValue("");
        expect(screen.getByLabelText("Place (optional)")).toHaveValue("");
    });

    it("signs where the person moved the signature", async () => {
        vi.mocked(signDocument).mockResolvedValue(VERSION);
        setup({ settings: settings({ certificates: [certificate({ password_stored: true })] }) });

        fireEvent.click(await ready());
        fireEvent.click(signButton());

        await waitFor(() => expect(signDocument).toHaveBeenCalled());
        expect(vi.mocked(signDocument).mock.calls[0][1].placement).toEqual({
            page: 1,
            x: 0.1,
            y: 0.2,
            width: 0.3,
            height: 0.1,
        });
    });

    it("does not ask for a stored password, and signs invisibly when asked", async () => {
        vi.mocked(signDocument).mockResolvedValue(VERSION);
        setup({ settings: settings({ certificates: [certificate({ password_stored: true })] }) });
        await ready();

        expect(screen.queryByLabelText("Certificate password")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("switch", { name: "Visible signature" }));
        expect(screen.queryByRole("button", { name: /^Placement/ })).not.toBeInTheDocument();
        fireEvent.click(signButton());

        await waitFor(() => expect(signDocument).toHaveBeenCalled());
        expect(vi.mocked(signDocument).mock.calls[0][1]).toMatchObject({
            password: null,
            placement: null,
        });
    });

    it("adds a timestamp by default, from the person's own authority too, and can leave it out", async () => {
        vi.mocked(signDocument).mockResolvedValue(VERSION);
        setup({
            settings: settings({
                certificates: [certificate({ password_stored: true })],
                timestamp: TSA,
            }),
        });
        await ready();
        openAdvanced();
        const toggle = screen.getByRole("switch", { name: "Add a timestamp" });
        expect(toggle).toBeChecked();

        fireEvent.click(signButton());
        await waitFor(() => expect(signDocument).toHaveBeenCalledTimes(1));
        expect(vi.mocked(signDocument).mock.calls[0][1].timestamp).toBe(true);

        fireEvent.click(toggle);
        fireEvent.click(signButton());
        await waitFor(() => expect(signDocument).toHaveBeenCalledTimes(2));
        expect(vi.mocked(signDocument).mock.calls[1][1].timestamp).toBe(false);
    });

    it("shows only the placement, the certificate and the password until Advanced is opened", async () => {
        setup();
        await ready();

        expect(screen.getByLabelText("Certificate password")).toBeInTheDocument();
        expect(screen.queryByRole("switch", { name: "Add a timestamp" })).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Reason (optional)")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Timestamp only" })).not.toBeInTheDocument();

        openAdvanced();
        expect(screen.getByRole("switch", { name: "Add a timestamp" })).toBeInTheDocument();
        expect(screen.getByLabelText("Place (optional)")).toBeInTheDocument();
    });

    it("signs with a certificate that has no password without asking for one", async () => {
        vi.mocked(signDocument).mockResolvedValue(VERSION);
        setup({
            settings: settings({
                certificates: [certificate({ password_stored: true, has_password: false })],
            }),
        });
        await ready();

        expect(screen.queryByLabelText("Certificate password")).not.toBeInTheDocument();
        fireEvent.click(signButton());
        await waitFor(() => expect(signDocument).toHaveBeenCalledTimes(1));
        expect(vi.mocked(signDocument).mock.calls[0][1].password).toBeNull();
    });

    it("offers timestamps from the default authority when the person has set none", async () => {
        setup();
        await ready();
        openAdvanced();

        expect(screen.getByRole("switch", { name: "Add a timestamp" })).toBeChecked();
        expect(screen.getByRole("button", { name: "Timestamp only" })).toBeEnabled();
    });

    it("adds a document timestamp without signing, as a copy when chosen", async () => {
        vi.mocked(timestampDocument).mockResolvedValue(COPY);
        const { onSigned } = setup({ settings: settings({ timestamp: TSA }) });
        await ready();
        openAdvanced();

        fireEvent.click(screen.getByRole("button", { name: "Separate copy" }));
        fireEvent.click(screen.getByRole("button", { name: "Timestamp only" }));

        await waitFor(() => expect(onSigned).toHaveBeenCalledWith(COPY));
        expect(timestampDocument).toHaveBeenCalledWith(DOC, "copy");
        expect(signDocument).not.toHaveBeenCalled();
        expect(showToast).toHaveBeenCalledWith(
            expect.objectContaining({
                message: "The timestamped copy was saved next to the document.",
            }),
        );
    });

    it("saves a Word document's signed PDF as a copy, with no choice to make", async () => {
        vi.mocked(signDocument).mockResolvedValue(COPY);
        setup({
            settings: settings({ certificates: [certificate({ password_stored: true })] }),
            state: { ...STATE, is_pdf: false, can_add_version: false },
        });
        await ready();

        expect(screen.getByText(/^This is not a PDF/)).toBeInTheDocument();
        expect(
            screen.queryByRole("button", { name: "New version" }),
        ).not.toBeInTheDocument();
        fireEvent.click(signButton());

        await waitFor(() => expect(signDocument).toHaveBeenCalled());
        expect(vi.mocked(signDocument).mock.calls[0][1].output).toBe("copy");
        expect(showToast).toHaveBeenCalledWith(
            expect.objectContaining({
                message: "The signed copy was saved next to the document.",
            }),
        );
    });

    it("cannot sign where a signed file could not be saved", async () => {
        setup({
            settings: settings({ certificates: [certificate({ password_stored: true })] }),
            state: { ...STATE, can_add_version: false, can_save_copy: false },
        });
        await ready();

        expect(screen.getByRole("alert")).toHaveTextContent(
            "You can only view this document",
        );
        expect(signButton()).toBeDisabled();
    });

    it("lists what the document already carries", async () => {
        setup({
            state: {
                ...STATE,
                signatures: [
                    {
                        kind: "signature",
                        field_name: "Signature1",
                        signer_name: "Petr Svoboda",
                        signed_at: null,
                        timestamped_at: null,
                        reason: null,
                        location: null,
                    },
                ],
            },
        });
        await ready();

        expect(screen.getByText("Signed by Petr Svoboda")).toBeInTheDocument();
        expect(
            screen.getByText("Your signature is added after them and leaves them valid."),
        ).toBeInTheDocument();
    });

    it("picks a certificate that can still sign, and refuses an expired one", async () => {
        const expired = certificate({
            id: "22222222-2222-4222-8222-222222222222",
            label: "Old",
            not_after: "2020-01-01T00:00:00.000Z",
            password_stored: true,
        });
        setup({ settings: settings({ certificates: [expired, certificate()] }) });
        await ready();
        expect(screen.getByRole("button", { name: "Certificate" })).toHaveTextContent(
            "Jana Nováková",
        );
        expect(screen.getByText(/^Qualified certificate, valid until /)).toBeInTheDocument();
    });

    it("says an only certificate has expired", async () => {
        setup({
            settings: settings({
                certificates: [
                    certificate({ not_after: "2020-01-01T00:00:00.000Z", password_stored: true }),
                ],
            }),
        });
        await ready();

        expect(screen.getByRole("alert")).toHaveTextContent(
            /^This certificate expired on .* and can no longer sign\.$/,
        );
        expect(signButton()).toBeDisabled();
    });

    it("shows the server's reason for a refused signature and stays open", async () => {
        vi.mocked(signDocument).mockRejectedValue(
            apiError("The certificate password is not correct."),
        );
        const { onClose, onSigned } = setup();
        await ready();
        fireEvent.change(screen.getByLabelText("Certificate password"), {
            target: { value: "wrong" },
        });

        fireEvent.keyDown(screen.getByLabelText("Certificate password"), { key: "Enter" });

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "The certificate password is not correct.",
        );
        expect(onClose).not.toHaveBeenCalled();
        expect(onSigned).not.toHaveBeenCalled();
        expect(signButton()).toBeEnabled();
    });

    it("signs again once the second factor is given", async () => {
        vi.mocked(signDocument)
            .mockRejectedValueOnce(mfaError())
            .mockResolvedValueOnce(VERSION);
        const { onSigned } = setup({
            settings: settings({ certificates: [certificate({ password_stored: true })] }),
        });
        await ready();

        fireEvent.click(signButton());
        fireEvent.click(await screen.findByRole("button", { name: "Verified" }));

        await waitFor(() => expect(onSigned).toHaveBeenCalledWith(VERSION));
        expect(signDocument).toHaveBeenCalledTimes(2);
    });

    it("signs without drawing when the pages cannot be shown", async () => {
        vi.mocked(getDocumentPdfForSigning).mockRejectedValue(new Error("offline"));
        vi.mocked(signDocument).mockResolvedValue(VERSION);
        setup({ settings: settings({ certificates: [certificate({ password_stored: true })] }) });

        expect(
            await screen.findByText(/^The pages could not be shown/),
        ).toBeInTheDocument();
        fireEvent.click(signButton());

        await waitFor(() => expect(signDocument).toHaveBeenCalled());
        expect(vi.mocked(signDocument).mock.calls[0][1].placement).toBeNull();
    });

    it("says why a timestamp could not be added", async () => {
        vi.mocked(timestampDocument).mockRejectedValue(
            apiError("The timestamp authority refused to issue a timestamp."),
        );
        setup({ settings: settings({ timestamp: TSA }) });
        await ready();
        openAdvanced();

        fireEvent.click(screen.getByRole("button", { name: "Timestamp only" }));

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "The timestamp authority refused to issue a timestamp.",
        );
    });

    it("releases the loaded pages when it closes", async () => {
        const { unmount } = setup();
        await ready();

        unmount();

        expect(pdf.destroy).toHaveBeenCalledTimes(1);
    });
});
