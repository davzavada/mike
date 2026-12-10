import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Document } from "@/app/components/shared/types";
import { listDocumentVersions, uploadDocumentVersion } from "@/app/lib/mikeApi";
import { DocTable, type DocTableFolder } from "./DocTable";

vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ user: { id: "user-1" } }),
}));

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    listDocumentVersions: vi.fn(),
    uploadDocumentVersion: vi.fn(),
}));

const DATE = "2026-01-01T00:00:00.000Z";

function document(overrides: Partial<Document> = {}): Document {
    return {
        id: "doc-1",
        user_id: "user-1",
        project_id: "project-1",
        folder_id: null,
        filename: "Smlouva.docx",
        file_type: "docx",
        storage_path: "doc-1.docx",
        pdf_storage_path: null,
        size_bytes: 10,
        page_count: 1,
        structure_tree: null,
        status: "ready",
        created_at: DATE,
        updated_at: DATE,
        ...overrides,
    };
}

function Harness({
    initialDocuments,
    canDo = () => true,
}: {
    initialDocuments: Document[];
    canDo?: (capability: string) => boolean;
}) {
    const [documents, setDocuments] = useState(initialDocuments);
    const [folders, setFolders] = useState<DocTableFolder[]>([]);
    return (
        <DocTable
            scopeKey="project-1"
            documents={documents}
            setDocuments={setDocuments}
            folders={folders}
            setFolders={setFolders}
            loading={false}
            search=""
            operations={{
                uploadDocument: vi.fn(),
                refreshCollection: vi.fn().mockResolvedValue(undefined),
                createFolder: vi.fn(),
                resolveFolderPath: vi.fn(),
                renameFolder: vi.fn(),
                deleteFolder: vi.fn(),
                moveFolder: vi.fn(),
                moveDocument: vi.fn(),
                renameDocument: vi.fn(),
            }}
            emptyStateTitle="Documents"
            canDo={canDo as never}
        />
    );
}

async function openRowMenu() {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open row actions" }));
    return user;
}

function fileInput() {
    return Array.from(
        window.document.querySelectorAll<HTMLInputElement>("input[type=file]"),
    ).find((input) => !input.multiple && input.accept.includes(".docx"))!;
}

describe("DocTable upload new version", () => {
    beforeEach(() => {
        vi.mocked(listDocumentVersions).mockReset().mockResolvedValue({
            current_version_id: "v2",
            versions: [],
        });
        vi.mocked(uploadDocumentVersion).mockReset().mockResolvedValue({
            id: "v2",
            version_number: 2,
            source: "user_upload",
            created_at: DATE,
            filename: "Smlouva v2.docx",
        });
    });

    it("picks a file from the row menu and adds it as the document's new version", async () => {
        render(<Harness initialDocuments={[document()]} />);
        const input = fileInput();
        const click = vi.spyOn(input, "click").mockImplementation(() => {});

        const user = await openRowMenu();
        await user.click(
            screen.getByRole("menuitem", { name: "Upload new version" }),
        );
        expect(click).toHaveBeenCalledOnce();

        const file = new File(["new"], "Smlouva v2.docx", {
            type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        });
        fireEvent.change(input, { target: { files: [file] } });

        await waitFor(() =>
            expect(uploadDocumentVersion).toHaveBeenCalledExactlyOnceWith(
                "doc-1",
                file,
                "Smlouva v2.docx",
            ),
        );
        await waitFor(() =>
            expect(listDocumentVersions).toHaveBeenCalledWith("doc-1"),
        );
    });

    it("uploads nothing when the file picker is closed without a file", async () => {
        render(<Harness initialDocuments={[document()]} />);
        const input = fileInput();
        vi.spyOn(input, "click").mockImplementation(() => {});
        const user = await openRowMenu();
        await user.click(
            screen.getByRole("menuitem", { name: "Upload new version" }),
        );
        fireEvent.change(input, { target: { files: [] } });
        expect(uploadDocumentVersion).not.toHaveBeenCalled();
    });

    it("does not open the file picker for someone who cannot edit content", async () => {
        render(
            <Harness
                initialDocuments={[document()]}
                canDo={(capability) => capability !== "content.edit"}
            />,
        );
        const click = vi.spyOn(fileInput(), "click").mockImplementation(() => {});
        const user = await openRowMenu();
        await user.click(
            screen.getByRole("menuitem", { name: "Upload new version" }),
        );
        expect(click).not.toHaveBeenCalled();
        expect(uploadDocumentVersion).not.toHaveBeenCalled();
    });
});
