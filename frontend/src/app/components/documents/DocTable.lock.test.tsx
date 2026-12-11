import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Document } from "@/app/components/shared/types";
import { setDocumentLock } from "@/app/lib/mikeApi";
import { DocTable, type DocTableFolder } from "./DocTable";

vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ user: { id: "user-1" } }),
}));

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    setDocumentLock: vi.fn(),
}));

const DATE = "2026-01-01T00:00:00.000Z";
const LOCKED_AT = "2026-12-10T10:00:00.000Z";

function document(overrides: Partial<Document> = {}): Document {
    return {
        id: "doc-1",
        user_id: "user-1",
        project_id: "project-1",
        folder_id: null,
        filename: "Smlouva od klienta.docx",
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

describe("DocTable document lock", () => {
    beforeEach(() => {
        vi.mocked(setDocumentLock).mockReset();
    });

    it("locks a document from its row menu and marks the row", async () => {
        vi.mocked(setDocumentLock).mockResolvedValue({
            id: "doc-1",
            locked_at: LOCKED_AT,
            locked_by: "user-1",
        });
        render(<Harness initialDocuments={[document()]} />);
        expect(screen.queryByRole("img", { name: "Locked" })).toBeNull();

        const user = await openRowMenu();
        await user.click(screen.getByRole("menuitem", { name: "Lock" }));

        expect(setDocumentLock).toHaveBeenCalledExactlyOnceWith("doc-1", true);
        expect(await screen.findByRole("img", { name: "Locked" })).toBeTruthy();
    });

    it("holds back editing, a new version, renaming and deleting while locked", async () => {
        render(
            <Harness initialDocuments={[document({ locked_at: LOCKED_AT })]} />,
        );
        await openRowMenu();
        for (const name of [
            "Edit",
            "Upload new version",
            "Rename document",
            "Delete",
        ]) {
            expect(
                screen
                    .getByRole("menuitem", { name })
                    .hasAttribute("data-disabled"),
            ).toBe(true);
        }
        // Reading and copying stay open.
        for (const name of ["View", "Download", "Unlock"]) {
            expect(
                screen
                    .getByRole("menuitem", { name })
                    .hasAttribute("data-disabled"),
            ).toBe(false);
        }
    });

    it("unlocks a locked document and removes the mark", async () => {
        vi.mocked(setDocumentLock).mockResolvedValue({
            id: "doc-1",
            locked_at: null,
            locked_by: null,
        });
        render(
            <Harness initialDocuments={[document({ locked_at: LOCKED_AT })]} />,
        );
        const user = await openRowMenu();
        await user.click(screen.getByRole("menuitem", { name: "Unlock" }));

        expect(setDocumentLock).toHaveBeenCalledExactlyOnceWith("doc-1", false);
        await waitFor(() =>
            expect(screen.queryByRole("img", { name: "Locked" })).toBeNull(),
        );
    });

    it("does not lock for someone who cannot edit content", async () => {
        render(
            <Harness
                initialDocuments={[document()]}
                canDo={(capability) => capability !== "content.edit"}
            />,
        );
        const user = await openRowMenu();
        await user.click(screen.getByRole("menuitem", { name: "Lock" }));
        expect(setDocumentLock).not.toHaveBeenCalled();
    });
});
