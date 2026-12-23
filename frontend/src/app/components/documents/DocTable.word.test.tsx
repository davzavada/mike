import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Document } from "@/app/components/shared/types";
import { launchWord } from "@/app/lib/launchWord";
import {
    cancelWordSession,
    getDocumentStatuses,
    listDocumentVersions,
    openWordSession,
} from "@/app/lib/mikeApi";
import {
    resetWordSavePreference,
    saveWordSavePreference,
} from "@/app/lib/wordSavePreference";
import { DocTable, type DocTableFolder } from "./DocTable";

vi.mock("@/app/contexts/AuthContext", () => ({
    useAuth: () => ({ user: { id: "user-1" } }),
}));

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    cancelWordSession: vi.fn(),
    getDocumentStatuses: vi.fn(),
    listDocumentVersions: vi.fn(),
    openWordSession: vi.fn(),
}));
vi.mock("@/app/lib/launchWord", () => ({ launchWord: vi.fn() }));
vi.mock("@/app/components/shared/DocumentSidePanel", () => ({
    DocumentSidePanel: ({ doc, startEditing }: { doc: Document | null; startEditing?: string }) =>
        doc ? <div data-testid="preview">{startEditing}</div> : null,
}));

const DATE = "2026-01-01T00:00:00.000Z";
const SESSION = { url: "https://word.example/t/a.docx", editable: true };
const held = (user_id: string, user_name: string) => ({
    user_id,
    user_name,
    since: new Date().toISOString(),
});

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

const row = () => screen.getByText("Smlouva od klienta");
const comeBack = () => act(async () => void window.dispatchEvent(new Event("focus")));

