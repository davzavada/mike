import { webcrypto, createHash } from "node:crypto";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DOCX_AUTOSAVE_DELAY, useDocxAutosave } from "./useDocxAutosave";
import { getAssistantDraft, listDocumentVersions, replaceDocumentVersionFile, uploadDocumentVersion } from "@/app/lib/mikeApi";
import { chooseDocxSaveTarget, docxEditSession, endDocxEditSession, startDocxEditSession } from "@/app/lib/docxEditSession";
import { UploadBatchError } from "@mike/client";
import { invalidateDocxBytes } from "./useFetchDocxBytes";

vi.mock("@/app/lib/mikeApi", () => ({
    getAssistantDraft: vi.fn(), listDocumentVersions: vi.fn(), replaceDocumentVersionFile: vi.fn(), uploadDocumentVersion: vi.fn(),
    MikeApiError: class extends Error {},
}));
vi.mock("./useFetchDocxBytes", () => ({ invalidateDocxBytes: vi.fn() }));
const original = new Uint8Array([1]).buffer;
const edited = new Uint8Array([2]).buffer;
const hash = (bytes: ArrayBuffer) => createHash("sha256").update(new Uint8Array(bytes)).digest("hex");
const exportDocx = vi.fn<() => Promise<ArrayBuffer>>();
const options = () => ({ documentId: "doc", versionId: "v1", filename: "Agreement.docx", bytes: original, enabled: true, exportDocx });
beforeEach(() => {
    vi.useFakeTimers();
    // jsdom buffers belong to a different realm than Node's WebCrypto.
    vi.stubGlobal("crypto", { subtle: { digest: (algorithm: string, bytes: ArrayBuffer) =>
        webcrypto.subtle.digest(algorithm, Buffer.from(new Uint8Array(bytes))) } });
    vi.clearAllMocks();
    exportDocx.mockResolvedValue(edited);
    vi.mocked(replaceDocumentVersionFile).mockResolvedValue({ id: "v1", version_number: 1, source: "user_upload", created_at: "", filename: "Agreement.docx" });
    vi.mocked(uploadDocumentVersion).mockResolvedValue({ id: "v2", version_number: 2, source: "user_upload", created_at: "", filename: "Agreement.docx" });
    vi.mocked(listDocumentVersions).mockResolvedValue({ current_version_id: "v1", versions: [] });
    vi.mocked(getAssistantDraft).mockRejectedValue(new Error("not a draft"));
    // Most cases below save into a version this page already created.
    startDocxEditSession("doc", { base: "v0", version: "v1", versionNumber: 1 });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); endDocxEditSession("doc"); });

it("saves the first edit of a version as a new version and later edits into that one", async () => {
    endDocxEditSession("doc");
    const { result } = renderHook(() => useDocxAutosave(options()));
    act(() => result.current.markChanged());
    await act(() => result.current.save());
    expect(uploadDocumentVersion).toHaveBeenCalledExactlyOnceWith("doc", expect.objectContaining({ name: "Agreement.docx", size: 1 }));
    expect(replaceDocumentVersionFile).not.toHaveBeenCalled();
    expect(docxEditSession("doc")).toEqual({ base: "v1", version: "v2", versionNumber: 2 });
    expect(result.current).toMatchObject({ dirty: false, status: "saved", error: null });
    expect(invalidateDocxBytes).toHaveBeenCalledWith("doc");

    exportDocx.mockResolvedValue(new Uint8Array([3]).buffer);
    act(() => result.current.markChanged());
    await act(() => result.current.save());
    expect(uploadDocumentVersion).toHaveBeenCalledOnce();
    expect(replaceDocumentVersionFile).toHaveBeenCalledExactlyOnceWith("doc", "v2", expect.anything(), undefined, { expectedContentSha256: hash(edited), generatePdf: false });
});

