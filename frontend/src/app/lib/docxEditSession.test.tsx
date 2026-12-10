import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
    docxEditSession,
    endDocxEditSession,
    startDocxEditSession,
    subscribeDocxEditSessions,
    useDocxEditSession,
} from "./docxEditSession";

afterEach(() => endDocxEditSession("doc"));

it("follows the edited version only from the version it grew from", () => {
    const base = renderHook(() => useDocxEditSession("doc", "v1"));
    const other = renderHook(() => useDocxEditSession("doc", "v0"));
    const elsewhere = renderHook(() => useDocxEditSession("other", "v1"));
    expect(base.result.current).toBeNull();
    act(() => startDocxEditSession("doc", { base: "v1", version: "v2", versionNumber: 2 }));
    expect(base.result.current).toEqual({ base: "v1", version: "v2", versionNumber: 2 });
    expect(other.result.current).toBeNull();
    expect(elsewhere.result.current).toBeNull();
    act(() => endDocxEditSession("doc"));
    expect(base.result.current).toBeNull();
});

it("tells subscribers when a session starts or ends, and not when nothing ended", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeDocxEditSessions(listener);
    endDocxEditSession("doc");
    expect(listener).not.toHaveBeenCalled();
    startDocxEditSession("doc", { base: "v1", version: "v2", versionNumber: null });
    expect(docxEditSession("doc")?.version).toBe("v2");
    endDocxEditSession("doc");
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    startDocxEditSession("doc", { base: "v1", version: "v2", versionNumber: null });
    expect(listener).toHaveBeenCalledTimes(2);
});