describe("DocTable editing in desktop Word", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        window.localStorage.clear();
        resetWordSavePreference();
        vi.stubGlobal("matchMedia", (query: string) => ({
            matches: query === "(pointer: fine)",
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
        }));
        vi.mocked(openWordSession).mockResolvedValue(SESSION);
        vi.mocked(getDocumentStatuses).mockResolvedValue([]);
        vi.mocked(listDocumentVersions).mockResolvedValue({
            current_version_id: "v1",
            versions: [],
        });
    });
    afterEach(() => vi.unstubAllGlobals());

    it("opens on a double click and saves the way Settings say", async () => {
        render(<Harness initialDocuments={[document()]} />);
        fireEvent.doubleClick(row());
        await waitFor(() => expect(launchWord).toHaveBeenCalledWith(SESSION));
        expect(openWordSession).toHaveBeenLastCalledWith("doc-1", "same_version");

        saveWordSavePreference("new-version");
        fireEvent.doubleClick(row());
        await waitFor(() =>
            expect(openWordSession).toHaveBeenLastCalledWith("doc-1", "new_version"),
        );
    });

    it("shows the preview for one click and leaves it out for two", async () => {
        const user = userEvent.setup();
        render(<Harness initialDocuments={[document()]} />);
        await user.dblClick(row());
        await waitFor(() => expect(launchWord).toHaveBeenCalledOnce());
        await act(() => new Promise((done) => setTimeout(done, 400)));
        expect(screen.queryByTestId("preview")).toBeNull();

        await user.click(row());
        expect(await screen.findByTestId("preview")).toBeVisible();
        expect(launchWord).toHaveBeenCalledOnce();
    });

    it("leaves other files, controls and touch screens alone", () => {
        const { unmount } = render(
            <Harness initialDocuments={[document({ filename: "Smlouva od klienta.pdf", file_type: "pdf" })]} />,
        );
        fireEvent.doubleClick(row());
        unmount();
        render(<Harness initialDocuments={[document()]} />);
        fireEvent.doubleClick(screen.getByRole("button", { name: "Open row actions" }));
        vi.stubGlobal("matchMedia", () => ({ matches: false }));
        fireEvent.doubleClick(row());
        expect(openWordSession).not.toHaveBeenCalled();
    });

    it("offers both ways of saving in the row's menu", async () => {
        render(<Harness initialDocuments={[document()]} />);
        const user = await openRowMenu();
        expect(screen.getByRole("menuitem", { name: "Open in Word" })).toBeVisible();
        await user.click(
            screen.getByRole("menuitem", { name: "Open in Word as a new version" }),
        );
        expect(openWordSession).toHaveBeenCalledExactlyOnceWith("doc-1", "new_version");
    });

    it("edits here into the same version or into a new one", async () => {
        const { unmount } = render(<Harness initialDocuments={[document()]} />);
        await (await openRowMenu()).click(screen.getByRole("menuitem", { name: "Edit" }));
        expect(screen.getByTestId("preview")).toHaveTextContent("same_version");
        unmount();
        render(<Harness initialDocuments={[document()]} />);
        await (await openRowMenu()).click(
            screen.getByRole("menuitem", { name: "Edit in a new version" }),
        );
        expect(screen.getByTestId("preview")).toHaveTextContent("new_version");
    });

    it("marks the row while Word holds it and follows it when it closes", async () => {
        render(<Harness initialDocuments={[document({ content_sha256: "a" })]} />);
        fireEvent.doubleClick(row());
        await waitFor(() => expect(launchWord).toHaveBeenCalled());

        vi.mocked(getDocumentStatuses).mockResolvedValue([
            document({ content_sha256: "a", word_session: held("user-1", "David") }),
        ]);
        await comeBack();
        expect(
            await screen.findByRole("img", { name: /^You have it open in Word since/ }),
        ).toBeVisible();

        // A row keeps its place: the answer says nothing about the folder.
        vi.mocked(getDocumentStatuses).mockResolvedValue([
            document({ content_sha256: "b", size_bytes: 2048, folder_id: "elsewhere" }),
        ]);
        await comeBack();
        await waitFor(() =>
            expect(screen.queryByRole("img", { name: /open in Word/ })).toBeNull(),
        );
        expect(row()).toBeVisible();
        expect(screen.getByText(/2(\.0)? KB/)).toBeVisible();

        // Nobody has it any more, so nobody is asked about it.
        vi.mocked(getDocumentStatuses).mockClear();
        await comeBack();
        expect(getDocumentStatuses).not.toHaveBeenCalled();
    });

    it("holds back changes while a colleague has it open, and asks before cancelling", async () => {
        vi.mocked(cancelWordSession).mockResolvedValue({ id: "doc-1" });
        render(
            <Harness initialDocuments={[document({ word_session: held("anna", "Anna") })]} />,
        );
        expect(
            screen.getByRole("img", { name: /^Anna has it open in Word since/ }),
        ).toBeVisible();
        const user = await openRowMenu();
        for (const name of ["Edit", "Edit in a new version", "Upload new version", "Lock", "Delete"])
            expect(screen.getByRole("menuitem", { name })).toHaveAttribute("data-disabled");
        await user.click(screen.getByRole("menuitem", { name: "Cancel reservation" }));
        expect(cancelWordSession).not.toHaveBeenCalled();
        await user.click(
            within(screen.getByRole("dialog")).getByRole("button", {
                name: "Cancel reservation",
            }),
        );
        expect(cancelWordSession).toHaveBeenCalledExactlyOnceWith("doc-1");
        await waitFor(() =>
            expect(screen.queryByRole("img", { name: /open in Word/ })).toBeNull(),
        );
    });

    it("cancels the person's own reservation at once", async () => {
        vi.mocked(cancelWordSession).mockResolvedValue({ id: "doc-1" });
        render(
            <Harness initialDocuments={[document({ word_session: held("user-1", "David") })]} />,
        );
        const user = await openRowMenu();
        await user.click(screen.getByRole("menuitem", { name: "Cancel reservation" }));
        expect(cancelWordSession).toHaveBeenCalledExactlyOnceWith("doc-1");
    });
});
