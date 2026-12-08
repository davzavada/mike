import { createRef } from "react";
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastViewportUI, clearToasts } from "@mike/ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
    Document,
    Folder as ProjectFolder,
} from "@/app/components/shared/types";
import { ProjectExplorer, type ProjectExplorerHandle } from "./ProjectExplorer";

afterEach(() => {
    if (vi.isFakeTimers()) vi.runOnlyPendingTimers();
    vi.useRealTimers();
});

describe("ProjectExplorer while the project loads", () => {
    it("does not call a project empty before its files arrive", () => {
        const { rerender } = render(
            <ProjectExplorer documents={[]} onDocClick={vi.fn()} loading />,
        );
        expect(screen.queryByText("No documents in this project.")).toBeNull();
        rerender(<ProjectExplorer documents={[]} onDocClick={vi.fn()} />);
        expect(screen.getByText("No documents in this project.")).toBeVisible();
    });
});

describe("ProjectExplorer uploads", () => {
    it("shows pending uploads as rows inside the rounded explorer outline", () => {
        render(
            <ProjectExplorer
                projectName="Matter files"
                documents={[]}
                onDocClick={vi.fn()}
                uploadingDocuments={[
                    { clientId: "upload-1", filename: "evidence.pdf" },
                ]}
            />,
        );

        const uploadRow = screen.getByRole("status", {
            name: "Uploading evidence.pdf",
        });
        expect(uploadRow).toBeVisible();
        expect(uploadRow.lastElementChild).toHaveClass("animate-spin");
        expect(uploadRow.querySelector("img")).toHaveClass("grayscale", "opacity-35");
        expect(uploadRow).not.toHaveTextContent("Uploading…");
        expect(uploadRow).toHaveStyle({ paddingLeft: "8px" });
        expect(screen.getByText("Matter files")).toHaveClass("font-semibold");
        expect(screen.queryByText("No documents in this project.")).toBeNull();
        expect(screen.getByRole("list")).toHaveClass(
            "rounded-bl-2xl",
            "rounded-br-lg",
        );
    });
});

