import { fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vitest";
import type { Document } from "@/app/components/shared/types";
import type { DocumentVersion } from "@/app/lib/mikeApi";
import { DocumentSidePanel } from "./DocumentSidePanel";

// Stand in for a viewer whose context menu portals to document.body.
vi.mock("@/app/components/shared/views/DocxView", () => ({
    DocxView: () =>
        createPortal(<button type="button">Viewer menu item</button>, document.body),
}));

const doc: Document = {
    id: "doc-1",
    project_id: "project-1",
    filename: "agreement.docx",
    file_type: "docx",
    storage_path: "documents/agreement.docx",
    pdf_storage_path: null,
    size_bytes: 1024,
    page_count: null,
    structure_tree: null,
    status: "ready",
    created_at: "2026-09-27T00:00:00Z",
};

function renderPanel(
    onClose = vi.fn(),
    options: {
        readOnly?: boolean;
        versions?: DocumentVersion[];
        onSign?: (doc: Document) => void;
    } = {},
) {
    render(
        <DocumentSidePanel
            doc={doc}
            readOnly={options.readOnly ?? true}
            versions={options.versions ?? []}
            versionsLoading={false}
            onClose={onClose}
            onLoadVersions={vi.fn()}
            onSelectVersion={vi.fn()}
            onDownloadDocument={vi.fn()}
            onDownloadVersion={vi.fn()}
            onRenameVersion={vi.fn()}
            onDeleteVersion={vi.fn()}
            onUploadNewVersion={vi.fn()}
            onReplaceVersion={vi.fn()}
            onDelete={vi.fn()}
            onSign={options.onSign}
        />,
    );
    return onClose;
}

it("stays open for portaled menus opened from the viewer, but closes on a real outside press", async () => {
    const onClose = renderPanel();
    fireEvent.pointerDown(await screen.findByRole("button", { name: "Viewer menu item" }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledOnce();
});

it("titles the document view and lists the latest version first", () => {
    const version = (n: number, createdAt: string): DocumentVersion => ({
        id: `v${n}`,
        version_number: n,
        source: "upload",
        created_at: createdAt,
        filename: `agreement-v${n}.docx`,
    });
    renderPanel(vi.fn(), {
        readOnly: false,
        // Out of order on purpose: the list must not rely on the API's order.
        versions: [
            version(1, "2026-09-01T00:00:00Z"),
            version(3, "2026-09-02T00:00:00Z"),
            version(2, "2026-09-03T00:00:00Z"),
        ],
    });

    // The title reads the latest version's name without its extension and
    // no longer carries a version chip.
    expect(
        screen.getByRole("heading", { name: "agreement-v3" }),
    ).toHaveAttribute("title", "agreement-v3.docx");
    expect(screen.queryByText("V3")).not.toBeInTheDocument();
    expect(
        screen
            .getAllByRole("button", { name: /^Download Version/ })
            .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
        "Download Version 3",
        "Download Version 2",
        "Download Version 1",
    ]);
});

it("offers Sign beside the upload when the document can be signed", () => {
    const onSign = vi.fn();
    renderPanel(vi.fn(), { readOnly: false, onSign });

    fireEvent.click(screen.getByRole("button", { name: "Sign" }));

    expect(onSign).toHaveBeenCalledWith(doc);
});

it("does not offer Sign where nothing can be signed", () => {
    renderPanel(vi.fn(), { readOnly: false });
    expect(screen.queryByRole("button", { name: "Sign" })).not.toBeInTheDocument();
});

it("does not offer Sign in a read-only panel", () => {
    renderPanel(vi.fn(), { readOnly: true, onSign: vi.fn() });
    expect(screen.queryByRole("button", { name: "Sign" })).not.toBeInTheDocument();
});
