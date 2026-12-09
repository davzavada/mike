import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Document } from "@/app/components/shared/types";
import { openSignDocument } from "@/app/components/signing/SignDocumentHost";
import { listDocumentVersions } from "@/app/lib/mikeApi";
import { DocTable, type DocTableFolder } from "./DocTable";

vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ user: { id: "user-1" } }),
}));

vi.mock("@/app/components/signing/SignDocumentHost", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/components/signing/SignDocumentHost")>()),
    openSignDocument: vi.fn(),
}));

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    listDocumentVersions: vi.fn(),
}));

const DATE = "2026-01-01T00:00:00.000Z";

function document(overrides: Partial<Document> = {}): Document {
    return {
        id: "doc-1",
        user_id: "user-1",
        project_id: "project-1",
        folder_id: null,
        filename: "Smlouva.pdf",
        file_type: "pdf",
        storage_path: "doc-1.pdf",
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

const refreshCollection = vi.fn();

function Harness({ initialDocuments }: { initialDocuments: Document[] }) {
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
                refreshCollection,
                createFolder: vi.fn(),
                resolveFolderPath: vi.fn(),
                renameFolder: vi.fn(),
                deleteFolder: vi.fn(),
                moveFolder: vi.fn(),
                moveDocument: vi.fn(),
                renameDocument: vi.fn(),
            }}
            emptyStateTitle="Documents"
            canDo={() => true}
        />
    );
}

async function openRowMenu() {
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Open row actions" }));
    return user;
}

describe("DocTable signing", () => {
    beforeEach(() => {
        vi.mocked(openSignDocument).mockReset();
        vi.mocked(listDocumentVersions).mockReset().mockResolvedValue({
            current_version_id: "v2",
            versions: [],
        });
        refreshCollection.mockReset().mockResolvedValue(undefined);
    });

    it("opens the Sign dialog from a PDF's row menu and re-reads the table once signed", async () => {
        render(<Harness initialDocuments={[document()]} />);

        const user = await openRowMenu();
        await user.click(screen.getByRole("menuitem", { name: "Sign" }));

        const request = vi.mocked(openSignDocument).mock.calls[0][0];
        expect(request).toMatchObject({ documentId: "doc-1", filename: "Smlouva.pdf" });

        // A signed version shows in the history, a signed copy as a new row.
        request.onSigned?.({
            output: "version",
            document_id: "doc-1",
            version: { id: "v2", version_number: 2, filename: "Smlouva.pdf" },
        });
        await waitFor(() => expect(refreshCollection).toHaveBeenCalledTimes(1));
        expect(listDocumentVersions).toHaveBeenCalledWith("doc-1");
    });

    it("marks a signed file beside its name and leaves an unsigned one bare", () => {
        render(
            <Harness
                initialDocuments={[
                    document({ signature_count: 2, timestamp_count: 1 }),
                    document({ id: "doc-2", filename: "Koncept.pdf", signature_count: 0 }),
                ]}
            />,
        );

        const marks = screen.getAllByRole("img", { name: /Validity is not checked here/ });
        expect(marks).toHaveLength(1);
        expect(marks[0]).toHaveAccessibleName(
            "Electronically signed 2 times and timestamped. Validity is not checked here.",
        );
        expect(marks[0].previousElementSibling).toHaveTextContent("Smlouva");
    });

    it("offers Sign for a Word file too", async () => {
        render(
            <Harness
                initialDocuments={[document({ filename: "Smlouva.docx", file_type: "docx" })]}
            />,
        );

        await openRowMenu();

        expect(screen.getByRole("menuitem", { name: "Sign" })).toBeInTheDocument();
    });

    it("does not offer Sign for a spreadsheet or a file still being processed", async () => {
        const { unmount } = render(
            <Harness
                initialDocuments={[document({ filename: "Tabulka.xlsx", file_type: "xlsx" })]}
            />,
        );
        await openRowMenu();
        expect(screen.queryByRole("menuitem", { name: "Sign" })).not.toBeInTheDocument();
        unmount();

        // A file still being processed has no row menu at all.
        render(<Harness initialDocuments={[document({ status: "processing" })]} />);
        expect(
            screen.queryByRole("button", { name: "Open row actions" }),
        ).not.toBeInTheDocument();
    });
});