describe("ProjectExplorer actions", () => {
    it("lists a document by its name without extension and without a version chip", () => {
        render(<ProjectExplorer documents={[{ id: "doc-1", filename: "Draft.docx", file_type: "docx", folder_id: null, active_version_number: 3, latest_version_number: 3 } as Document]} onDocClick={vi.fn()} />);
        expect(screen.getByText("Draft")).toBeVisible();
        expect(screen.queryByText("Draft.docx")).not.toBeInTheDocument();
        expect(screen.queryByText("V3")).not.toBeInTheDocument();
    });

    it("downloads a document from its context menu without opening it", () => {
        const document = { id: "doc-1", filename: "Draft.docx", file_type: "docx", folder_id: null } as Document;
        const onDownloadDoc = vi.fn().mockResolvedValue(undefined);
        const onDocClick = vi.fn();
        render(<ProjectExplorer documents={[document]} onDocClick={onDocClick} onDownloadDoc={onDownloadDoc} />);
        fireEvent.contextMenu(screen.getByText("Draft"));
        fireEvent.click(screen.getByRole("menuitem", { name: "Download" }));
        expect(onDownloadDoc).toHaveBeenCalledWith(document);
        expect(onDocClick).not.toHaveBeenCalled();
        expect(screen.queryByRole("menuitem", { name: "Download" })).toBeNull();
    });

    it("offers a folder download and disables it while another download starts", () => {
        const folder = { id: "folder-1", name: "Drafts", parent_folder_id: null } as ProjectFolder;
        const onDownloadFolder = vi.fn().mockResolvedValue(undefined);
        const { rerender } = render(<ProjectExplorer documents={[]} folders={[folder]} onDocClick={vi.fn()} onDownloadFolder={onDownloadFolder} downloading />);
        fireEvent.contextMenu(screen.getByText("Drafts"));
        expect(screen.getByRole("menuitem", { name: "Download" })).toHaveAttribute("aria-disabled", "true");
        rerender(<ProjectExplorer documents={[]} folders={[folder]} onDocClick={vi.fn()} onDownloadFolder={onDownloadFolder} />);
        fireEvent.click(screen.getByRole("menuitem", { name: "Download" }));
        expect(onDownloadFolder).toHaveBeenCalledWith(folder);
    });

    it("allows documents to be copied to chat or moved within the explorer", () => {
        vi.useFakeTimers();
        render(
            <ProjectExplorer
                documents={[
                    {
                        id: "doc-1",
                        filename: "Draft.docx",
                        file_type: "docx",
                        folder_id: null,
                    } as Document,
                ]}
                onDocClick={vi.fn()}
            />,
        );

        const dataTransfer = {
            effectAllowed: "none",
            setData: vi.fn(),
            setDragImage: vi.fn(),
        };
        fireEvent.dragStart(screen.getByText("Draft").closest("li")!, {
            dataTransfer,
        });

        expect(dataTransfer.setData).toHaveBeenCalledWith(
            "application/mike-doc",
            "doc-1",
        );
        expect(dataTransfer.effectAllowed).toBe("copyMove");
        expect(dataTransfer.setDragImage).toHaveBeenCalledOnce();
        const [preview] = dataTransfer.setDragImage.mock.calls[0] as [HTMLElement];
        expect(preview).toHaveClass("liquid-glass-float");
        expect(preview.style.clipPath).toBe("inset(0 round var(--radius))");
        expect((preview.firstElementChild as HTMLElement).style.backgroundColor).toBe("transparent");
        expect(preview).toHaveTextContent("Draft");
    });

    it("uses a rounded folder drag preview without including expanded children", () => {
        vi.useFakeTimers();
        render(<ProjectExplorer documents={[{ id: "doc", filename: "Child.pdf", folder_id: "folder" } as Document]}
            folders={[{ id: "folder", name: "Drafts", parent_folder_id: null } as ProjectFolder]} onDocClick={vi.fn()} />);
        fireEvent.click(screen.getByText("Drafts"));
        const dataTransfer = { effectAllowed: "none", setData: vi.fn(), setDragImage: vi.fn() };
        fireEvent.dragStart(screen.getByText("Drafts").closest("div[draggable]")!, { dataTransfer });
        const [preview] = dataTransfer.setDragImage.mock.calls[0] as [HTMLElement];
        expect(preview).toHaveClass("liquid-glass-float");
        expect(preview.style.borderRadius).toBe("var(--radius)");
        expect(preview).toHaveTextContent("Drafts");
        expect(preview).not.toHaveTextContent("Child");
        expect(dataTransfer.effectAllowed).toBe("move");
    });

    it("starts a root subfolder from the explorer header action", () => {
        const ref = createRef<ProjectExplorerHandle>();
        render(
            <ProjectExplorer
                ref={ref}
                documents={[]}
                onDocClick={vi.fn()}
                onCreateFolder={vi.fn()}
            />,
        );

        act(() => ref.current?.createRootFolder());

        expect(screen.getByPlaceholderText("Folder name")).toBeVisible();
    });

    it("shows rename and creates a subfolder inside the selected folder", async () => {
        const onCreateFolder = vi.fn().mockResolvedValue(undefined);
        render(
            <ProjectExplorer
                documents={[]}
                folders={[
                    {
                        id: "folder-1",
                        name: "Drafts",
                        parent_folder_id: null,
                    } as ProjectFolder,
                ]}
                onDocClick={vi.fn()}
                onCreateFolder={onCreateFolder}
                onRenameFolder={vi.fn()}
            />,
        );

        fireEvent.contextMenu(screen.getByText("Drafts"));

        expect(screen.getByRole("menuitem", { name: "Rename" })).toBeVisible();
        fireEvent.click(screen.getByRole("menuitem", { name: "New subfolder" }));
        const input = screen.getByPlaceholderText("Folder name");
        fireEvent.change(input, { target: { value: "Revisions" } });
        fireEvent.keyDown(input, { key: "Enter" });
        await waitFor(() =>
            expect(onCreateFolder).toHaveBeenCalledWith(
                "folder-1",
                "Revisions",
            ),
        );
    });

    it("opens a file in the document view or adds it to chat from its context menu", () => {
        const document = {
            id: "doc-1",
            filename: "Draft.docx",
            file_type: "docx",
            folder_id: null,
        } as Document;
        const onDocClick = vi.fn();
        const onAddToChat = vi.fn();
        render(
            <ProjectExplorer
                documents={[document]}
                onDocClick={onDocClick}
                onAddToChat={onAddToChat}
            />,
        );

        fireEvent.contextMenu(screen.getByText("Draft"));
        fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));
        expect(onDocClick).toHaveBeenCalledWith(document);
        expect(screen.queryByRole("menuitem", { name: "Open" })).toBeNull();

        fireEvent.contextMenu(screen.getByText("Draft"));
        fireEvent.click(screen.getByRole("menuitem", { name: "Add to Agent" }));
        expect(onAddToChat).toHaveBeenCalledWith(document);
    });

    it("starts a tabular review and moves a file from its context menu", async () => {
        const document = {
            id: "doc-1",
            filename: "Draft.docx",
            file_type: "docx",
            folder_id: null,
        } as Document;
        const folders = [
            { id: "f-1", name: "Smlouvy", parent_folder_id: null },
            { id: "f-2", name: "2026", parent_folder_id: "f-1" },
        ] as ProjectFolder[];
        const onAddToReview = vi.fn();
        const onMoveDoc = vi.fn().mockResolvedValue(undefined);
        render(
            <ProjectExplorer
                projectName="Prezident"
                documents={[document]}
                folders={folders}
                onDocClick={vi.fn()}
                onAddToReview={onAddToReview}
                onMoveDoc={onMoveDoc}
            />,
        );

        fireEvent.contextMenu(screen.getByText("Draft"));
        fireEvent.click(
            screen.getByRole("menuitem", { name: "Add to Tabular Review" }),
        );
        expect(onAddToReview).toHaveBeenCalledWith(document);

        fireEvent.contextMenu(screen.getByText("Draft"));
        const user = userEvent.setup();
        await user.click(screen.getByRole("menuitem", { name: "Move to" }));
        // Already at the root: the project itself is not a destination.
        expect(
            await screen.findByRole("menuitem", { name: "Prezident" }),
        ).toHaveAttribute("aria-disabled", "true");
        fireEvent.click(
            screen.getByRole("menuitem", { name: "Smlouvy / 2026" }),
        );
        await waitFor(() =>
            expect(onMoveDoc).toHaveBeenCalledWith("doc-1", "f-2"),
        );
    });

    it("disables add to chat for a read-only composer", () => {
        render(
            <ProjectExplorer
                documents={[
                    {
                        id: "doc-1",
                        filename: "Draft.docx",
                        file_type: "docx",
                        folder_id: null,
                    } as Document,
                ]}
                onDocClick={vi.fn()}
                onAddToChat={vi.fn()}
                addToChatDisabled
            />,
        );
        fireEvent.contextMenu(screen.getByText("Draft"));
        expect(
            screen.getByRole("menuitem", { name: "Add to Agent" }),
        ).toHaveAttribute("aria-disabled", "true");
    });

    it("renames a file and offers a new subfolder beside it", async () => {
        const onRenameDoc = vi.fn().mockResolvedValue(undefined);
        render(
            <ProjectExplorer
                documents={[
                    {
                        id: "doc-1",
                        filename: "Draft.docx",
                        file_type: "docx",
                        folder_id: null,
                    } as Document,
                ]}
                onDocClick={vi.fn()}
                onCreateFolder={vi.fn()}
                onRenameDoc={onRenameDoc}
            />,
        );

        fireEvent.contextMenu(screen.getByText("Draft"));
        expect(
            screen.getByRole("menuitem", { name: "New subfolder" }),
        ).toBeInTheDocument();
        fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));

        const input = screen.getByDisplayValue("Draft.docx");
        fireEvent.change(input, { target: { value: "Final.docx" } });
        fireEvent.keyDown(input, { key: "Enter" });

        await waitFor(() =>
            expect(onRenameDoc).toHaveBeenCalledWith("doc-1", "Final.docx"),
        );
    });
});

