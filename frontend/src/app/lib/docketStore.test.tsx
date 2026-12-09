import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { courtCase, deadline } from "@/app/components/deadlines/__tests__/docketTestKit";
import {
    dropDeadline,
    reloadDocket,
    resetDocketStore,
    storeCourtCase,
    storeDeadline,
    useDocket,
} from "./docketStore";

const api = vi.hoisted(() => ({ listDeadlines: vi.fn(), listCourtCases: vi.fn() }));
const workspace = vi.hoisted(() => ({ current: undefined as string | undefined }));
vi.mock("@/app/lib/mikeApi", () => api);
vi.mock("@/app/contexts/WorkspaceContext", () => ({
    useWorkspaceParam: () => workspace.current,
}));

beforeEach(() => {
    resetDocketStore();
    workspace.current = undefined;
    api.listDeadlines.mockReset().mockResolvedValue([deadline()]);
    api.listCourtCases.mockReset().mockResolvedValue([courtCase()]);
});

describe("the shared deadlines and court cases", () => {
    it("are read once, however many places show them", async () => {
        const first = renderHook(() => useDocket());
        const second = renderHook(() => useDocket());
        expect(first.result.current).toMatchObject({ deadlines: null, loading: true });
        await waitFor(() => expect(first.result.current.deadlines).toHaveLength(1));
        expect(second.result.current.courtCases).toHaveLength(1);
        expect(api.listDeadlines).toHaveBeenCalledTimes(1);
        expect(api.listDeadlines).toHaveBeenCalledWith({ workspace: undefined });
    });

    it("are read again for another workspace, without showing the old one's", async () => {
        const view = renderHook(() => useDocket());
        await waitFor(() => expect(view.result.current.deadlines).toHaveLength(1));

        api.listDeadlines.mockResolvedValue([]);
        workspace.current = "org1";
        view.rerender();
        expect(view.result.current).toMatchObject({ workspace: "org1", deadlines: null, loading: true });
        await waitFor(() => expect(view.result.current.deadlines).toEqual([]));
        expect(api.listCourtCases).toHaveBeenLastCalledWith({ workspace: "org1" });
    });

    it("keep what was loaded when a later read fails, and can be read again", async () => {
        const view = renderHook(() => useDocket());
        await waitFor(() => expect(view.result.current.deadlines).toHaveLength(1));

        api.listDeadlines.mockRejectedValueOnce(new Error("offline"));
        act(() => view.result.current.reload());
        await waitFor(() => expect(view.result.current.failed).toBe(true));
        expect(view.result.current).toMatchObject({ loading: false, deadlines: [deadline()] });

        act(() => view.result.current.reload());
        await waitFor(() => expect(view.result.current.failed).toBe(false));
    });

    it("say so when the first read fails", async () => {
        api.listCourtCases.mockRejectedValue(new Error("offline"));
        const view = renderHook(() => useDocket());
        await waitFor(() => expect(view.result.current.failed).toBe(true));
        expect(view.result.current).toMatchObject({ deadlines: null, courtCases: null });
    });

    it("ignore the answer of a read that a newer one replaced", async () => {
        let answerFirst: (rows: unknown[]) => void = () => undefined;
        let failFirst: (error: Error) => void = () => undefined;
        api.listDeadlines.mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)));
        const slow = reloadDocket(undefined);
        api.listDeadlines.mockResolvedValueOnce([deadline({ id: "new" })]);
        await reloadDocket(undefined);
        answerFirst([deadline({ id: "old" })]);
        await slow;

        api.listDeadlines.mockReturnValueOnce(new Promise((_, reject) => (failFirst = reject)));
        const failing = reloadDocket(undefined);
        await reloadDocket(undefined);
        failFirst(new Error("late"));
        await failing;

        const view = renderHook(() => useDocket());
        expect(view.result.current.failed).toBe(false);
        expect(view.result.current.deadlines?.map((row) => row.id)).toEqual(["dl1"]);
    });

    it("take a saved deadline in date order and let a completed one go", async () => {
        const view = renderHook(() => useDocket());
        // Before the lists are there, there is nothing to put a row into.
        act(() => {
            storeDeadline(deadline());
            dropDeadline("dl1");
            storeCourtCase(courtCase());
        });
        expect(view.result.current.deadlines).toBeNull();
        await waitFor(() => expect(view.result.current.deadlines).toHaveLength(1));

        const day = view.result.current.deadlines![0].due_on;
        act(() => {
            storeDeadline(deadline({ id: "later", due_on: "2099-01-01" }));
            storeDeadline(deadline({ id: "afternoon", due_on: day, due_time: "14:00" }));
            storeDeadline(deadline({ id: "second", due_on: day, created_at: "2026-12-02T10:00:00Z" }));
            storeDeadline(deadline({ id: "morning", due_on: day, due_time: "09:00" }));
            storeDeadline(deadline({ id: "sooner", due_on: "2000-01-01" }));
        });
        expect(view.result.current.deadlines?.map((row) => row.id)).toEqual([
            "sooner", "dl1", "second", "morning", "afternoon", "later",
        ]);

        act(() => {
            storeDeadline(deadline({ id: "sooner", completed_at: "2026-12-09T10:00:00Z" }));
            storeDeadline(deadline({ id: "later", title: "Renamed", due_on: "2099-01-01" }));
            dropDeadline("morning");
        });
        expect(view.result.current.deadlines?.map((row) => row.title)).toEqual([
            "Odvolání", "Odvolání", "Odvolání", "Renamed",
        ]);
    });

    it("replace a re-read court case and add a newly connected one", async () => {
        const view = renderHook(() => useDocket());
        await waitFor(() => expect(view.result.current.courtCases).toHaveLength(1));
        act(() => {
            storeCourtCase(courtCase({ new_count: 3 }));
            storeCourtCase(courtCase({ id: "cc2" }));
        });
        expect(view.result.current.courtCases?.map((row) => [row.id, row.new_count])).toEqual([
            ["cc1", 3],
            ["cc2", 0],
        ]);
    });
});
