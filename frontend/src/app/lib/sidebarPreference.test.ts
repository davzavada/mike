import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    DEFAULT_SIDEBAR_PREFERENCE,
    MAX_PINNED_PROJECTS,
    MAX_PROJECT_COLORS,
    getSidebarPreference,
    loadSidebarPreference,
    normaliseSidebarPreference,
    resetSidebarPreferenceCache,
    saveSidebarPreference,
    subscribeSidebarPreference,
    withSidebarItemMoved,
    withSidebarItemVisible,
    withProjectColor,
    withProjectPinned,
    withSidebarSectionFirst,
} from "./sidebarPreference";

const KEY = "mike.sidebarPreference";

describe("sidebar preference", () => {
    beforeEach(() => {
        window.localStorage.clear();
        resetSidebarPreferenceCache();
    });

    it("starts from the default order with everything shown", () => {
        expect(loadSidebarPreference()).toEqual(DEFAULT_SIDEBAR_PREFERENCE);
        expect(DEFAULT_SIDEBAR_PREFERENCE.nav[0]).toBe("assistant");
        expect(DEFAULT_SIDEBAR_PREFERENCE.sections).toEqual([
            "recent-projects",
            "history",
        ]);
    });

    it("remembers a choice and tells subscribers", () => {
        const listener = vi.fn();
        const unsubscribe = subscribeSidebarPreference(listener);
        const next = withSidebarItemVisible(
            withSidebarItemMoved(DEFAULT_SIDEBAR_PREFERENCE, "history", -1),
            "ide",
            false,
        );
        saveSidebarPreference(next);
        unsubscribe();
        expect(listener).toHaveBeenCalledTimes(1);
        resetSidebarPreferenceCache();
        expect(getSidebarPreference()).toEqual({
            ...DEFAULT_SIDEBAR_PREFERENCE,
            sections: ["history", "recent-projects"],
            hidden: ["ide"],
        });
    });

    it("moves an entry within its own group and stops at the ends", () => {
        const down = withSidebarItemMoved(
            DEFAULT_SIDEBAR_PREFERENCE,
            "assistant",
            1,
        );
        expect(down.nav.slice(0, 2)).toEqual(["ide", "assistant"]);
        expect(down.sections).toEqual(DEFAULT_SIDEBAR_PREFERENCE.sections);
        expect(
            withSidebarItemMoved(DEFAULT_SIDEBAR_PREFERENCE, "assistant", -1),
        ).toEqual(DEFAULT_SIDEBAR_PREFERENCE);
        expect(
            withSidebarItemMoved(DEFAULT_SIDEBAR_PREFERENCE, "history", 1),
        ).toEqual(DEFAULT_SIDEBAR_PREFERENCE);
    });

    it("showing an entry again takes it off the hidden list once", () => {
        const hidden = withSidebarItemVisible(
            withSidebarItemVisible(DEFAULT_SIDEBAR_PREFERENCE, "library", false),
            "library",
            false,
        );
        expect(hidden.hidden).toEqual(["library"]);
        expect(withSidebarItemVisible(hidden, "library", true).hidden).toEqual(
            [],
        );
    });

    it("keeps known entries from a damaged or older saved value", () => {
        expect(
            normaliseSidebarPreference({
                nav: ["library", "unknown", "library", "assistant"],
                sections: "history",
                hidden: ["ide", "ide", 42, "nope"],
                recentProjects: 7,
                recentChats: 3,
            }),
        ).toEqual({
            // Each missing entry follows the one it follows by default.
            nav: [
                "library",
                "tabular-reviews",
                "workflows",
                "playbooks",
                "assistant",
                "ide",
                "projects",
                "signing",
            ],
            sections: ["recent-projects", "history"],
            hidden: ["ide"],
            // A count Settings does not offer reads as the default.
            recentProjects: 5,
            recentChats: 3,
            pinnedProjects: [],
            projectColors: {},
        });
    });

    it("puts a link added in a later release where the default order has it", () => {
        // An order saved before Signing existed, with Projects moved to the top.
        expect(
            normaliseSidebarPreference({
                nav: [
                    "projects",
                    "assistant",
                    "ide",
                    "library",
                    "tabular-reviews",
                    "workflows",
                    "playbooks",
                ],
            }).nav,
        ).toEqual([
            "projects",
            "signing",
            "assistant",
            "ide",
            "library",
            "tabular-reviews",
            "workflows",
            "playbooks",
        ]);
        expect(DEFAULT_SIDEBAR_PREFERENCE.nav.indexOf("signing")).toBe(
            DEFAULT_SIDEBAR_PREFERENCE.nav.indexOf("projects") + 1,
        );
    });

    it("keeps pinned project ids once each, and only id-shaped ones", () => {
        expect(
            normaliseSidebarPreference({
                pinnedProjects: ["p-1", "p-1", 7, "../x", "", "P-2"],
            }).pinnedProjects,
        ).toEqual(["p-1", "P-2"]);
        expect(
            normaliseSidebarPreference({ pinnedProjects: "p-1" })
                .pinnedProjects,
        ).toEqual([]);
        expect(
            normaliseSidebarPreference({
                pinnedProjects: Array.from(
                    { length: MAX_PINNED_PROJECTS + 5 },
                    (_, index) => `p${index}`,
                ),
            }).pinnedProjects,
        ).toHaveLength(MAX_PINNED_PROJECTS);
    });

    it("pins a project last and unpins it", () => {
        const one = withProjectPinned(DEFAULT_SIDEBAR_PREFERENCE, "a", true);
        const two = withProjectPinned(one, "b", true);
        expect(two.pinnedProjects).toEqual(["a", "b"]);
        // Pinning again keeps its place.
        expect(withProjectPinned(two, "a", true)).toBe(two);
        expect(withProjectPinned(two, "a", false).pinnedProjects).toEqual([
            "b",
        ]);
        expect(withProjectPinned(two, "zzz", false)).toBe(two);
    });

    it("refuses a pin beyond the limit the account keeps", () => {
        const full = normaliseSidebarPreference({
            pinnedProjects: Array.from(
                { length: MAX_PINNED_PROJECTS },
                (_, index) => `p${index}`,
            ),
        });
        expect(withProjectPinned(full, "extra", true)).toBe(full);
    });

    it("keeps only known colours for well-formed project ids", () => {
        expect(
            normaliseSidebarPreference({
                projectColors: {
                    "p-1": "green",
                    "p-2": "tan",
                    "p-3": "chartreuse",
                    "../x": "red",
                    "p-4": 7,
                },
            }).projectColors,
        ).toEqual({ "p-1": "green" });
        for (const bad of ["green", ["p-1"], null, 3]) {
            expect(
                normaliseSidebarPreference({ projectColors: bad }).projectColors,
            ).toEqual({});
        }
    });

    it("colours a project's icon, and forgets the entry for the usual colour", () => {
        const green = withProjectColor(DEFAULT_SIDEBAR_PREFERENCE, "a", "green");
        expect(green.projectColors).toEqual({ a: "green" });
        expect(withProjectColor(green, "a", "green")).toBe(green);
        expect(withProjectColor(green, "a", "blue").projectColors).toEqual({
            a: "blue",
        });
        expect(withProjectColor(green, "a", "tan").projectColors).toEqual({});
        expect(withProjectColor(green, "b", "tan")).toBe(green);
        expect(withProjectColor(green, "../x", "red")).toBe(green);
    });

    it("refuses a new colour beyond the limit the account keeps", () => {
        const full = normaliseSidebarPreference({
            projectColors: Object.fromEntries(
                Array.from({ length: MAX_PROJECT_COLORS }, (_, index) => [
                    `p${index}`,
                    "red",
                ]),
            ),
        });
        expect(Object.keys(full.projectColors)).toHaveLength(MAX_PROJECT_COLORS);
        expect(withProjectColor(full, "extra", "blue")).toBe(full);
        // One that already has a colour can still change it.
        expect(withProjectColor(full, "p0", "blue").projectColors.p0).toBe(
            "blue",
        );
    });

    it("remembers pinned projects across reloads", () => {
        saveSidebarPreference(
            withProjectPinned(DEFAULT_SIDEBAR_PREFERENCE, "p-9", true),
        );
        resetSidebarPreferenceCache();
        expect(getSidebarPreference().pinnedProjects).toEqual(["p-9"]);
    });

    it("puts Projects or Chats first", () => {
        expect(
            withSidebarSectionFirst(DEFAULT_SIDEBAR_PREFERENCE, "history")
                .sections,
        ).toEqual(["history", "recent-projects"]);
    });

    it("reads unparsable storage as nothing saved", () => {
        window.localStorage.setItem(KEY, "{not json");
        expect(loadSidebarPreference()).toEqual(DEFAULT_SIDEBAR_PREFERENCE);
    });
});