describe("ProjectExplorer moves", () => {
    afterEach(() => {
        clearToasts();
    });

    it("says a dropped document did not move and offers a Retry", async () => {
        // The drop is fired as `void handleDropOnTarget(...)`: an unhandled
        // rejection used to be the only trace of a move that never happened.
        const onMoveDoc = vi.fn().mockRejectedValue(new Error("boom"));
        render(
            <>
                <ProjectExplorer
                    documents={[
                        {
                            id: "doc-1",
                            filename: "Draft.docx",
                            folder_id: null,
                        } as Document,
                    ]}
                    folders={[
                        {
                            id: "folder-1",
                            name: "Drafts",
                            parent_folder_id: null,
                        } as ProjectFolder,
                    ]}
                    onDocClick={vi.fn()}
                    onMoveDoc={onMoveDoc}
                />
                <ToastViewportUI />
            </>,
        );

        const dataTransfer = {
            types: ["application/mike-doc"],
            getData: (type: string) =>
                type === "application/mike-doc" ? "doc-1" : "",
        };
        fireEvent.drop(screen.getByText("Drafts").closest("div[draggable]")!, {
            dataTransfer,
        });

        const alert = await screen.findByRole("alert");
        expect(alert).toHaveTextContent("Couldn't move this document");
        expect(onMoveDoc).toHaveBeenCalledWith("doc-1", "folder-1");

        onMoveDoc.mockClear();
        onMoveDoc.mockResolvedValue(undefined);
        fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
        await waitFor(() =>
            expect(onMoveDoc).toHaveBeenCalledWith("doc-1", "folder-1"),
        );
    });
});

