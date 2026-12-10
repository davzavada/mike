import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Document } from "@/app/components/shared/types";
import type { DocumentVersion } from "@/app/lib/mikeApi";

// Where the panel puts "Signature Data" and what it asks it to check; the
// section itself is covered in signing/SignatureDetailsSection.test.tsx.

const section = vi.hoisted(() => vi.fn());
vi.mock("@/app/components/signing/SignatureDetailsSection", () => ({
    SignatureDetailsSection: (props: Record<string, unknown>) => {
        section(props);
        return <div>Signature Data</div>;
    },
}));
vi.mock("./views/PdfView", () => ({ PdfView: () => <div>pdf</div> }));
vi.mock("./views/DocxView", () => ({ DocxView: () => <div>docx</div> }));

import { DocumentSidePanel } from "./DocumentSidePanel";

const signedPdf: Document = {
    id: "doc-1",
    project_id: "project-1",
    filename: "Smlouva.pdf",
    file_type: "pdf",
    storage_path: "documents/smlouva.pdf",
    pdf_storage_path: null,
    size_bytes: 2048,
    page_count: 2,
    structure_tree: null,
    status: "ready",
    created_at: "2026-12-09T00:00:00Z",
    signature_count: 1,
    timestamp_count: 0,
};

const version = (n: number): DocumentVersion => ({
    id: `v${n}`,
    version_number: n,
    source: "upload",
    created_at: `2026-12-0${n}T00:00:00Z`,
    filename: "Smlouva.pdf",
    file_type: "pdf",
});

function renderPanel(
    doc: Document,
    options: { versionId?: string; versions?: DocumentVersion[] } = {},
) {
    render(
        <DocumentSidePanel
            doc={doc}
            readOnly={false}
            versionId={options.versionId}
            currentVersionId="v2"
            versions={options.versions ?? [version(1), version(2)]}
            versionsLoading={false}
            onClose={vi.fn()}
            onLoadVersions={vi.fn()}
            onSelectVersion={vi.fn()}
            onDownloadDocument={vi.fn()}
            onDownloadVersion={vi.fn()}
            onRenameVersion={vi.fn()}
            onDeleteVersion={vi.fn()}
            onUploadNewVersion={vi.fn()}
            onReplaceVersion={vi.fn()}
            onDelete={vi.fn()}
        />,
    );
}

beforeEach(() => section.mockReset());

it("shows the signatures of the version on view, between the document data and the versions", () => {
    renderPanel(signedPdf);

    const headings = ["Document Data", "Signature Data", "Versions"].map((text) =>
        screen.getByText(text),
    );
    expect(
        headings[0].compareDocumentPosition(headings[1]) &
            Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
        headings[1].compareDocumentPosition(headings[2]) &
            Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The current version of a file known to be signed: the section may
    // hold its place while the check runs.
    expect(section).toHaveBeenLastCalledWith({
        documentId: "doc-1",
        versionId: "v2",
        expectSignatures: true,
    });
});

it("does not presume signatures on an older version, or on a file with none noted", () => {
    renderPanel(signedPdf, { versionId: "v1" });
    expect(section).toHaveBeenLastCalledWith({
        documentId: "doc-1",
        versionId: "v1",
        expectSignatures: false,
    });

    renderPanel({ ...signedPdf, signature_count: 0 });
    expect(section).toHaveBeenLastCalledWith({
        documentId: "doc-1",
        versionId: "v2",
        expectSignatures: false,
    });
});

it("leaves the section out for a file that is not a PDF", () => {
    renderPanel(
        { ...signedPdf, filename: "Smlouva.docx", file_type: "docx" },
        {
            versions: [
                { ...version(2), filename: "Smlouva.docx", file_type: "docx" },
            ],
        },
    );
    expect(screen.queryByText("Signature Data")).not.toBeInTheDocument();
    expect(section).not.toHaveBeenCalled();
});
