import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
    getDocument: vi.fn(),
    deleteDocument: vi.fn(),
}));

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    ...api,
}));

import { MikeApiError } from "@/app/lib/mikeApi";
import { DocDownloadBlock } from "./EventBlocks";

function notFound() {
    return new MikeApiError({ status: 404, message: "Document not found" });
}

function renderCard(onReplaced = vi.fn()) {
    render(
        <DocDownloadBlock
            filename="Term sheet.pdf"
            download_url="/single-documents/pdf-1/file"
            replaces={{ document_id: "docx-1", filename: "Term sheet.docx" }}
            onReplaced={onReplaced}
        />,
    );
    return onReplaced;
}

describe("a PDF the assistant converted from a project document", () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it("keeps the original until the user confirms Replace original", async () => {
        api.getDocument.mockResolvedValue({ id: "docx-1" });
        api.deleteDocument.mockResolvedValue(undefined);
        const onReplaced = renderCard();
        const user = userEvent.setup();

        expect(
            await screen.findByText(/^Converted from Term sheet/),
        ).toBeInTheDocument();
        await user.click(
            screen.getByRole("button", {
                name: "Replace Term sheet.docx with Term sheet.pdf",
            }),
        );
        expect(api.deleteDocument).not.toHaveBeenCalled();
        expect(await screen.findByText("Replace the original?")).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Replace" }));
        await waitFor(() =>
            expect(api.deleteDocument).toHaveBeenCalledWith("docx-1"),
        );
        expect(onReplaced).toHaveBeenCalledTimes(1);
        expect(
            await screen.findByText(/^Replaced Term sheet/),
        ).toBeInTheDocument();
    });

    it("does not delete when the user cancels", async () => {
        api.getDocument.mockResolvedValue({ id: "docx-1" });
        renderCard();
        const user = userEvent.setup();

        await user.click(
            await screen.findByRole("button", {
                name: "Replace Term sheet.docx with Term sheet.pdf",
            }),
        );
        await user.click(screen.getByRole("button", { name: "Cancel" }));
        expect(api.deleteDocument).not.toHaveBeenCalled();
    });

    it("shows an original that is already gone as replaced, without the button", async () => {
        api.getDocument.mockRejectedValue(notFound());
        renderCard();

        expect(
            await screen.findByText(/^Replaced Term sheet/),
        ).toBeInTheDocument();
        expect(
            screen.queryByRole("button", { name: /Replace Term sheet.docx/ }),
        ).not.toBeInTheDocument();
    });
});
