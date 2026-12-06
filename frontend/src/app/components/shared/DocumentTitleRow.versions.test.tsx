import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { listDocumentVersions } from "@/app/lib/mikeApi";
import { DocumentTitleRow } from "./DocumentTitleRow";
import type { PanelDocument } from "./types";

vi.mock("@/app/lib/mikeApi", () => ({
    listDocumentVersions: vi.fn(),
    deleteDocumentVersion: vi.fn(),
}));

const document = {
    document_id: "doc-1",
    version_id: "v2",
    version_number: 2,
    title: "Agreement.docx",
    type: "docx",
    metadata: [],
    quotes: [],
} as unknown as PanelDocument;

// Versions are kept as backups but no longer shown or switched from the
// title row, whatever the caller passes.
it.each([true, false])(
    "shows neither a version number nor a version picker (may delete versions: %s)",
    (canDeleteVersions) => {
        render(
            <DocumentTitleRow
                document={document}
                isReloading={false}
                onVersionChange={vi.fn()}
                canDeleteVersions={canDeleteVersions}
            />,
        );
        expect(
            screen.getByRole("heading", { name: "Agreement" }),
        ).toHaveAttribute("title", "Agreement.docx");
        expect(screen.queryByText("V2")).toBeNull();
        expect(
            screen.queryByRole("button", { name: /Choose document version/ }),
        ).toBeNull();
        expect(screen.queryByRole("menuitem", { name: /Delete V/ })).toBeNull();
        expect(listDocumentVersions).not.toHaveBeenCalled();
    },
);
