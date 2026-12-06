import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Document } from "@/app/components/shared/types";
import { DocTable, type DocTableFolder } from "./DocTable";

vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ user: { id: "user-1" } }),
}));

const DATE = "2026-01-01T00:00:00.000Z";

function document(
    id: string,
    filename: string,
    status: Document["status"] = "ready",
): Document {
    return {
        id,
        user_id: "user-1",
        project_id: "project-1",
        folder_id: null,
        filename,
        file_type: "pdf",
        storage_path: `${id}.pdf`,
        pdf_storage_path: null,
        size_bytes: 10,
        page_count: 1,
        structure_tree: null,
        status,
        created_at: DATE,
        updated_at: DATE,
    };
}

function Harness({
    initialDocuments,
    onAddToAgent,
    onAddToReview,
}: {
    initialDocuments: Document[];
    onAddToAgent?: (ids: string[]) => void;
    onAddToReview?: (ids: string[]) => void;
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
            canDo={() => true}
            onAddToAgent={onAddToAgent}
            onAddToReview={onAddToReview}
        />
    );
}

describe("DocTable agent actions", () => {
    it("opens the agent from a row's Agent button", async () => {
        const user = userEvent.setup();
        const onAddToAgent = vi.fn();
        render(
            <Harness
                initialDocuments={[document("doc-1", "Lease.pdf")]}
                onAddToAgent={onAddToAgent}
            />,
        );

        await user.click(
            screen.getByRole("button", {
                name: "Ask the agent about Lease.pdf",
            }),
        );

        expect(onAddToAgent).toHaveBeenCalledWith(["doc-1"]);
    });

    it("offers Add to Agent and Add to Tabular Review first in the row menu", async () => {
        const user = userEvent.setup();
        const onAddToAgent = vi.fn();
        const onAddToReview = vi.fn();
        render(
            <Harness
                initialDocuments={[document("doc-1", "Lease.pdf")]}
                onAddToAgent={onAddToAgent}
                onAddToReview={onAddToReview}
            />,
        );

        await user.click(
            screen.getByRole("button", { name: "Open row actions" }),
        );
        const items = screen.getAllByRole("menuitem");
        expect(items[0]).toHaveTextContent("Add to Agent");
        expect(items[1]).toHaveTextContent("Add to Tabular Review");

        await user.click(items[1]);
        expect(onAddToReview).toHaveBeenCalledWith(["doc-1"]);
    });

    it("offers neither for a document that is still processing", () => {
        render(
            <Harness
                initialDocuments={[
                    document("doc-1", "Lease.pdf", "processing"),
                ]}
                onAddToAgent={vi.fn()}
                onAddToReview={vi.fn()}
            />,
        );

        expect(
            screen.queryByRole("button", {
                name: "Ask the agent about Lease.pdf",
            }),
        ).not.toBeInTheDocument();
    });

    it("has no Agent button where no agent is offered", () => {
        render(<Harness initialDocuments={[document("doc-1", "Lease.pdf")]} />);

        expect(
            screen.queryByRole("button", {
                name: "Ask the agent about Lease.pdf",
            }),
        ).not.toBeInTheDocument();
    });
});
