import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatInput } from "./ChatInput";

vi.mock("@/app/lib/mikeApi", () => ({
    listWorkflows: vi.fn(async () => []),
    uploadProjectDocument: vi.fn(),
    uploadStandaloneDocument: vi.fn(),
}));
vi.mock("@/app/hooks/useSelectedModel", () => ({
    useSelectedModel: () => ["claude-sonnet-4-6", vi.fn()],
    useSelectedReasoning: () => ["high", vi.fn()],
}));
vi.mock("@/app/hooks/useConfiguredModels", () => ({
    useConfiguredModels: () => [],
}));
vi.mock("@/app/contexts/UserProfileContext", () => ({
    useUserProfile: () => ({ profile: null }),
}));
vi.mock("@/app/lib/modelAvailability", () => ({
    getModelProvider: vi.fn(),
    isModelAvailable: vi.fn(() => true),
}));
vi.mock("./AddDocButton", () => ({ AddDocButton: () => null }));
vi.mock("./UploadOverlay", () => ({ UploadOverlay: () => null }));
vi.mock("../shared/FileTypeIcon", () => ({ FileTypeIcon: () => null }));
vi.mock("../modals/AddDocumentsModal", () => ({
    AddDocumentsModal: () => null,
}));
vi.mock("./AssistantWorkflowModal", () => ({
    AssistantWorkflowModal: () => null,
}));
vi.mock("../popups/ApiKeyMissingPopup", () => ({
    ApiKeyMissingPopup: () => null,
}));
vi.mock("./ModelToggle", () => ({ ModelToggle: () => null }));

class ResizeObserverMock {
    observe() {}
    disconnect() {}
    unobserve() {}
}

function view(
    isLoading: boolean,
    onSubmit: () => void,
    chatKey = "c1",
    onCancel: () => void = vi.fn(),
) {
    return (
        <ChatInput
            onSubmit={onSubmit}
            onCancel={onCancel}
            isLoading={isLoading}
            chatKey={chatKey}
        />
    );
}

describe("ChatInput queue", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal("ResizeObserver", ResizeObserverMock);
    });

    it("queues messages written during an answer and sends them one per finished answer", async () => {
        const user = userEvent.setup();
        const onSubmit = vi.fn();
        const { rerender } = render(view(true, onSubmit));
        const box = screen.getByRole("combobox");
        expect(box).toHaveAttribute("placeholder", "Add a message to send next…");

        await user.type(box, "First follow-up{Meta>}{Enter}{/Meta}");
        await user.type(box, "Second");
        await user.click(screen.getByRole("button", { name: "Queue message" }));
        expect(onSubmit).not.toHaveBeenCalled();
        const queue = screen.getByRole("list", { name: "Queued messages" });
        expect(queue).toHaveTextContent("First follow-up");
        expect(queue).toHaveTextContent("Second");
        // Stopping the answer is still one click away.
        expect(screen.getByRole("button", { name: "Stop response" })).toBeInTheDocument();

        rerender(view(false, onSubmit));
        await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
        expect(onSubmit.mock.calls[0][0]).toMatchObject({
            role: "user",
            content: "First follow-up",
        });

        // The next answer runs, then finishes: the second message goes.
        rerender(view(true, onSubmit));
        rerender(view(false, onSubmit));
        await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
        expect(onSubmit.mock.calls[1][0]).toMatchObject({ content: "Second" });
        expect(screen.queryByRole("list", { name: "Queued messages" })).toBeNull();
    });

    it("lets a queued message be removed, and drops the queue on another chat", async () => {
        const user = userEvent.setup();
        const onSubmit = vi.fn();
        const { rerender } = render(view(true, onSubmit));
        const box = screen.getByRole("combobox");
        await user.type(box, "Never mind{Meta>}{Enter}{/Meta}");
        await user.click(screen.getByRole("button", { name: "Remove queued message" }));
        expect(screen.queryByRole("list", { name: "Queued messages" })).toBeNull();

        await user.type(box, "For this chat only{Meta>}{Enter}{/Meta}");
        rerender(view(true, onSubmit, "c2"));
        rerender(view(false, onSubmit, "c2"));
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(onSubmit).not.toHaveBeenCalled();
    });

    it("sends a queued message now: stops the answer and sends it first", async () => {
        const user = userEvent.setup();
        const onSubmit = vi.fn();
        const onCancel = vi.fn();
        const { rerender } = render(view(true, onSubmit, "c1", onCancel));
        const box = screen.getByRole("combobox");
        await user.type(box, "Later{Meta>}{Enter}{/Meta}");
        await user.type(box, "Both emails{Meta>}{Enter}{/Meta}");

        await user.click(screen.getAllByRole("button", { name: "Send now" })[1]);
        expect(onCancel).toHaveBeenCalledTimes(1);
        expect(onSubmit).not.toHaveBeenCalled();

        // The stopped answer ends; the chosen message goes before the other.
        rerender(view(false, onSubmit, "c1", onCancel));
        await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
        expect(onSubmit.mock.calls[0][0]).toMatchObject({ content: "Both emails" });
        expect(screen.getByRole("list", { name: "Queued messages" })).toHaveTextContent("Later");
    });
});
