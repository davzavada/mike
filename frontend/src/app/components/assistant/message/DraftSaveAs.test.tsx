import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
    getAssistantDraft: vi.fn(),
    replaceWithAssistantDraft: vi.fn(),
    saveAssistantDraftAsNew: vi.fn(),
    overwriteWithAssistantDraft: vi.fn(),
}));

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    ...api,
}));

import { DocDownloadBlock } from "./EventBlocks";

const draft = (state: string, extra: Record<string, unknown> = {}) => ({
    state,
    document_id: "doc-1",
    version_id: "draft-1",
    filename: "lease.docx",
    download_url: "/download/draft-1",
    new_document_id: null,
    ...extra,
});

function renderCard(onDraftSaved = vi.fn()) {
    render(
        <DocDownloadBlock
            filename="lease.docx"
            download_url="/download/draft-1"
            draft={{ documentId: "doc-1", versionId: "draft-1" }}
            onDraftSaved={onDraftSaved}
        />,
    );
    return onDraftSaved;
}

describe("an assistant's draft of a document", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("is marked as a draft and offers Save as", async () => {
        api.getAssistantDraft.mockResolvedValue(draft("draft"));
        renderCard();

        expect(await screen.findByText("Draft")).toBeInTheDocument();
        expect(
            screen.getByRole("button", { name: "Save the draft of lease.docx" }),
        ).toBeInTheDocument();
        expect(api.getAssistantDraft).toHaveBeenCalledWith("doc-1", "draft-1");
    });

    it("saves the draft as a new version from the Save as menu", async () => {
        api.getAssistantDraft.mockResolvedValue(draft("draft"));
        api.replaceWithAssistantDraft.mockResolvedValue(draft("replaced"));
        const onDraftSaved = renderCard();
        const user = userEvent.setup();

        await user.click(
            await screen.findByRole("button", {
                name: "Save the draft of lease.docx",
            }),
        );
        await user.click(await screen.findByRole("menuitem", { name: /New version/ }));

        await waitFor(() =>
            expect(onDraftSaved).toHaveBeenCalledWith("replaced", null),
        );
        expect(api.replaceWithAssistantDraft).toHaveBeenCalledWith(
            "doc-1",
            "draft-1",
        );
        expect(await screen.findByText("Saved as a new version")).toBeInTheDocument();
        expect(
            screen.queryByRole("button", { name: "Save the draft of lease.docx" }),
        ).not.toBeInTheDocument();
    });

    it("writes the draft over the current version", async () => {
        api.getAssistantDraft.mockResolvedValue(draft("draft"));
        api.overwriteWithAssistantDraft.mockResolvedValue(draft("overwritten"));
        const onDraftSaved = renderCard();
        const user = userEvent.setup();

        await user.click(
            await screen.findByRole("button", {
                name: "Save the draft of lease.docx",
            }),
        );
        await user.click(await screen.findByRole("menuitem", { name: /Replace/ }));

        await waitFor(() =>
            expect(onDraftSaved).toHaveBeenCalledWith("overwritten", null),
        );
        expect(api.overwriteWithAssistantDraft).toHaveBeenCalledWith("doc-1", "draft-1");
        expect(api.replaceWithAssistantDraft).not.toHaveBeenCalled();
        expect(await screen.findByText("Saved over the original")).toBeInTheDocument();
    });

    it("saves the draft as a new document", async () => {
        api.getAssistantDraft.mockResolvedValue(draft("draft"));
        api.saveAssistantDraftAsNew.mockResolvedValue(
            draft("saved_as_new", { new_document_id: "doc-2" }),
        );
        const onDraftSaved = renderCard();
        const user = userEvent.setup();

        await user.click(
            await screen.findByRole("button", {
                name: "Save the draft of lease.docx",
            }),
        );
        await user.click(
            await screen.findByRole("menuitem", { name: /New document/ }),
        );

        await waitFor(() =>
            expect(onDraftSaved).toHaveBeenCalledWith("saved_as_new", "doc-2"),
        );
        expect(await screen.findByText("Saved as a new document")).toBeInTheDocument();
    });

    it("shows a draft saved earlier as saved, without Save as", async () => {
        api.getAssistantDraft.mockResolvedValue(draft("replaced"));
        renderCard();

        expect(await screen.findByText("Saved as a new version")).toBeInTheDocument();
        expect(
            screen.queryByRole("button", { name: "Save the draft of lease.docx" }),
        ).not.toBeInTheDocument();
    });

    it("does not ask about drafts for an ordinary document", () => {
        render(
            <DocDownloadBlock
                filename="lease.docx"
                download_url="/download/v1"
            />,
        );
        expect(api.getAssistantDraft).not.toHaveBeenCalled();
        expect(screen.queryByText("Draft")).not.toBeInTheDocument();
    });
});
