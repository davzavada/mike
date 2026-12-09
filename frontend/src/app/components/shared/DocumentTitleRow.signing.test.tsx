import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
    openSignDocument,
    type SignDocumentRequest,
} from "@/app/components/signing/SignDocumentHost";
import { DocumentTitleRow } from "./DocumentTitleRow";
import type { PanelDocument } from "./types";

vi.mock("@/app/components/signing/SignDocumentHost", () => ({
    openSignDocument: vi.fn(),
}));

const base = { document_id: "doc-1", metadata: [], quotes: [] };
const pdf = { ...base, title: "Smlouva.pdf", type: "pdf" } as unknown as PanelDocument;

beforeEach(() => vi.mocked(openSignDocument).mockReset());

function request(): SignDocumentRequest {
    return vi.mocked(openSignDocument).mock.calls[0][0];
}

it("opens the Sign dialog for the document in view", () => {
    render(<DocumentTitleRow document={pdf} isReloading={false} />);

    fireEvent.click(screen.getByRole("button", { name: "Sign" }));

    expect(request()).toMatchObject({ documentId: "doc-1", filename: "Smlouva.pdf" });
});

it("moves the viewer to the signed version", () => {
    const onVersionChange = vi.fn();
    render(
        <DocumentTitleRow
            document={pdf}
            isReloading={false}
            onVersionChange={onVersionChange}
        />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign" }));

    request().onSigned?.({
        output: "version",
        document_id: "doc-1",
        version: { id: "v2", version_number: 2, filename: "Smlouva.pdf" },
    });

    expect(onVersionChange).toHaveBeenCalledWith(
        expect.objectContaining({
            id: "v2",
            version_number: 2,
            source: "signed",
            filename: "Smlouva.pdf",
        }),
    );
});

it("stays on the document when the signed file was saved as a copy", () => {
    const onVersionChange = vi.fn();
    render(
        <DocumentTitleRow
            document={pdf}
            isReloading={false}
            onVersionChange={onVersionChange}
        />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign" }));

    request().onSigned?.({
        output: "copy",
        file: { filename: "Smlouva (podepsáno).pdf", document_id: "d2", version_id: "v1" },
    });

    expect(onVersionChange).not.toHaveBeenCalled();
});

it("offers Sign for a Word file, and not for a spreadsheet or a provider's text", () => {
    const { rerender } = render(
        <DocumentTitleRow
            document={{ ...base, title: "a.docx", type: "docx" } as unknown as PanelDocument}
            isReloading={false}
        />,
    );
    expect(screen.getByRole("button", { name: "Sign" })).toBeInTheDocument();

    rerender(
        <DocumentTitleRow
            document={{ ...base, title: "a.xlsx", type: "spreadsheet" } as unknown as PanelDocument}
            isReloading={false}
        />,
    );
    expect(screen.queryByRole("button", { name: "Sign" })).not.toBeInTheDocument();

    rerender(
        <DocumentTitleRow
            document={{ ...base, title: "Rozsudek", type: "case" } as unknown as PanelDocument}
            isReloading={false}
        />,
    );
    expect(screen.queryByRole("button", { name: "Sign" })).not.toBeInTheDocument();
});
