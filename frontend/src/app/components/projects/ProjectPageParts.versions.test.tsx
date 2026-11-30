import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import type { DocumentVersion } from "@/app/lib/mikeApi";
import { DocVersionHistory } from "./ProjectPageParts";

const versions: DocumentVersion[] = [1, 2, 3].map((n) => ({
    id: `v${n}`,
    version_number: n,
    source: "upload",
    created_at: "2026-11-26T10:00:00Z",
    filename: "Agreement.docx",
}));

function renderHistory(onDeleteVersion?: (versionId: string) => Promise<void>) {
    render(
        <DocVersionHistory
            docId="doc"
            filename="Agreement.docx"
            activeVersionNumber={3}
            currentVersionId="v3"
            loading={false}
            versions={versions}
            onDownloadVersion={vi.fn()}
            onDeleteVersion={onDeleteVersion}
        />,
    );
}

async function openMenuOfVersion(user: ReturnType<typeof userEvent.setup>, n: number) {
    const menus = screen.getAllByRole("button", { name: "Open row actions" });
    // Older versions are listed newest first: V2, then V1.
    await user.click(menus[n === 2 ? 0 : 1]);
}

it("deletes an older version from its row menu after confirmation", async () => {
    const onDeleteVersion = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderHistory(onDeleteVersion);

    await openMenuOfVersion(user, 2);
    await user.click(screen.getByRole("menuitem", { name: "Delete version" }));
    expect(onDeleteVersion).not.toHaveBeenCalled();

    const dialog = await screen.findByRole("dialog", { name: "Delete V2?" });
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(onDeleteVersion).toHaveBeenCalledWith("v2"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("keeps the version when the confirmation is cancelled", async () => {
    const onDeleteVersion = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderHistory(onDeleteVersion);

    await openMenuOfVersion(user, 1);
    await user.click(screen.getByRole("menuitem", { name: "Delete version" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete V1?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(onDeleteVersion).not.toHaveBeenCalled();
});

it("offers no delete when the table cannot delete versions", async () => {
    const user = userEvent.setup();
    renderHistory();

    await openMenuOfVersion(user, 2);
    expect(screen.getByRole("menuitem", { name: "Download" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Delete version" })).toBeNull();
});

it("does not list a deleted version", async () => {
    render(
        <DocVersionHistory
            docId="doc"
            filename="Agreement.docx"
            activeVersionNumber={3}
            currentVersionId="v3"
            loading={false}
            versions={versions.map((version) =>
                version.id === "v2"
                    ? { ...version, deleted_at: "2026-11-30T10:00:00Z" }
                    : version,
            )}
            onDownloadVersion={vi.fn()}
            onDeleteVersion={vi.fn()}
        />,
    );

    // V3 is the document's own row; of the older two only V1 is left.
    expect(screen.getAllByRole("button", { name: "Open row actions" })).toHaveLength(1);
    expect(screen.queryByText("[Deleted]")).toBeNull();
});
