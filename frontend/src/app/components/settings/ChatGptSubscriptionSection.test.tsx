import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatGptSubscriptionStatus } from "@/app/lib/mikeApi";
import { ChatGptSubscriptionSection } from "./ChatGptSubscriptionSection";

const api = vi.hoisted(() => ({
    get: vi.fn(),
    start: vi.fn(),
    cancel: vi.fn(),
    disconnect: vi.fn(),
    reloadProfile: vi.fn(),
    notifyError: vi.fn(),
}));

vi.mock("@/app/lib/mikeApi", async (original) => ({
    ...(await original<typeof import("@/app/lib/mikeApi")>()),
    getChatGptSubscription: api.get,
    startChatGptSubscriptionLogin: api.start,
    cancelChatGptSubscriptionLogin: api.cancel,
    disconnectChatGptSubscription: api.disconnect,
}));

vi.mock("@/app/contexts/UserProfileContext", () => ({
    useUserProfile: () => ({ reloadProfile: api.reloadProfile }),
}));

vi.mock("@/app/lib/userFacingError", () => ({ notifyError: api.notifyError }));

vi.mock("@/app/components/popups/MfaVerificationPopup", () => ({
    MfaVerificationPopup: () => null,
}));

// Covered by its own test; here only whether it is shown.
vi.mock("@/app/components/settings/ChatGptSubscriptionUsage", () => ({
    ChatGptSubscriptionUsage: () => <div data-testid="plan-usage" />,
}));

const status = (
    overrides: Partial<ChatGptSubscriptionStatus> = {},
): ChatGptSubscriptionStatus => ({
    available: true,
    connected: false,
    account: null,
    plan: null,
    loginUrl: null,
    loginCode: null,
    loginFailed: false,
    ...overrides,
});

const LOGIN_URL = "https://auth.openai.com/codex/device";
const waiting = status({ loginUrl: LOGIN_URL, loginCode: "ABCD-12345" });
const connected = status({
    connected: true,
    account: "person@example.com",
    plan: "plus",
});

describe("ChatGptSubscriptionSection", () => {
    beforeEach(() => {
        for (const mock of Object.values(api)) mock.mockReset();
        api.reloadProfile.mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("renders nothing where the deployment has not enabled it", async () => {
        api.get.mockResolvedValue(status({ available: false }));
        const { container } = render(<ChatGptSubscriptionSection />);
        await waitFor(() => expect(api.get).toHaveBeenCalled());
        expect(container).toBeEmptyDOMElement();
    });

    it("renders nothing when the server has no such route", async () => {
        api.get.mockRejectedValue(new Error("404"));
        const { container } = render(<ChatGptSubscriptionSection />);
        await waitFor(() => expect(api.get).toHaveBeenCalled());
        expect(container).toBeEmptyDOMElement();
        expect(api.notifyError).not.toHaveBeenCalled();
    });

    it("connects: the page and the code, then the account once the code is entered", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        api.get.mockResolvedValue(status());
        api.start.mockResolvedValue(waiting);
        render(<ChatGptSubscriptionSection />);

        expect(await screen.findByText("Not connected")).toBeInTheDocument();
        expect(screen.queryByTestId("plan-usage")).not.toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Connect" }));

        const link = await screen.findByRole("link", {
            name: "Open the ChatGPT sign-in page",
        });
        expect(link).toHaveAttribute("href", LOGIN_URL);
        expect(link).toHaveAttribute("target", "_blank");
        expect(screen.getByLabelText("Sign-in code")).toHaveTextContent(
            "ABCD-12345",
        );
        expect(api.reloadProfile).not.toHaveBeenCalled();

        // Still waiting on the first ask, connected on the second.
        api.get.mockResolvedValueOnce(waiting).mockResolvedValue(connected);
        await act(() => vi.advanceTimersByTimeAsync(3000));
        expect(screen.getByLabelText("Sign-in code")).toBeInTheDocument();
        await act(() => vi.advanceTimersByTimeAsync(3000));

        expect(
            await screen.findByText("person@example.com, plus plan"),
        ).toBeInTheDocument();
        expect(screen.getByTestId("plan-usage")).toBeInTheDocument();
        expect(screen.queryByLabelText("Sign-in code")).not.toBeInTheDocument();
        expect(api.reloadProfile).toHaveBeenCalledTimes(1);

        // Nothing is asked once the sign-in is over.
        const asked = api.get.mock.calls.length;
        await act(() => vi.advanceTimersByTimeAsync(10_000));
        expect(api.get).toHaveBeenCalledTimes(asked);
    });

    it("copies the code", async () => {
        const user = userEvent.setup();
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: { writeText },
        });
        api.get.mockResolvedValue(waiting);
        render(<ChatGptSubscriptionSection />);

        await user.click(
            await screen.findByRole("button", { name: "Copy code" }),
        );
        expect(writeText).toHaveBeenCalledWith("ABCD-12345");
        expect(
            await screen.findByRole("button", { name: "Copied" }),
        ).toBeInTheDocument();
    });

    it("gives up a waiting sign-in", async () => {
        const user = userEvent.setup();
        api.get.mockResolvedValue(waiting);
        api.cancel.mockResolvedValue(status());
        render(<ChatGptSubscriptionSection />);

        await user.click(await screen.findByRole("button", { name: "Cancel" }));
        await waitFor(() =>
            expect(
                screen.queryByLabelText("Sign-in code"),
            ).not.toBeInTheDocument(),
        );
        expect(screen.getByRole("button", { name: "Connect" })).toBeEnabled();
        expect(api.reloadProfile).not.toHaveBeenCalled();
    });

    it("says so when the sign-in ended without a connection", async () => {
        api.get.mockResolvedValue(status({ loginFailed: true }));
        render(<ChatGptSubscriptionSection />);
        expect(
            await screen.findByText(
                "The sign-in did not complete. Start it again.",
            ),
        ).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Connect" })).toBeEnabled();
    });

    it("disconnects and refreshes which models are available", async () => {
        const user = userEvent.setup();
        api.get.mockResolvedValue(connected);
        api.disconnect.mockResolvedValue(status());
        render(<ChatGptSubscriptionSection />);

        await user.click(
            await screen.findByRole("button", { name: "Disconnect" }),
        );
        expect(await screen.findByText("Not connected")).toBeInTheDocument();
        expect(screen.queryByTestId("plan-usage")).not.toBeInTheDocument();
        expect(api.reloadProfile).toHaveBeenCalledTimes(1);
    });

    it("reports a sign-in that could not be started", async () => {
        const user = userEvent.setup();
        const refusal = new Error("Codex did not offer a sign-in code.");
        api.get.mockResolvedValue(status());
        api.start.mockRejectedValue(refusal);
        render(<ChatGptSubscriptionSection />);

        await user.click(await screen.findByRole("button", { name: "Connect" }));
        await waitFor(() =>
            expect(api.notifyError).toHaveBeenCalledWith(
                refusal,
                expect.objectContaining({
                    action: "connect your ChatGPT subscription",
                }),
            ),
        );
        expect(screen.getByRole("button", { name: "Connect" })).toBeEnabled();
    });
});
