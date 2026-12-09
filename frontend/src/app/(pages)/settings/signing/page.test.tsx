import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSigningSettings } from "@/app/lib/mikeApi";
import { certificate, settings } from "@/app/components/signing/__tests__/signingTestKit";
import SigningSettingsPage from "./page";

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    getSigningSettings: vi.fn(),
}));

vi.mock("@/app/components/signing/SignaturePreview", () => ({
    SignaturePreview: () => <div data-testid="signature-preview" />,
}));

describe("SigningSettingsPage", () => {
    beforeEach(() => {
        vi.mocked(getSigningSettings).mockReset();
    });

    afterEach(() => {
        window.location.hash = "";
    });

    it("shows a skeleton, then the certificates and the appearance, with the timestamps under Advanced", async () => {
        vi.mocked(getSigningSettings).mockResolvedValue(
            settings({ certificates: [certificate({ label: "Work" })] }),
        );
        render(<SigningSettingsPage />);

        expect(screen.getByLabelText("Loading signing settings")).toBeInTheDocument();
        expect(await screen.findByText("Work")).toBeInTheDocument();
        expect(
            screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.id),
        ).toEqual(["certificates", "signature-appearance"]);

        fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
        expect(screen.getByRole("heading", { name: "Timestamps" })).toHaveAttribute(
            "id",
            "timestamps",
        );
        fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
        expect(screen.queryByRole("heading", { name: "Timestamps" })).not.toBeInTheDocument();
    });

    it("opens Advanced for a link to the timestamps, also one followed later", async () => {
        vi.mocked(getSigningSettings).mockResolvedValue(settings());
        window.location.hash = "#timestamps";
        const { unmount } = render(<SigningSettingsPage />);
        expect(await screen.findByRole("heading", { name: "Timestamps" })).toBeInTheDocument();
        unmount();

        window.location.hash = "";
        render(<SigningSettingsPage />);
        await screen.findByRole("heading", { name: "Certificates" });
        expect(screen.queryByRole("heading", { name: "Timestamps" })).not.toBeInTheDocument();
        window.location.hash = "#signature-appearance";
        fireEvent(window, new HashChangeEvent("hashchange"));
        expect(screen.queryByRole("heading", { name: "Timestamps" })).not.toBeInTheDocument();
        window.location.hash = "#timestamps";
        fireEvent(window, new HashChangeEvent("hashchange"));
        expect(await screen.findByRole("heading", { name: "Timestamps" })).toBeInTheDocument();
    });

    it("offers a retry when the settings cannot be loaded", async () => {
        vi.mocked(getSigningSettings)
            .mockRejectedValueOnce(new Error("offline"))
            .mockResolvedValueOnce(settings());
        render(<SigningSettingsPage />);

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "Could not load your signing settings. Please try again.",
        );
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));

        expect(
            await screen.findByRole("heading", { name: "Certificates" }),
        ).toBeInTheDocument();
        expect(getSigningSettings).toHaveBeenCalledTimes(2);
    });
});
