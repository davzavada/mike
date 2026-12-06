import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@/app/components/shared/types";
import { ChatContextButton, chatSources } from "./ChatContextButton";

const push = vi.fn();
const loadChats = vi.fn();
const moveChatToProject = vi.fn();
const picker = {
    open: false,
    projects: null as unknown[] | null,
    loading: false,
    selectedId: null as string | null,
    error: null as string | null,
    openPicker: vi.fn(),
    closePicker: vi.fn(),
    setSelectedId: vi.fn(),
    clearError: vi.fn(),
};

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/app/contexts/ChatHistoryContext", () => ({
    useChatHistoryContext: () => ({ loadChats }),
}));
vi.mock("@/app/hooks/useProjectPicker", () => ({
    useProjectPicker: () => picker,
}));
vi.mock("@/app/lib/mikeApi", () => ({
    moveChatToProject: (...args: unknown[]) => moveChatToProject(...args),
}));
vi.mock("@/app/components/modals/ProjectPickerModal", () => ({
    ProjectPickerModal: ({
        open,
        projects,
        primaryAction,
    }: {
        open: boolean;
        projects: { id: string; name: string }[];
        primaryAction: { onClick: () => void; disabled: boolean };
    }) =>
        open ? (
            <div role="dialog">
                {projects.map((project) => (
                    <span key={project.id}>{project.name}</span>
                ))}
                <button
                    type="button"
                    disabled={primaryAction.disabled}
                    onClick={primaryAction.onClick}
                >
                    Confirm move
                </button>
            </div>
        ) : null,
}));

const message = (files: { filename: string; document_id?: string }[]) =>
    ({ role: "user", content: "", files }) as unknown as Message;

describe("chatSources", () => {
    it("lists each attached document once, in first-use order", () => {
        expect(
            chatSources([
                message([
                    { filename: "a.pdf", document_id: "1" },
                    { filename: "b.docx", document_id: "2" },
                ]),
                message([
                    { filename: "a (renamed).pdf", document_id: "1" },
                    { filename: "c.txt" },
                    { filename: "c.txt" },
                ]),
                { role: "assistant", content: "" } as Message,
            ]),
        ).toEqual([
            { key: "1", filename: "a.pdf" },
            { key: "2", filename: "b.docx" },
            { key: "c.txt", filename: "c.txt" },
        ]);
    });
});

describe("ChatContextButton", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        Object.assign(picker, {
            open: false,
            projects: null,
            selectedId: null,
            error: null,
        });
    });

    it("counts the sources and lists them", () => {
        render(
            <ChatContextButton
                chatId="chat-1"
                canMove={false}
                messages={[message([{ filename: "nda.pdf", document_id: "1" }])]}
            />,
        );
        fireEvent.click(
            screen.getByRole("button", { name: "Chat context: 1 source" }),
        );
        expect(screen.getByText("nda.pdf")).toBeTruthy();
        expect(screen.getByText("Not in a project.")).toBeTruthy();
        expect(screen.queryByText("Add to project")).toBeNull();
    });

    it("adds the chat to a writable project and opens it there", async () => {
        moveChatToProject.mockResolvedValue({ project_id: "p-1" });
        const { rerender } = render(
            <ChatContextButton chatId="chat-1" canMove messages={[]} />,
        );
        fireEvent.click(
            screen.getByRole("button", { name: "Chat context: 0 sources" }),
        );
        expect(screen.getByText("No documents attached yet.")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Add to project" }));
        expect(picker.openPicker).toHaveBeenCalled();

        Object.assign(picker, {
            open: true,
            selectedId: "p-1",
            projects: [
                { id: "p-1", name: "Writable", access_role: "owner" },
                { id: "p-2", name: "Read only", access_role: "viewer" },
            ],
        });
        rerender(<ChatContextButton chatId="chat-1" canMove messages={[]} />);
        expect(screen.getByText("Writable")).toBeTruthy();
        expect(screen.queryByText("Read only")).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Confirm move" }));
        await waitFor(() =>
            expect(push).toHaveBeenCalledWith(
                "/projects/p-1/assistant/chat/chat-1",
            ),
        );
        expect(moveChatToProject).toHaveBeenCalledWith("chat-1", "p-1");
        expect(loadChats).toHaveBeenCalled();
    });
});
