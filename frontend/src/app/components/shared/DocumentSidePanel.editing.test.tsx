import { useEffect } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Document } from "@/app/components/shared/types";
import type { DocumentVersion } from "@/app/lib/mikeApi";
import { DocumentSidePanel } from "./DocumentSidePanel";

interface ViewerProps {
    toolbarVisible?: boolean;
    autosave?: boolean;
    onExportReady?: (read: (() => Promise<ArrayBuffer>) | null) => void;
    onSaveStateChange?: (
        documentId: string,
        state: { ready: boolean; dirty: boolean; status: string; error: null } | null,
    ) => void;
}

const viewer = vi.hoisted(() => ({ props: null as ViewerProps | null }));

// Stand in for the Word editor: it reports its toolbar and hands the panel
// the edited file the way the real view does.
vi.mock("@/app/components/shared/views/DocxView", () => ({
    DocxView: (props: ViewerProps) => {
        viewer.props = props;
        const { onExportReady } = props;
        useEffect(() => {
            onExportReady?.(async () => new TextEncoder().encode("edited").buffer);
            return () => onExportReady?.(null);
        }, [onExportReady]);
        return (
            <div
                data-testid="docx-view"
                data-toolbar={String(props.toolbarVisible)}
                data-autosave={String(props.autosave)}
            />
        );
    },
}));

vi.mock("@/app/components/shared/views/PdfView", () => ({
    PdfView: () => <div data-testid="pdf-view" />,
}));

vi.mock("@/app/hooks/useFetchDocxBytes", () => ({
    invalidateDocxBytes: vi.fn(),
}));

const doc: Document = {
    id: "doc-1",
    project_id: "project-1",
    filename: "agreement.docx",
    file_type: "docx",
    storage_path: "documents/agreement.docx",
    pdf_storage_path: null,
    size_bytes: 1024,
    page_count: 3,
    structure_tree: null,
    status: "ready",
    created_at: "2026-09-27T00:00:00Z",
};

const version: DocumentVersion = {
    id: "v1",
    version_number: 1,
    source: "upload",
    created_at: "2026-09-01T00:00:00Z",
    filename: "agreement.docx",
};

type PanelProps = Parameters<typeof DocumentSidePanel>[0];

function renderPanel(overrides: Partial<PanelProps> = {}) {
    const props: PanelProps = {
        doc,
        versionId: "v1",
        currentVersionId: "v1",
        versions: [version],
        versionsLoading: false,
        onClose: vi.fn(),
        onLoadVersions: vi.fn(),
        onSelectVersion: vi.fn(),
        onDownloadDocument: vi.fn(),
        onDownloadVersion: vi.fn(),
        onRenameVersion: vi.fn(),
        onDeleteVersion: vi.fn(),
        onUploadNewVersion: vi.fn().mockResolvedValue(true),
        onReplaceVersion: vi.fn().mockResolvedValue(undefined),
        onDelete: vi.fn(),
        ...overrides,
    };
    render(<DocumentSidePanel {...props} />);
    return props;
}

/** What the editor reports once something was typed. */
function typeSomething() {
    act(() =>
        viewer.props?.onSaveStateChange?.("doc-1", {
            ready: true,
            dirty: true,
            status: "idle",
            error: null,
        }),
    );
}

const toolbar = () => screen.getByTestId("docx-view").dataset.toolbar;

beforeEach(() => {
    viewer.props = null;
});

it("shows a Word file as a preview until Edit is chosen, and never autosaves", () => {
    renderPanel();

    expect(toolbar()).toBe("false");
    expect(screen.getByTestId("docx-view").dataset.autosave).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect(toolbar()).toBe("true");
    // Nothing to save yet.
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(
        screen.getByRole("button", { name: "Save as new version" }),
    ).toBeDisabled();
});

