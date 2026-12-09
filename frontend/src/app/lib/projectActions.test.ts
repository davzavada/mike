import { afterEach, describe, expect, it, vi } from "vitest";
import {
    listenForProjectActions,
    listenForProjectRemoved,
    notifyProjectRemoved,
    openProjectAction,
    requestProjectAction,
    resetQueuedProjectAction,
    takeQueuedProjectAction,
} from "./projectActions";

describe("project actions from the sidebar", () => {
    afterEach(() => resetQueuedProjectAction());

    it("lets the mounted workspace of that project answer, and no other", () => {
        const open = vi.fn();
        const stop = listenForProjectActions("p1", open);
        expect(requestProjectAction("p2", "details")).toBe(false);
        expect(requestProjectAction("p1", "access")).toBe(true);
        expect(open).toHaveBeenCalledTimes(1);
        expect(open).toHaveBeenCalledWith("access");
        stop();
        expect(requestProjectAction("p1", "access")).toBe(false);
    });

    it("opens in place when the workspace is mounted, without navigating", () => {
        const open = vi.fn();
        const navigate = vi.fn();
        const stop = listenForProjectActions("p1", open);
        openProjectAction("p1", "delete", navigate);
        stop();
        expect(open).toHaveBeenCalledWith("delete");
        expect(navigate).not.toHaveBeenCalled();
        expect(takeQueuedProjectAction("p1")).toBeNull();
    });

    it("otherwise opens the project's agent and queues the request once", () => {
        const navigate = vi.fn();
        openProjectAction("p1", "edit", navigate);
        expect(navigate).toHaveBeenCalledWith("/projects/p1/assistant/chat");
        expect(takeQueuedProjectAction("p2")).toBeNull();
        expect(takeQueuedProjectAction("p1")).toBe("edit");
        expect(takeQueuedProjectAction("p1")).toBeNull();
    });

    it("drops a queued request the navigation never delivered", () => {
        openProjectAction("p1", "details", vi.fn());
        expect(takeQueuedProjectAction("p1", Date.now() + 60_000)).toBeNull();
        expect(takeQueuedProjectAction("p1")).toBeNull();
    });

    it("tells listeners a project was removed", () => {
        const removed = vi.fn();
        const stop = listenForProjectRemoved(removed);
        notifyProjectRemoved("p9");
        stop();
        notifyProjectRemoved("p9");
        expect(removed).toHaveBeenCalledTimes(1);
        expect(removed).toHaveBeenCalledWith("p9");
    });
});
