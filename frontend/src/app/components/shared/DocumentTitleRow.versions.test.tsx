import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

it.each([
    [true, "offers"],
    [false, "does not offer"],
])(
    "when the viewer may delete versions is %s, the version menu %s deleting",
    async (canDeleteVersions) => {
        vi.mocked(listDocumentVersions).mockResolvedValue({
            current_version_id: "v2",
            versions: [1, 2].map((n) => ({
                id: `v${n}`,
                version_number: n,
                filename: "Agreement.docx",
                source: "upload",
                created_at: "2026-11-26",
            })),
        });
        const user = userEvent.setup();
        render(
            <DocumentTitleRow
                document={document}
                isReloading={false}
                onVersionChange={vi.fn()}
                canDeleteVersions={canDeleteVersions}
            />,
        );
        await user.click(
            await screen.findByRole("button", {
                name: "Choose document version, currently V2",
            }),
        );
        expect(await screen.findByRole("menuitemradio", { name: /V1/ })).toBeTruthy();
        expect(screen.queryAllByRole("menuitem", { name: "Delete V2" })).toHaveLength(
            canDeleteVersions ? 1 : 0,
        );
    },
);