describe("ProjectExplorer search", () => {
    const folders = [
        { id: "f-1", name: "Korespondence", parent_folder_id: null },
        { id: "f-2", name: "Přílohy", parent_folder_id: null },
    ] as ProjectFolder[];
    const documents = [
        { id: "d-1", filename: "Výzva.pdf", file_type: "pdf", folder_id: "f-1" },
        { id: "d-2", filename: "Smlouva.docx", file_type: "docx", folder_id: "f-2" },
        { id: "d-3", filename: "Plná moc.pdf", file_type: "pdf", folder_id: null },
    ] as Document[];

    it("counts each folder's files beside its name", () => {
        render(
            <ProjectExplorer
                documents={documents}
                folders={folders}
                onDocClick={vi.fn()}
            />,
        );
        expect(screen.getAllByText("1 file")).toHaveLength(2);
    });

    it("keeps matching files, opening the folders that lead to them", () => {
        render(
            <ProjectExplorer
                documents={documents}
                folders={folders}
                filter="výz"
                onDocClick={vi.fn()}
            />,
        );
        expect(screen.getByText("Korespondence")).toBeVisible();
        expect(screen.getByText("Výzva")).toBeVisible();
        expect(screen.queryByText("Přílohy")).toBeNull();
        expect(screen.queryByText("Plná moc")).toBeNull();
    });

    it("says when nothing matches", () => {
        render(
            <ProjectExplorer
                documents={documents}
                folders={folders}
                filter="nic"
                onDocClick={vi.fn()}
            />,
        );
        expect(screen.getByText("No matching files.")).toBeVisible();
        expect(screen.queryByText("No documents in this project.")).toBeNull();
    });
});
