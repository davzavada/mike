import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    DEFAULT_SIDEBAR_PREFERENCE,
    getSidebarPreference,
    loadSidebarPreference,
    normaliseSidebarPreference,
    resetSidebarPreferenceCache,
    saveSidebarPreference,
    subscribeSidebarPreference,
    withSidebarItemMoved,
    withSidebarItemVisible,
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
            nav: [
                "library",
                "assistant",
                "ide",
                "projects",
                "deadlines",
                "tabular-reviews",
                "workflows",
                "playbooks",
            ],
            sections: ["recent-projects", "history"],
            hidden: ["ide"],
            // A count Settings does not offer reads as the default.
            recentProjects: 5,
            recentChats: 3,
        });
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
