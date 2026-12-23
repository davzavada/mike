import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Document } from "@/app/components/shared/types";
import { DocTable, type DocTableFolder } from "./DocTable";

vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ user: { id: "user-1" } }),
}));

const WEEK = 7 * 24 * 60 * 60 * 1000;

function document(id: string, folder_id: string | null): Document {
    const created_at = new Date(Date.now() - 4 * WEEK - 1000).toISOString();
    return {
        id,
        user_id: "user-1",
        project_id: "project-1",
        folder_id,
        filename: `${id}.pdf`,
        file_type: "pdf",
        storage_path: `${id}.pdf`,
        pdf_storage_path: null,
        size_bytes: 10,
        page_count: 1,
        structure_tree: null,
        status: "ready",
        created_at,
        updated_at: created_at,
    };
}

function folder(id: string, parent_folder_id: string | null): DocTableFolder {
    const created_at = "2026-01-01T00:00:00.000Z";
    return {
        id,
        project_id: "project-1",
        user_id: "user-1",
        name: id,
        parent_folder_id,
        created_at,
        updated_at: created_at,
    };
}

function Harness({ compactColumns }: { compactColumns?: boolean }) {
    const [documents, setDocuments] = useState([
        document("Cover", null),
        document("Claim", "Court"),
        document("Reply", "Annexes"),
    ]);
    const [folders, setFolders] = useState<DocTableFolder[]>([
        folder("Court", null),
        folder("Annexes", "Court"),
        folder("Empty", null),
    ]);
    return (
        <DocTable
            compactColumns={compactColumns}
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
            canDo={() => true}
        />
    );
}

const rowOf = (name: string) =>
    screen.getByText(name).closest<HTMLElement>(".doc-row")!;

describe("DocTable with compact columns", () => {
    beforeEach(() => {
        vi.stubGlobal("matchMedia", (query: string) => ({
            matches: false,
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
        }));
    });
    afterEach(() => vi.unstubAllGlobals());

    it("says how many files a folder holds, those in its subfolders included", () => {
        render(<Harness compactColumns />);
        expect(within(rowOf("Court")).getByText("2 files")).toBeInTheDocument();
        expect(within(rowOf("Empty")).queryByText(/files?$/)).toBeNull();
    });

    it("dates a file by how long ago it came, with the date on hover", () => {
        render(<Harness compactColumns />);
        const [uploaded] = within(rowOf("Cover")).getAllByText("4 weeks ago");
        expect(uploaded.tagName).toBe("TIME");
        expect(uploaded).toHaveAttribute("title", expect.stringMatching(/\d{4}/));
    });

    it("leaves the full table as it was", () => {
        render(<Harness />);
        expect(screen.queryByText("2 files")).toBeNull();
        expect(screen.queryByText("4 weeks ago")).toBeNull();
    });
});
