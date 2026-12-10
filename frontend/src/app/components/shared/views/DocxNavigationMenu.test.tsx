import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { Editor } from "@docx-editor.dev/core/contracts/editor";
import { DocxNavigationMenu } from "./DocxNavigationMenu";

vi.mock("@docx-editor.dev/react", () => ({ useEditorSnapshot: vi.fn() }));

function fakeEditor(options: { changes?: number; mode?: string } = {}) {
    const editor = {
        snapshot: () => ({ editable: true, editingMode: options.mode ?? "editing" }),
        getReviewItems: () => [
            { kind: "comment", key: "comment-1" },
            ...Array.from({ length: options.changes ?? 2 }, (_, index) => ({
                kind: "revision",
                key: `change-${index}`,
            })),
        ],
        exec: vi.fn().mockReturnValue({ ok: true, changed: true }),
    };
    return editor;
}

it("follows native overflow mounts, closes More on selection, and restores a menu at wide widths", async () => {
    const toolbar = document.createElement("div");
    const trigger = document.createElement("button");
    trigger.dataset.slot = "toolbar.more";
    trigger.textContent = "More";
    toolbar.append(trigger);
    document.body.append(toolbar);
    const toggle = vi.fn();
    const { rerender, unmount } = render(<DocxNavigationMenu toolbar={toolbar} open={false} onToggle={toggle} />);
    try {
        expect(screen.getAllByRole("button", { name: "More" })).toHaveLength(1);
        expect(screen.queryByRole("button", { name: "Navigation pane" })).toBeNull();
        const panel = document.createElement("div");
        panel.className = "docx-toolbar__more-panel";
        await act(async () => { toolbar.append(panel); });
        const action = await screen.findByRole("button", { name: "Navigation pane" });
        expect(panel).toContainElement(action);
        expect(action).toHaveAttribute("aria-pressed", "false");
        const close = vi.fn(() => panel.remove());
        trigger.addEventListener("click", close);
        fireEvent.click(action);
        expect(toggle).toHaveBeenCalledOnce();
        expect(close).toHaveBeenCalledOnce();
        expect(trigger).toHaveFocus();
        await waitFor(() => expect(screen.queryByRole("button", { name: "Navigation pane" })).toBeNull());
        rerender(<DocxNavigationMenu toolbar={toolbar} open onToggle={toggle} />);
        await act(async () => { toolbar.append(panel); });
        expect(await screen.findByRole("button", { name: "Navigation pane" })).toHaveAttribute("aria-pressed", "true");
        await act(async () => { panel.remove(); trigger.remove(); });
        expect(await screen.findByRole("button", { name: "More" })).toHaveAttribute("aria-haspopup", "menu");
        // Resizing back restores EigenPal's menu without a duplicate trigger.
        await act(async () => { toolbar.append(trigger); });
        await waitFor(() => expect(screen.getAllByRole("button", { name: "More" })).toHaveLength(1));
    } finally {
        unmount();
        toolbar.remove();
    }
});

it("accepts or rejects every tracked change from the More menu", async () => {
    const user = userEvent.setup();
    const toolbar = document.createElement("div");
    document.body.append(toolbar);
    const editor = fakeEditor();
    const { unmount } = render(
        <DocxNavigationMenu toolbar={toolbar} open={false} onToggle={vi.fn()} editor={editor as unknown as Editor} />,
    );
    try {
        await user.click(screen.getByRole("button", { name: "More" }));
        await user.click(await screen.findByRole("menuitem", { name: "Accept all changes" }));
        expect(editor.exec).toHaveBeenCalledWith({
            type: "resolveAllReviewChanges",
            action: "accept",
            scope: "document",
        });
        await user.click(screen.getByRole("button", { name: "More" }));
        await user.click(await screen.findByRole("menuitem", { name: "Reject all changes" }));
        expect(editor.exec).toHaveBeenLastCalledWith({
            type: "resolveAllReviewChanges",
            action: "reject",
            scope: "document",
        });
    } finally {
        unmount();
        toolbar.remove();
    }
});

it("offers them in EigenPal's own overflow panel and closes it afterwards", async () => {
    const toolbar = document.createElement("div");
    const trigger = document.createElement("button");
    trigger.dataset.slot = "toolbar.more";
    const panel = document.createElement("div");
    panel.className = "docx-toolbar__more-panel";
    toolbar.append(trigger, panel);
    document.body.append(toolbar);
    const close = vi.fn();
    trigger.addEventListener("click", close);
    const editor = fakeEditor();
    editor.exec.mockReturnValue({ ok: false, code: "unsupported", reason: "internal detail" });
    const { unmount } = render(
        <DocxNavigationMenu toolbar={toolbar} open={false} onToggle={vi.fn()} editor={editor as unknown as Editor} />,
    );
    try {
        const action = await screen.findByRole("button", { name: "Accept all changes" });
        expect(panel).toContainElement(action);
        fireEvent.click(action);
        expect(close).toHaveBeenCalledOnce();
        // A refusal is reported in the app's words, not the engine's.
        expect(
            await screen.findByText("This action could not be applied. Please try again."),
        ).toBeVisible();
        expect(screen.queryByText("internal detail")).toBeNull();
    } finally {
        unmount();
        toolbar.remove();
    }
});

it.each([
    ["nothing is tracked", fakeEditor({ changes: 0 })],
    ["the document is only viewed", fakeEditor({ mode: "viewing" })],
    ["there is no editor yet", null],
])("leaves them out when %s", async (_, editor) => {
    const user = userEvent.setup();
    const toolbar = document.createElement("div");
    document.body.append(toolbar);
    const { unmount } = render(
        <DocxNavigationMenu toolbar={toolbar} open={false} onToggle={vi.fn()} editor={editor as unknown as Editor | null} />,
    );
    try {
        await user.click(screen.getByRole("button", { name: "More" }));
        expect(await screen.findByRole("menuitemcheckbox", { name: "Navigation pane" })).toBeVisible();
        expect(screen.queryByRole("menuitem", { name: "Accept all changes" })).toBeNull();
    } finally {
        unmount();
        toolbar.remove();
    }
});
