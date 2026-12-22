import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vitest";
import type { Document } from "@/app/components/shared/types";
import type { DocumentVersion } from "@/app/lib/mikeApi";
import { DocumentSidePanel } from "./DocumentSidePanel";

// Stand in for a viewer whose context menu portals to document.body.
vi.mock("@/app/components/shared/views/DocxView", () => ({
    DocxView: () =>
        createPortal(<button type="button">Viewer menu item</button>, document.body),
}));

const doc: Document = {
    id: "doc-1",
    project_id: "project-1",
    filename: "agreement.docx",
    file_type: "docx",
    storage_path: "documents/agreement.docx",
    pdf_storage_path: null,
    size_bytes: 1024,
    page_count: null,
    structure_tree: null,
    status: "ready",
    created_at: "2026-09-27T00:00:00Z",
};

function renderPanel(
    onClose = vi.fn(),
    options: {
        readOnly?: boolean;
        versions?: DocumentVersion[];
        onSign?: (doc: Document) => void;
        doc?: Document;
        onSelectVersion?: (versionId: string, label: string) => void;
        onDownloadVersion?: () => void;
        onToggleLock?: (doc: Document) => void;
        onOpenInWord?: (doc: Document) => void;
        onCancelReservation?: (doc: Document) => void;
    } = {},
) {
    render(
        <DocumentSidePanel
            doc={options.doc ?? doc}
            readOnly={options.readOnly ?? true}
            versions={options.versions ?? []}
            versionsLoading={false}
            onClose={onClose}
            onLoadVersions={vi.fn()}
            onSelectVersion={options.onSelectVersion ?? vi.fn()}
            onDownloadDocument={vi.fn()}
            onDownloadVersion={options.onDownloadVersion ?? vi.fn()}
            onRenameVersion={vi.fn()}
            onDeleteVersion={vi.fn()}
            onUploadNewVersion={vi.fn()}
            onReplaceVersion={vi.fn()}
            onDelete={vi.fn()}
            onSign={options.onSign}
            onToggleLock={options.onToggleLock}
            onOpenInWord={options.onOpenInWord}
            onCancelReservation={options.onCancelReservation}
        />,
    );
    return onClose;
}

