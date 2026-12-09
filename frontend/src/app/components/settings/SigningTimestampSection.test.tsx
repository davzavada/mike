import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    testSigningTimestamp,
    updateSigningSettings,
    type SigningSettings,
} from "@/app/lib/mikeApi";
import { apiError, mfaError, settings } from "@/app/components/signing/__tests__/signingTestKit";
import { SigningTimestampSection } from "./SigningTimestampSection";

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    testSigningTimestamp: vi.fn(),
    updateSigningSettings: vi.fn(),
}));

vi.mock("@/app/components/popups/MfaVerificationPopup", () => ({
    MfaVerificationPopup: ({ open, onVerified }: { open: boolean; onVerified: () => void }) =>
        open ? <button onClick={onVerified}>Verified</button> : null,
}));

const SAVED: SigningSettings["timestamp"] = {
    url: "https://tsa.example/tsr",
    username: "jana",
    password_stored: true,
};

function setup(timestamp: SigningSettings["timestamp"] = settings().timestamp) {
    const onSaved = vi.fn();
    render(<SigningTimestampSection timestamp={timestamp} onSaved={onSaved} />);
    return onSaved;
}

const url = () => screen.getByLabelText("Address of the timestamp authority");
const save = () => screen.getByRole("button", { name: "Save" });
const test = () => screen.getByRole("button", { name: "Test" });

describe("SigningTimestampSection", () => {
    beforeEach(() => {
        vi.mocked(testSigningTimestamp).mockReset();
        vi.mocked(updateSigningSettings).mockReset();
    });

    it("starts empty with nothing to save or test", () => {
        setup();

        expect(screen.getByRole("heading", { name: "Timestamps" })).toHaveAttribute(
            "id",
            "timestamps",
        );
        expect(url()).toHaveValue("");
        expect(save()).toBeDisabled();
        expect(test()).toBeDisabled();
        expect(
            screen.queryByRole("button", { name: "Remove saved password" }),
        ).not.toBeInTheDocument();
    });

    it("saves the address, name and a typed password", async () => {
        const saved = settings({ timestamp: SAVED });
        vi.mocked(updateSigningSettings).mockResolvedValue(saved);
        const onSaved = setup();

        fireEvent.change(url(), { target: { value: " https://tsa.example/tsr " } });
        fireEvent.change(screen.getByLabelText("User name"), {
            target: { value: "jana" },
        });
        fireEvent.change(screen.getByLabelText("Password"), {
            target: { value: "tajne" },
        });
        fireEvent.click(save());

        await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
        expect(updateSigningSettings).toHaveBeenCalledWith({
            timestamp: {
                url: "https://tsa.example/tsr",
                username: "jana",
                password: "tajne",
            },
        });
        expect(screen.getByRole("status")).toHaveTextContent("Saved.");
        // The typed password is not kept in the field once it is stored.
        expect(screen.getByLabelText("Password")).toHaveValue("");
        expect(url()).toHaveValue("https://tsa.example/tsr");
    });

    it("keeps the stored password when only the address changes", async () => {
        vi.mocked(updateSigningSettings).mockResolvedValue(settings({ timestamp: SAVED }));
        setup(SAVED);
        expect(screen.getByLabelText("Password")).toHaveAttribute("placeholder", "Saved");

        fireEvent.change(url(), { target: { value: "https://other.example/tsr" } });
        fireEvent.click(save());

        await waitFor(() => expect(updateSigningSettings).toHaveBeenCalled());
        expect(updateSigningSettings).toHaveBeenCalledWith({
            timestamp: { url: "https://other.example/tsr", username: "jana" },
        });
    });

    it("removes the stored password on request", async () => {
        const cleared = settings({ timestamp: { ...SAVED, password_stored: false } });
        vi.mocked(updateSigningSettings).mockResolvedValue(cleared);
        const onSaved = setup(SAVED);

        fireEvent.click(screen.getByRole("button", { name: "Remove saved password" }));

        await waitFor(() => expect(onSaved).toHaveBeenCalledWith(cleared));
        expect(updateSigningSettings).toHaveBeenCalledWith({
            timestamp: { url: SAVED.url, username: "jana", password: null },
        });
    });

    it("fills in a known provider's address", async () => {
        const user = userEvent.setup();
        setup();

        await user.click(screen.getByRole("button", { name: "Choose a provider" }));
        await user.click(
            await screen.findByRole("menuitem", { name: "PostSignum, flat rate" }),
        );

        expect(url()).toHaveValue("https://tsa.postsignum.cz:444/TSS/HttpTspServer/");
        expect(save()).toBeEnabled();
    });

    it("tests the saved authority and says when it answered", async () => {
        vi.mocked(testSigningTimestamp).mockResolvedValue({
            time: "2026-12-09T13:05:12.000Z",
        });
        setup(SAVED);

        fireEvent.click(test());

        expect(await screen.findByRole("status")).toHaveTextContent(
            /^The authority answered with a timestamp of /,
        );
    });

    it("tests only what is saved, so an edited address must be saved first", () => {
        setup(SAVED);

        fireEvent.change(url(), { target: { value: "https://other.example/tsr" } });

        expect(test()).toBeDisabled();
    });

    it("shows why the authority refused", async () => {
        vi.mocked(testSigningTimestamp).mockRejectedValue(
            apiError(
                "The timestamp authority refused the user name or password. Check them in Settings.",
            ),
        );
        setup(SAVED);

        fireEvent.click(test());

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "The timestamp authority refused the user name or password.",
        );
    });

    it("shows a refused address and keeps the draft", async () => {
        vi.mocked(updateSigningSettings).mockRejectedValue(new Error("offline"));
        const onSaved = setup();
        fireEvent.change(url(), { target: { value: "ftp://nope" } });

        fireEvent.click(save());

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "The timestamp settings could not be saved. Try again.",
        );
        expect(url()).toHaveValue("ftp://nope");
        expect(onSaved).not.toHaveBeenCalled();
    });

    it("saves and tests again once the second factor is given", async () => {
        const saved = settings({ timestamp: SAVED });
        vi.mocked(updateSigningSettings)
            .mockRejectedValueOnce(mfaError())
            .mockResolvedValueOnce(saved);
        vi.mocked(testSigningTimestamp)
            .mockRejectedValueOnce(mfaError())
            .mockResolvedValueOnce({ time: "2026-12-09T13:05:12.000Z" });
        const onSaved = setup(SAVED);

        fireEvent.change(url(), { target: { value: "https://other.example/tsr" } });
        fireEvent.click(save());
        fireEvent.click(await screen.findByRole("button", { name: "Verified" }));
        await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));

        fireEvent.click(test());
        fireEvent.click(await screen.findByRole("button", { name: "Verified" }));
        await waitFor(() => expect(testSigningTimestamp).toHaveBeenCalledTimes(2));
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
});
