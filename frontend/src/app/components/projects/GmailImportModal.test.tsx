import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    listGmailMessagesForImport: vi.fn(),
    importGmailMessages: vi.fn(),
    notifyError: vi.fn(),
}));

vi.mock("@/app/lib/mikeApi", () => {
    class MikeApiError extends Error {
        status: number;
        code: string | null;
        constructor(args: { message: string; status: number; code?: string | null }) {
            super(args.message);
            this.status = args.status;
            this.code = args.code ?? null;
        }
    }
    return {
        MikeApiError,
        listGmailMessagesForImport: mocks.listGmailMessagesForImport,
        importGmailMessages: mocks.importGmailMessages,
    };
});

vi.mock("@/app/lib/userFacingError", () => ({
    notifyError: mocks.notifyError,
}));

import { MikeApiError } from "@/app/lib/mikeApi";
import { GmailImportModal } from "./GmailImportModal";

const message = (id: string, subject: string, hasAttachments = false) => ({
    id,
    threadId: `t-${id}`,
    subject,
    from: "Okresní soud <podatelna@soud.cz>",
    date: "Thu, 3 Dec 2026 10:00:00 +0100",
    snippet: "Text zprávy",
    hasAttachments,
});

function renderModal(overrides: Partial<Parameters<typeof GmailImportModal>[0]> = {}) {
    const props = {
        open: true,
        onClose: vi.fn(),
        projectId: "project-1",
        folderId: "folder-1",
        onImported: vi.fn(),
        ...overrides,
    };
    render(<GmailImportModal {...props} />);
    return props;
}

describe("GmailImportModal", () => {
    beforeEach(() => {
        for (const mock of Object.values(mocks)) mock.mockReset();
    });

    it("imports the selected messages into the current folder", async () => {
        mocks.listGmailMessagesForImport.mockResolvedValue({
            messages: [message("m1", "Usnesení", true), message("m2", "")],
            next_page_token: null,
        });
        mocks.importGmailMessages.mockResolvedValue({
            files: [{ filename: "Usnesení.eml", document_id: "d1" }],
        });
        const props = renderModal();

        fireEvent.click(await screen.findByLabelText(/Usnesení/));
        expect(screen.getByText("(no subject)")).toBeInTheDocument();
        expect(screen.getByLabelText("Has attachments")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Import" }));

        await waitFor(() => expect(props.onImported).toHaveBeenCalledWith(1));
        expect(mocks.importGmailMessages).toHaveBeenCalledWith("project-1", "folder-1", ["m1"]);
        expect(props.onClose).toHaveBeenCalled();
    });

    it("searches with Gmail's own syntax", async () => {
        mocks.listGmailMessagesForImport.mockResolvedValue({ messages: [], next_page_token: null });
        renderModal();
        await screen.findByText("No messages match this search.");

        fireEvent.change(screen.getByLabelText("Search Gmail"), {
            target: { value: "from:soud has:attachment" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Search" }));

        await waitFor(() =>
            expect(mocks.listGmailMessagesForImport).toHaveBeenLastCalledWith(
                "project-1",
                "from:soud has:attachment",
                null,
                expect.any(AbortSignal),
            ),
        );
    });

    it("points to Connectors when Gmail is not connected", async () => {
        mocks.listGmailMessagesForImport.mockRejectedValue(
            new MikeApiError({ message: "Connect Gmail", status: 409, code: "gmail_not_connected" }),
        );
        renderModal();
        expect(await screen.findByRole("link", { name: "Open Connectors" })).toHaveAttribute(
            "href",
            "/settings/connectors",
        );
        expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
    });

    it("offers a retry when the messages cannot be loaded", async () => {
        mocks.listGmailMessagesForImport
            .mockRejectedValueOnce(new Error("offline"))
            .mockResolvedValueOnce({ messages: [message("m1", "Výzva")], next_page_token: null });
        renderModal();
        fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
        expect(await screen.findByLabelText(/Výzva/)).toBeInTheDocument();
    });

    it("reports a failed import and keeps the selection", async () => {
        mocks.listGmailMessagesForImport.mockResolvedValue({
            messages: [message("m1", "Usnesení")],
            next_page_token: null,
        });
        mocks.importGmailMessages.mockRejectedValue(new Error("boom"));
        const props = renderModal();
        fireEvent.click(await screen.findByLabelText(/Usnesení/));
        fireEvent.click(screen.getByRole("button", { name: "Import" }));

        await waitFor(() =>
            expect(mocks.notifyError).toHaveBeenCalledWith(expect.any(Error), {
                action: "import the messages",
            }),
        );
        expect(props.onClose).not.toHaveBeenCalled();
        expect(screen.getByLabelText(/Usnesení/)).toBeChecked();
    });
});
