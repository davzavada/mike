import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Chat, Document, Project } from "@/app/components/shared/types";
import { ProjectHome } from "./ProjectHome";

const project = {
    id: "p1",
    name: "Solar Turbines",
    cm_number: "CM-7",
    practice: null,
    documents: [
        { id: "d1", filename: "Term sheet.pdf", file_type: "pdf", created_at: "2026-12-01T10:00:00Z" },
        { id: "d2", filename: "Memo.docx", file_type: "docx", created_at: "2026-12-05T10:00:00Z" },
    ] as Document[],
} as unknown as Project;

const chats = [
    { id: "c1", title: "Review of terms", created_at: new Date().toISOString() },
    { id: "c2", title: null, created_at: "2020-01-01T00:00:00Z" },
] as Chat[];

describe("ProjectHome", () => {
    it("shows the project, the composer, recent files and grouped chats", async () => {
        const user = userEvent.setup();
        const onOpenDocument = vi.fn();
        const onOpenChat = vi.fn();
        const onOpenFileList = vi.fn();
        render(
            <ProjectHome
                project={project}
                chats={chats}
                chatsLoading={false}
                composer={<textarea aria-label="Composer" />}
                onOpenDocument={onOpenDocument}
                onOpenChat={onOpenChat}
                onOpenFileList={onOpenFileList}
            />,
        );

        expect(screen.getByRole("heading", { name: "Solar Turbines" })).toBeVisible();
        expect(screen.getByText("CM-7")).toBeVisible();
        expect(screen.getByRole("textbox", { name: "Composer" })).toBeVisible();

        const files = screen.getByRole("region", { name: "Recent files" });
        const rows = within(files).getAllByRole("button").slice(1);
        expect(rows.map((row) => row.textContent)).toEqual([
            expect.stringMatching(/^Memo/),
            expect.stringMatching(/^Term sheet/),
        ]);
        await user.click(rows[0]);
        expect(onOpenDocument).toHaveBeenCalledWith(project.documents![1]);
        await user.click(within(files).getByRole("button", { name: "Open full file list" }));
        expect(onOpenFileList).toHaveBeenCalled();

        const history = screen.getByRole("region", { name: "Chat history" });
        expect(within(history).getByText("Today")).toBeVisible();
        expect(within(history).getByText("Older")).toBeVisible();
        expect(within(history).getByText("Untitled chat")).toBeVisible();
        await user.click(within(history).getByRole("button", { name: "Review of terms" }));
        expect(onOpenChat).toHaveBeenCalledWith("c1");
    });

    it("says when the project has no files or chats yet", () => {
        render(
            <ProjectHome
                project={{ ...project, documents: [] } as Project}
                chats={[]}
                chatsLoading={false}
                composer={null}
                onOpenDocument={() => {}}
                onOpenChat={() => {}}
                onOpenFileList={() => {}}
            />,
        );
        expect(screen.getByText("No files yet")).toBeVisible();
        expect(screen.getByText("No chats yet")).toBeVisible();
    });
});
