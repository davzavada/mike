import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { updateSigningSettings, type SignatureStyle } from "@/app/lib/mikeApi";
import { STYLE, apiError, mfaError, settings } from "@/app/components/signing/__tests__/signingTestKit";
import { SigningAppearanceSection } from "./SigningAppearanceSection";

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    updateSigningSettings: vi.fn(),
}));

const preview = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));
vi.mock("@/app/components/signing/SignaturePreview", () => ({
    SignaturePreview: (props: Record<string, unknown>) => {
        preview.props.push(props);
        return <div data-testid="signature-preview" />;
    },
}));

vi.mock("@/app/components/popups/MfaVerificationPopup", () => ({
    MfaVerificationPopup: ({ open, onVerified }: { open: boolean; onVerified: () => void }) =>
        open ? <button onClick={onVerified}>Verified</button> : null,
}));

const PNG = "data:image/png;base64,aW1n";
const image = (type = "image/png", size = 3) =>
    new File([new Uint8Array(size)], "podpis.png", { type });

function setup(style: SignatureStyle = STYLE, saved: string | null = null) {
    const onSaved = vi.fn();
    render(<SigningAppearanceSection style={style} image={saved} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    return onSaved;
}

const lastPreview = () => preview.props[preview.props.length - 1];

describe("SigningAppearanceSection", () => {
    beforeEach(() => {
        preview.props = [];
        vi.mocked(updateSigningSettings).mockReset();
        vi.mocked(updateSigningSettings).mockImplementation(async (update) =>
            settings({ style: update.style ?? STYLE, image: update.image ?? null }),
        );
    });

    it("previews the saved style under the heading search opens", () => {
        setup();

        expect(
            screen.getByRole("heading", { name: "Signature appearance" }),
        ).toHaveAttribute("id", "signature-appearance");
        expect(lastPreview()).toMatchObject({ style: STYLE, image: null });
    });

    it("keeps the layout and the image in view and the finer choices under More options", () => {
        render(<SigningAppearanceSection style={STYLE} image={null} onSaved={vi.fn()} />);

        expect(screen.getByRole("button", { name: "More options" })).toHaveAttribute(
            "aria-expanded",
            "false",
        );
        expect(screen.queryByRole("switch", { name: "Border" })).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "More options" }));
        expect(screen.getByRole("switch", { name: "Border" })).toBeInTheDocument();
    });

    it("saves a switched line at once and previews it", async () => {
        const onSaved = setup();

        fireEvent.click(screen.getByRole("switch", { name: "Reason" }));

        const next = { ...STYLE, show_reason: true };
        await waitFor(() => expect(onSaved).toHaveBeenCalled());
        expect(updateSigningSettings).toHaveBeenCalledWith({ style: next });
        expect(lastPreview()).toMatchObject({ style: next });
    });

    it("offers a default only for a reason or a place that is switched on", () => {
        setup();
        expect(screen.queryByLabelText("Default reason")).not.toBeInTheDocument();
        expect(screen.queryByLabelText("Default place")).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole("switch", { name: "Place" }));

        expect(screen.getByLabelText("Default place")).toHaveValue("");
        expect(screen.queryByLabelText("Default reason")).not.toBeInTheDocument();
        // Only the two lines whose text is typed at signing have one.
        expect(screen.getAllByRole("textbox")).toHaveLength(2);
    });

    it("saves a default reason when the field is left, trimmed, and previews it", async () => {
        const shown = { ...STYLE, show_reason: true, default_reason: "Souhlasím" };
        setup(shown);
        const field = screen.getByLabelText("Default reason");
        expect(field).toHaveValue("Souhlasím");
        expect(field).toHaveAttribute("maxlength", "200");

        fireEvent.change(field, { target: { value: "  Souhlasím s obsahem " } });
        expect(updateSigningSettings).not.toHaveBeenCalled();
        fireEvent.blur(field);

        const next = { ...shown, default_reason: "Souhlasím s obsahem" };
        await waitFor(() =>
            expect(updateSigningSettings).toHaveBeenCalledWith({ style: next }),
        );
        expect(field).toHaveValue("Souhlasím s obsahem");
        expect(lastPreview()).toMatchObject({ style: next });
    });

    it("does not save a default that was not changed, and keeps it while its line is off", async () => {
        const shown = { ...STYLE, show_location: true, default_location: "Praha" };
        setup(shown);

        fireEvent.blur(screen.getByLabelText("Default place"));
        expect(updateSigningSettings).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole("switch", { name: "Place" }));
        await waitFor(() =>
            expect(updateSigningSettings).toHaveBeenCalledWith({
                style: { ...shown, show_location: false },
            }),
        );
        expect(screen.queryByLabelText("Default place")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("switch", { name: "Place" }));
        expect(screen.getByLabelText("Default place")).toHaveValue("Praha");
    });

    it("saves the border and the background", async () => {
        setup();

        fireEvent.click(screen.getByRole("switch", { name: "Border" }));
        fireEvent.click(screen.getByRole("switch", { name: "Background" }));

        await waitFor(() => expect(updateSigningSettings).toHaveBeenCalledTimes(2));
        expect(updateSigningSettings).toHaveBeenLastCalledWith({
            style: { ...STYLE, border: false, background: true },
        });
    });

    it("saves the person's own text when they leave the field, three lines at most", async () => {
        setup();
        const field = screen.getByLabelText("Your own text");

        fireEvent.change(field, { target: { value: "advokátka\nČAK 12345\nPraha\nnavíc" } });
        expect(field).toHaveValue("advokátka\nČAK 12345\nPraha");
        expect(updateSigningSettings).not.toHaveBeenCalled();
        fireEvent.blur(field);

        await waitFor(() =>
            expect(updateSigningSettings).toHaveBeenCalledWith({
                style: { ...STYLE, custom_text: "advokátka\nČAK 12345\nPraha" },
            }),
        );
    });

    it("does not save the text again when it was not changed", () => {
        setup();

        fireEvent.blur(screen.getByLabelText("Your own text"));

        expect(updateSigningSettings).not.toHaveBeenCalled();
    });

    it("changes the layout, the language, the size and the colour from their menus", async () => {
        const user = userEvent.setup();
        setup();

        await user.click(screen.getByRole("button", { name: "Language of the text" }));
        await user.click(await screen.findByRole("menuitemradio", { name: "English" }));
        await user.click(screen.getByRole("button", { name: "Text size" }));
        await user.click(await screen.findByRole("menuitemradio", { name: "Large" }));
        await user.click(screen.getByRole("button", { name: "Text color" }));
        await user.click(await screen.findByRole("menuitemradio", { name: "Blue" }));
        await user.click(screen.getByRole("button", { name: "Layout" }));
        await user.click(await screen.findByRole("menuitemradio", { name: "Image only" }));

        await waitFor(() => expect(updateSigningSettings).toHaveBeenCalledTimes(4));
        expect(updateSigningSettings).toHaveBeenLastCalledWith({
            style: {
                ...STYLE,
                language: "en",
                font_size: 11,
                color: "#1d4ed8",
                layout: "image",
            },
        });
        // An image-only signature has no text to set up.
        expect(screen.queryByLabelText("Your own text")).not.toBeInTheDocument();
    });

    it("lists a colour and a size set elsewhere instead of losing them", () => {
        setup({ ...STYLE, color: "#aa0000", font_size: 10.5 });

        expect(screen.getByRole("button", { name: "Text color" })).toHaveTextContent(
            "Custom",
        );
        expect(screen.getByRole("button", { name: "Text size" })).toHaveTextContent(
            "Large",
        );
    });

    it("uploads a signature image and switches a text-only layout to show it", async () => {
        setup();

        fireEvent.change(screen.getByLabelText("Signature image"), {
            target: { files: [image()] },
        });

        await waitFor(() => expect(updateSigningSettings).toHaveBeenCalled());
        const sent = vi.mocked(updateSigningSettings).mock.calls[0][0];
        expect(sent.image).toMatch(/^data:image\/png;base64,/);
        expect(sent.style).toEqual({ ...STYLE, layout: "image_and_text" });
        expect(await screen.findByRole("button", { name: "Replace image" })).toBeInTheDocument();
    });

    it("keeps a layout that already shows the image", async () => {
        setup({ ...STYLE, layout: "image" });

        fireEvent.change(screen.getByLabelText("Signature image"), {
            target: { files: [image("image/jpeg")] },
        });

        await waitFor(() => expect(updateSigningSettings).toHaveBeenCalled());
        expect(vi.mocked(updateSigningSettings).mock.calls[0][0].style).toBeUndefined();
    });

    it("refuses an image of another kind or too large, without sending it", () => {
        setup();
        const input = screen.getByLabelText("Signature image");

        fireEvent.change(input, { target: { files: [image("image/webp")] } });
        expect(screen.getByRole("alert")).toHaveTextContent(
            "The signature image must be a PNG or JPEG image.",
        );
        fireEvent.change(input, { target: { files: [image("image/png", 512 * 1024 + 1)] } });
        expect(screen.getByRole("alert")).toHaveTextContent("at most 512 KB");
        expect(updateSigningSettings).not.toHaveBeenCalled();
    });

    it("removes the image, and says when a saved one is not drawn", async () => {
        setup(STYLE, PNG);
        expect(
            screen.getByText("Saved, but the layout is text only, so it is not drawn."),
        ).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Remove image" }));

        await waitFor(() =>
            expect(updateSigningSettings).toHaveBeenCalledWith({ image: null }),
        );
        expect(screen.getByRole("button", { name: "Upload image" })).toBeInTheDocument();
    });

    it("shows the server's reason when a change is refused", async () => {
        vi.mocked(updateSigningSettings).mockRejectedValue(
            apiError("The signature image must be a PNG or JPEG image."),
        );
        const onSaved = setup();

        fireEvent.click(screen.getByRole("switch", { name: "Name" }));

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "The signature image must be a PNG or JPEG image.",
        );
        expect(onSaved).not.toHaveBeenCalled();
    });

    it("saves again once the second factor is given", async () => {
        vi.mocked(updateSigningSettings)
            .mockRejectedValueOnce(mfaError())
            .mockResolvedValueOnce(settings());
        const onSaved = setup();

        fireEvent.click(screen.getByRole("switch", { name: "Heading" }));
        fireEvent.click(await screen.findByRole("button", { name: "Verified" }));

        await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
        expect(updateSigningSettings).toHaveBeenCalledTimes(2);
    });
});
