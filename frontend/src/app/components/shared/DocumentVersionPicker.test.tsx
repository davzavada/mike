import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { deleteDocumentVersion, listDocumentVersions } from "@/app/lib/mikeApi";
import { notifyError } from "@/app/lib/userFacingError";
import { DocumentVersionPicker } from "./DocumentVersionPicker";

vi.mock("@/app/lib/mikeApi", () => ({
    listDocumentVersions: vi.fn(),
    deleteDocumentVersion: vi.fn(),
}));
vi.mock("@/app/lib/userFacingError", () => ({ notifyError: vi.fn() }));
const versions = [
    {
        id: "v1",
        version_number: 1,
        filename: "Draft.docx",
        source: "upload",
        created_at: "2026-09-26",
    },
    {
        id: "v2",
        version_number: 2,
        filename: "Draft.docx",
        source: "upload",
        created_at: "2026-09-26",
    },
];
beforeEach(() => {
    vi.mocked(listDocumentVersions).mockReset();
    vi.mocked(deleteDocumentVersion).mockReset();
    vi.mocked(notifyError).mockReset();
});
it("shows the picker for multiple versions and selects a preview without activating it", async () => {
    vi.mocked(listDocumentVersions).mockResolvedValue({
        current_version_id: "v2",
        versions,
    });
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(
        <DocumentVersionPicker
            documentId="doc"
            versionId="v2"
            versionNumber={2}
            onSelect={onSelect}
        />,
    );
    await user.click(
        await screen.findByRole("button", {
            name: "Choose document version, currently V2",
        }),
    );
    expect(
        await screen.findByRole("menuitemradio", { name: /V2/ }),
    ).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("menuitemradio", { name: /V1/ }));
    expect(onSelect).toHaveBeenCalledWith(versions[0]);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(listDocumentVersions).toHaveBeenCalledWith("doc");
});
it("keeps version switching unavailable during pending autosave", async () => {
    vi.mocked(listDocumentVersions).mockResolvedValue({
        current_version_id: "v2",
        versions,
    });
    const onSelect = vi.fn();
    render(
        <DocumentVersionPicker
            documentId="doc"
            versionId="v1"
            versionNumber={1}
            disabled
            onSelect={onSelect}
        />,
    );
    const button = await screen.findByRole("button", {
        name: /Choose document version/,
    });
    expect(button).toBeDisabled();
    await userEvent.setup().click(button);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
});
it.each([false, true])(
    "shows a plain version label for a single available version (with deleted version: %s)",
    async (includeDeleted) => {
        vi.mocked(listDocumentVersions).mockResolvedValue({
            current_version_id: "v2",
            versions: [
                ...(includeDeleted
                    ? [{ ...versions[0], deleted_at: "2026-09-26" }]
                    : []),
                versions[1],
            ],
        });
        render(<DocumentVersionPicker documentId="doc" onSelect={vi.fn()} />);
        expect(await screen.findByText("V2")).toBeVisible();
        expect(screen.queryByRole("button")).toBeNull();
        expect(screen.queryByRole("menu")).toBeNull();
    },
);
it("allows retry without exposing backend errors", async () => {
    vi.mocked(listDocumentVersions)
        .mockRejectedValueOnce(new Error("private storage error"))
        .mockResolvedValueOnce({ current_version_id: "v2", versions });
    render(<DocumentVersionPicker documentId="doc" onSelect={vi.fn()} />);
    await userEvent
        .setup()
        .click(
            await screen.findByRole("button", {
                name: "Retry loading document versions",
            }),
        );
    await waitFor(() =>
        expect(
            screen.getByRole("button", { name: /Choose document version/ }),
        ).toBeVisible(),
    );
    expect(screen.queryByText(/private storage/)).toBeNull();
});

async function openDeleteConfirmation(versionId: string, onSelect = vi.fn()) {
    vi.mocked(listDocumentVersions).mockResolvedValue({
        current_version_id: "v2",
        versions,
    });
    const user = userEvent.setup();
    render(
        <DocumentVersionPicker
            documentId="doc"
            versionId={versionId}
            allowDelete
            onSelect={onSelect}
        />,
    );
    await user.click(
        await screen.findByRole("button", { name: /Choose document version/ }),
    );
    const number = versionId === "v1" ? 1 : 2;
    await user.click(screen.getByRole("menuitem", { name: `Delete V${number}` }));
    const dialog = await screen.findByRole("dialog", { name: `Delete V${number}?` });
    return { user, dialog, onSelect };
}

it("deletes the displayed version after confirmation and shows the new current one", async () => {
    vi.mocked(deleteDocumentVersion).mockResolvedValue({
        deleted_version_id: "v2",
        current_version_id: "v1",
    });
    const { user, dialog, onSelect } = await openDeleteConfirmation("v2");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() =>
        expect(deleteDocumentVersion).toHaveBeenCalledWith("doc", "v2"),
    );
    expect(onSelect).toHaveBeenCalledWith(versions[0]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("deletes nothing when the confirmation is cancelled", async () => {
    const { user, dialog, onSelect } = await openDeleteConfirmation("v1");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(deleteDocumentVersion).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
});

it("reports a refused delete and keeps the displayed version", async () => {
    const refusal = Object.assign(new Error("forbidden"), { status: 403 });
    vi.mocked(deleteDocumentVersion).mockRejectedValue(refusal);
    const { user, dialog, onSelect } = await openDeleteConfirmation("v1");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() =>
        expect(notifyError).toHaveBeenCalledWith(
            refusal,
            expect.objectContaining({ action: "delete this version" }),
        ),
    );
    expect(onSelect).not.toHaveBeenCalled();
});

it("offers no delete unless the viewer allows it", async () => {
    vi.mocked(listDocumentVersions).mockResolvedValue({
        current_version_id: "v2",
        versions,
    });
    const user = userEvent.setup();
    render(<DocumentVersionPicker documentId="doc" versionId="v2" onSelect={vi.fn()} />);
    await user.click(
        await screen.findByRole("button", { name: /Choose document version/ }),
    );
    expect(await screen.findByRole("menuitemradio", { name: /V2/ })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /Delete/ })).toBeNull();
});