it("saves edits to an open assistant draft into the draft itself", async () => {
    endDocxEditSession("doc");
    vi.mocked(getAssistantDraft).mockResolvedValue({
        state: "draft", document_id: "doc", version_id: "v1", filename: "Agreement.docx", download_url: null, new_document_id: null,
    });
    const { result } = renderHook(() => useDocxAutosave(options()));
    act(() => result.current.markChanged());
    await act(() => result.current.save());
    expect(getAssistantDraft).toHaveBeenCalledWith("doc", "v1");
    expect(uploadDocumentVersion).not.toHaveBeenCalled();
    expect(replaceDocumentVersionFile).toHaveBeenCalledExactlyOnceWith("doc", "v1", expect.anything(), undefined, { expectedContentSha256: hash(original), generatePdf: false });
    expect(result.current).toMatchObject({ dirty: false, status: "saved" });
});

it("resolves an unpinned version before keeping it, and tries the new version again after a failure", async () => {
    endDocxEditSession("doc");
    vi.mocked(uploadDocumentVersion).mockRejectedValueOnce(new Error("network"));
    const { result } = renderHook(() => useDocxAutosave({ ...options(), versionId: null }));
    act(() => result.current.markChanged());
    await act(() => result.current.save());
    expect(result.current).toMatchObject({ dirty: true, status: "error" });
    expect(docxEditSession("doc")).toBeNull();
    await act(() => result.current.save());
    expect(uploadDocumentVersion).toHaveBeenCalledTimes(2);
    expect(replaceDocumentVersionFile).not.toHaveBeenCalled();
    expect(docxEditSession("doc")).toMatchObject({ base: "v1", version: "v2" });
    expect(result.current.dirty).toBe(false);
});

it("creates the new version when the first edit is flushed by a closing viewer", async () => {
    endDocxEditSession("doc");
    const { result, unmount } = renderHook(() => useDocxAutosave(options()));
    act(() => result.current.markChanged());
    unmount();
    await vi.waitFor(() => expect(uploadDocumentVersion).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(docxEditSession("doc")?.version).toBe("v2"));
});

it("debounces edits, saves the open version with a hash precondition, and evicts cached bytes", async () => {
    const { result } = renderHook(() => useDocxAutosave(options()));
    act(() => result.current.markChanged());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    act(() => result.current.markChanged());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(replaceDocumentVersionFile).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(DOCX_AUTOSAVE_DELAY); await result.current.save(); });
    expect(replaceDocumentVersionFile).toHaveBeenCalledExactlyOnceWith("doc", "v1", expect.objectContaining({ name: "Agreement.docx", size: 1 }), undefined, { expectedContentSha256: hash(original), generatePdf: false });
    expect(result.current).toMatchObject({ dirty: false, status: "saved", error: null });
    expect(invalidateDocxBytes).toHaveBeenCalledWith("doc");
});

it("serializes saves and persists edits made during an upload using the new base hash", async () => {
    let finish!: () => void;
    vi.mocked(replaceDocumentVersionFile).mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ id: "v1", version_number: 1, source: "user_upload", created_at: "", filename: "Agreement.docx" }); }));
    const { result } = renderHook(() => useDocxAutosave(options()));
    act(() => result.current.markChanged());
    let pending!: Promise<void>;
    await act(async () => { pending = result.current.save(); await vi.waitFor(() => expect(replaceDocumentVersionFile).toHaveBeenCalledOnce()); });
    exportDocx.mockResolvedValue(new Uint8Array([3]).buffer);
    act(() => result.current.markChanged());
    expect(result.current.dirty).toBe(true);
    expect(result.current.save()).toBe(pending);
    await act(async () => { finish(); await pending; });
    expect(replaceDocumentVersionFile).toHaveBeenCalledTimes(2);
    expect(vi.mocked(replaceDocumentVersionFile).mock.calls[1][4]).toEqual({ expectedContentSha256: hash(edited), generatePdf: false });
    expect(result.current.dirty).toBe(false);
});

it("retains dirty state on conflict and does not retry automatically", async () => {
    vi.mocked(replaceDocumentVersionFile).mockRejectedValueOnce(new UploadBatchError("internal details", [{ clientId: "a", filename: "a.docx", status: "error", result: null, errorCode: "document_changed" }]));
    const { result } = renderHook(() => useDocxAutosave(options()));
    act(() => result.current.markChanged());
    await act(() => result.current.save());
    expect(result.current.error).toMatch(/changed elsewhere/);
    expect(result.current.dirty).toBe(true);
    act(() => result.current.markChanged());
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(replaceDocumentVersionFile).toHaveBeenCalledOnce();
    await act(() => result.current.save());
    expect(result.current).toMatchObject({ dirty: false, status: "saved" });
});