it("stays open for portaled menus opened from the viewer, but closes on a real outside press", async () => {
    const onClose = renderPanel();
    fireEvent.pointerDown(await screen.findByRole("button", { name: "Viewer menu item" }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledOnce();
});

it("titles the document view and lists the latest version first", () => {
    const version = (n: number, createdAt: string): DocumentVersion => ({
        id: `v${n}`,
        version_number: n,
        source: "upload",
        created_at: createdAt,
        filename: `agreement-v${n}.docx`,
    });
    renderPanel(vi.fn(), {
        readOnly: false,
        // Out of order on purpose: the list must not rely on the API's order.
        versions: [
            version(1, "2026-09-01T00:00:00Z"),
            version(3, "2026-09-02T00:00:00Z"),
            version(2, "2026-09-03T00:00:00Z"),
        ],
    });

    // The title reads the latest version's name without its extension and
    // no longer carries a version chip.
    expect(
        screen.getByRole("heading", { name: "agreement-v3" }),
    ).toHaveAttribute("title", "agreement-v3.docx");
    expect(screen.queryByText("V3")).not.toBeInTheDocument();
    expect(
        screen
            .getAllByRole("button", { name: /^Actions for Version/ })
            .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
        "Actions for Version 3",
        "Actions for Version 2",
        "Actions for Version 1",
    ]);
});

it("offers Sign when the document can be signed", () => {
    const onSign = vi.fn();
    renderPanel(vi.fn(), { readOnly: false, onSign });

    fireEvent.click(screen.getByRole("button", { name: "Sign" }));

    expect(onSign).toHaveBeenCalledWith(doc);
});

it("does not offer Sign where nothing can be signed", () => {
    renderPanel(vi.fn(), { readOnly: false });
    expect(screen.queryByRole("button", { name: "Sign" })).not.toBeInTheDocument();
});

it("does not offer Sign in a read-only panel", () => {
    renderPanel(vi.fn(), { readOnly: true, onSign: vi.fn() });
    expect(screen.queryByRole("button", { name: "Sign" })).not.toBeInTheDocument();
});

const twoVersions: DocumentVersion[] = [2, 1].map((n) => ({
    id: `v${n}`,
    version_number: n,
    source: "upload",
    created_at: `2026-09-0${n}T00:00:00Z`,
    filename: n === 2 ? "agreement.docx" : "draft.docx",
}));

it("marks the version on view and the current one, and shows another when chosen", async () => {
    const user = userEvent.setup();
    const onSelectVersion = vi.fn();
    renderPanel(vi.fn(), {
        readOnly: false,
        versions: twoVersions,
        onSelectVersion,
    });

    const latest = screen.getByRole("button", { name: /^Version 2/ });
    expect(latest).toHaveAttribute("aria-current", "true");
    expect(latest).toHaveTextContent("Current");
    // Only a name that differs from the latest version's is repeated.
    expect(latest).not.toHaveTextContent("agreement.docx");
    const older = screen.getByRole("button", { name: /^Version 1/ });
    expect(older).toHaveTextContent("draft.docx");
    expect(older).not.toHaveAttribute("aria-current");

    await user.click(older);
    expect(onSelectVersion).toHaveBeenCalledExactlyOnceWith("v1", "draft.docx");
});

it("keeps the panel open and the version unchanged while its menu is used", async () => {
    const user = userEvent.setup();
    const onSelectVersion = vi.fn();
    const onDownloadVersion = vi.fn();
    const onClose = renderPanel(vi.fn(), {
        readOnly: false,
        versions: twoVersions,
        onSelectVersion,
        onDownloadVersion,
    });

    await user.click(
        screen.getByRole("button", { name: "Actions for Version 1" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Download" }));

    expect(onDownloadVersion).toHaveBeenCalledExactlyOnceWith(
        "doc-1",
        "v1",
        "draft.docx",
    );
    expect(onSelectVersion).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
});

it("says that a locked document cannot be changed, and unlocks it", async () => {
    const user = userEvent.setup();
    const onToggleLock = vi.fn();
    const locked = { ...doc, locked_at: "2026-12-22T10:00:00Z" };
    renderPanel(vi.fn(), {
        readOnly: false,
        doc: locked,
        versions: twoVersions,
        onToggleLock,
    });

    expect(screen.getByText("Locked against changes")).toBeVisible();
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
    expect(
        screen.getByRole("button", { name: "Upload new version" }),
    ).toBeDisabled();
    expect(screen.queryByTitle("Edit name")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(onToggleLock).toHaveBeenCalledExactlyOnceWith(locked);
});

it("shows who has the document open in Word and holds changes back", async () => {
    const user = userEvent.setup();
    const onCancelReservation = vi.fn();
    const onOpenInWord = vi.fn();
    const reserved = {
        ...doc,
        word_session: {
            user_id: "anna",
            user_name: "Anna",
            since: new Date().toISOString(),
        },
    };
    renderPanel(vi.fn(), {
        readOnly: false,
        doc: reserved,
        versions: twoVersions,
        onCancelReservation,
        onOpenInWord,
    });

    expect(screen.getByText(/^Anna has it open in Word since /)).toBeVisible();
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
    expect(
        screen.getByRole("button", { name: "Upload new version" }),
    ).toBeDisabled();
    // Whoever has it open gets their window back; others read it.
    await user.click(screen.getByRole("button", { name: "Word" }));
    expect(onOpenInWord).toHaveBeenCalledExactlyOnceWith(reserved);

    await user.click(screen.getByRole("button", { name: "Cancel reservation" }));
    expect(onCancelReservation).toHaveBeenCalledExactlyOnceWith(reserved);
});