it("saves the edited file as a new version and returns to the preview", async () => {
    const props = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    typeSomething();

    fireEvent.click(screen.getByRole("button", { name: "Save as new version" }));

    await waitFor(() => expect(props.onUploadNewVersion).toHaveBeenCalledOnce());
    const [savedDoc, file, filename] = vi.mocked(props.onUploadNewVersion).mock
        .calls[0];
    expect(savedDoc).toBe(doc);
    expect(file.name).toBe("agreement.docx");
    expect(await file.text()).toBe("edited");
    expect(filename).toBe("agreement.docx");
    expect(props.onReplaceVersion).not.toHaveBeenCalled();
    expect(await screen.findByRole("button", { name: "Edit" })).toBeEnabled();
    expect(toolbar()).toBe("false");
});

it("saves into the version on screen with Save", async () => {
    const props = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    typeSomething();

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(props.onReplaceVersion).toHaveBeenCalledOnce());
    const [docId, versionId, file] = vi.mocked(props.onReplaceVersion).mock
        .calls[0];
    expect([docId, versionId, file.name]).toEqual([
        "doc-1",
        "v1",
        "agreement.docx",
    ]);
    expect(props.onUploadNewVersion).not.toHaveBeenCalled();
});

it("keeps the edits open when the host refuses the save", async () => {
    const props = renderPanel({
        onUploadNewVersion: vi.fn().mockResolvedValue(false),
    });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    typeSomething();

    fireEvent.click(screen.getByRole("button", { name: "Save as new version" }));

    await waitFor(() => expect(props.onUploadNewVersion).toHaveBeenCalledOnce());
    await waitFor(() =>
        expect(
            screen.getByRole("button", { name: "Save as new version" }),
        ).toBeEnabled(),
    );
    expect(toolbar()).toBe("true");
});

it("says so when a save fails and keeps the edits open", async () => {
    renderPanel({
        onUploadNewVersion: vi.fn().mockRejectedValue(new Error("boom")),
    });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    typeSomething();

    fireEvent.click(screen.getByRole("button", { name: "Save as new version" }));

    expect(
        await screen.findByText(
            "Your changes could not be saved. They are still open; try again.",
        ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
    expect(toolbar()).toBe("true");
});

it("asks before closing over unsaved edits", () => {
    const props = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    typeSomething();

    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    expect(screen.getByText("Discard changes?")).toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByText("Discard changes?")).not.toBeInTheDocument();
    expect(toolbar()).toBe("true");

    // A press on the dimmed page asks the same question.
    fireEvent.pointerDown(document.body);
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(props.onClose).toHaveBeenCalledOnce();
});

it("closes straight away when nothing was changed", () => {
    const props = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));

    expect(props.onClose).toHaveBeenCalledOnce();
});

it("cancels editing without a question when nothing was changed", () => {
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(toolbar()).toBe("false");
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
});

it("opens with editing on when the row's Edit asked for it", () => {
    renderPanel({ startEditing: "same_version" });

    expect(toolbar()).toBe("true");
    expect(
        screen.getByRole("button", { name: "Save as new version" }),
    ).toBeInTheDocument();
});

it("offers only a new version when that is what the row asked for", () => {
    renderPanel({ startEditing: "new_version" });

    expect(
        screen.getByRole("button", { name: "Save as new version" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});

it("hands Edit to the host when the file is edited somewhere else", () => {
    const onEdit = vi.fn();
    renderPanel({ onEdit });

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect(onEdit).toHaveBeenCalledExactlyOnceWith(doc);
    expect(toolbar()).toBe("false");
    expect(
        screen.queryByRole("button", { name: "Save as new version" }),
    ).toBeNull();
});

it("offers Edit only for a .docx that can be changed", () => {
    renderPanel({ readOnly: true });
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
});

it("does not offer Edit for a PDF", () => {
    renderPanel({
        doc: { ...doc, filename: "agreement.pdf", file_type: "pdf" },
        versions: [{ ...version, filename: "agreement.pdf" }],
    });
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
});

it("lists no page count among the document data", () => {
    renderPanel();

    expect(screen.getByText("Size")).toBeInTheDocument();
    expect(screen.queryByText("Pages")).not.toBeInTheDocument();
});