it("keeps a failed save retryable and resolves an unpinned version before writing", async () => {
    vi.mocked(replaceDocumentVersionFile).mockRejectedValueOnce(new Error("private storage detail"));
    const { result } = renderHook(() => useDocxAutosave({ ...options(), versionId: null }));
    act(() => result.current.markChanged());
    await act(() => result.current.save());
    expect(result.current.error).toMatch(/could not be saved/);
    expect(result.current.error).not.toMatch(/private/);
    expect(result.current.dirty).toBe(true);
    await act(() => result.current.save());
    expect(listDocumentVersions).toHaveBeenCalledOnce();
    expect(result.current.dirty).toBe(false);
});

it("does not upload local previews or unchanged documents", async () => {
    const { result } = renderHook(() => useDocxAutosave({ ...options(), enabled: false }));
    await act(() => result.current.save());
    act(() => result.current.markChanged());
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await act(() => result.current.save());
    expect(replaceDocumentVersionFile).not.toHaveBeenCalled();
});

it("flushes a pending edit when its viewer unmounts", async () => {
    const { result, unmount } = renderHook(() => useDocxAutosave(options()));
    act(() => result.current.markChanged());
    unmount();
    await vi.waitFor(() => expect(replaceDocumentVersionFile).toHaveBeenCalledOnce());
});

it("retries a failed save when its viewer closes, so the edits are not dropped", async () => {
    vi.mocked(replaceDocumentVersionFile).mockRejectedValueOnce(new Error("network"));
    const { result, unmount } = renderHook(() => useDocxAutosave(options()));
    act(() => result.current.markChanged());
    await act(() => result.current.save());
    expect(result.current.status).toBe("error");
    unmount();
    await vi.waitFor(() => expect(replaceDocumentVersionFile).toHaveBeenCalledTimes(2));
});

it("does not retry a conflicting save when its viewer closes", async () => {
    vi.mocked(replaceDocumentVersionFile).mockRejectedValueOnce(new UploadBatchError("internal details", [{ clientId: "a", filename: "a.docx", status: "error", result: null, errorCode: "document_changed" }]));
    const { result, unmount } = renderHook(() => useDocxAutosave(options()));
    act(() => result.current.markChanged());
    await act(() => result.current.save());
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(replaceDocumentVersionFile).toHaveBeenCalledOnce();
});

it("keeps failed and conflicting drafts open until saved or explicitly discarded", async () => {
    vi.mocked(replaceDocumentVersionFile).mockRejectedValueOnce(new Error("network"));
    const { result, unmount } = renderHook(() => useDocxAutosave(options()));
    act(() => result.current.markChanged());
    await act(async () => { expect(await result.current.prepareClose()).toBe(false); });
    expect(result.current.hasUnsavedChanges()).toBe(true);
    await act(async () => { expect(await result.current.prepareClose()).toBe(true); });
    expect(result.current.hasUnsavedChanges()).toBe(false);
    act(() => result.current.markChanged());
    act(() => result.current.discard());
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(replaceDocumentVersionFile).toHaveBeenCalledTimes(2);
});

it("saves into the version it was opened in when asked to, and keeps a copy again afterwards", async () => {
    chooseDocxSaveTarget({ id: "doc", current_version_id: "v1", active_version_number: 1 }, "same_version");
    const { result } = renderHook(() => useDocxAutosave(options()));
    act(() => result.current.markChanged());
    await act(() => result.current.save());
    expect(uploadDocumentVersion).not.toHaveBeenCalled();
    expect(replaceDocumentVersionFile).toHaveBeenCalledOnce();

    // The same editor, still open when a new version is asked for.
    act(() => chooseDocxSaveTarget({ id: "doc", current_version_id: "v1" }, "new_version"));
    act(() => result.current.markChanged());
    await act(() => result.current.save());
    expect(uploadDocumentVersion).toHaveBeenCalledOnce();
    expect(replaceDocumentVersionFile).toHaveBeenCalledOnce();
});
