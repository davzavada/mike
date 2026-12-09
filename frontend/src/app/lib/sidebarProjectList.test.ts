import { describe, expect, it } from "vitest";
import type { Project } from "@/app/components/shared/types";
import {
    pinnedProjectIdsToFetch,
    projectInWorkspace,
    sidebarProjectRows,
} from "./sidebarProjectList";

const project = (id: string, orgId: string | null = null) =>
    ({ id, name: id, org_id: orgId }) as Project;

const ids = (projects: Project[]) => projects.map((entry) => entry.id);

describe("sidebarProjectRows", () => {
    it("lists pinned projects first, in pin order, then the other recent ones", () => {
        const rows = sidebarProjectRows({
            recent: [project("a"), project("b"), project("c"), project("d")],
            pinnedIds: ["c", "x", "a"],
            pinnedLookup: new Map([["x", project("x")]]),
            recentLimit: 5,
            workspaceId: null,
        });
        expect(ids(rows.pinned)).toEqual(["c", "x", "a"]);
        expect(ids(rows.recent)).toEqual(["b", "d"]);
    });

    it("counts only the unpinned projects against the recent limit", () => {
        const rows = sidebarProjectRows({
            recent: [project("a"), project("b"), project("c"), project("d")],
            pinnedIds: ["a"],
            pinnedLookup: new Map(),
            recentLimit: 2,
            workspaceId: null,
        });
        expect(ids(rows.pinned)).toEqual(["a"]);
        expect(ids(rows.recent)).toEqual(["b", "c"]);
    });

    it("leaves out pins that resolve to nothing or to another workspace", () => {
        const rows = sidebarProjectRows({
            recent: [project("a", "org-1")],
            pinnedIds: ["gone", "pending", "other", "a", "mine"],
            pinnedLookup: new Map([
                ["gone", null],
                ["other", project("other", "org-2")],
                ["mine", project("mine", "org-1")],
            ]),
            recentLimit: 5,
            workspaceId: "org-1",
        });
        expect(ids(rows.pinned)).toEqual(["a", "mine"]);
        expect(rows.recent).toEqual([]);
    });
});

describe("projectInWorkspace", () => {
    it("matches personal projects to the personal workspace and org projects to their org", () => {
        expect(projectInWorkspace({ org_id: null }, "personal")).toBe(true);
        expect(projectInWorkspace({ org_id: "o" }, "personal")).toBe(false);
        expect(projectInWorkspace({ org_id: "o" }, "o")).toBe(true);
        expect(projectInWorkspace({ org_id: null }, "o")).toBe(false);
        expect(projectInWorkspace({ org_id: "o" }, null)).toBe(true);
    });
});

describe("pinnedProjectIdsToFetch", () => {
    it("asks only for pins neither loaded nor already looked up", () => {
        expect(
            pinnedProjectIdsToFetch(
                [project("a")],
                ["a", "b", "c", "d"],
                new Map([
                    ["b", project("b")],
                    ["c", null],
                ]),
            ),
        ).toEqual(["d"]);
    });
});
