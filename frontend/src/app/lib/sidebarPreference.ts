// Which entries the left sidebar shows, and in what order, and which projects
// are pinned. The choice is cached in this browser (localStorage), so the
// sidebar paints with it at once, and kept with the account by
// accountUiPreferences.ts; a default needs no stored value.

import {
    DEFAULT_PROJECT_COLOR,
    isProjectColorId,
    type ProjectColorId,
} from "@/app/lib/projectColors";

export const SIDEBAR_NAV_IDS = [
    "assistant",
    "ide",
    "projects",
    "signing",
    "library",
    "tabular-reviews",
    "workflows",
    "playbooks",
] as const;
export const SIDEBAR_SECTION_IDS = ["recent-projects", "history"] as const;

export type SidebarNavId = (typeof SIDEBAR_NAV_IDS)[number];
export type SidebarSectionId = (typeof SIDEBAR_SECTION_IDS)[number];
export type SidebarItemId = SidebarNavId | SidebarSectionId;

export const SIDEBAR_ITEM_LABELS: Record<SidebarItemId, string> = {
    assistant: "Assistant",
    ide: "IDE",
    projects: "Projects",
    signing: "Signing",
    library: "Library",
    "tabular-reviews": "Tabular Review",
    workflows: "Workflows",
    playbooks: "Playbooks",
    "recent-projects": "Projects",
    history: "Chats",
};

/** How many recent projects and chats the sidebar lists, as in Legora. */
export const SIDEBAR_RECENT_COUNT_OPTIONS = [3, 5, 10, 20] as const;
export const DEFAULT_RECENT_PROJECTS = 5;
export const DEFAULT_RECENT_CHATS = 10;

export type SidebarPreference = {
    /** The navigation links, top to bottom. */
    nav: SidebarNavId[];
    /** The lists under them, top to bottom. */
    sections: SidebarSectionId[];
    /** Entries left out of the sidebar. */
    hidden: SidebarItemId[];
    /** How many recent projects the Projects list shows. */
    recentProjects: number;
    /** How many recent chats (and reviews and runs) the Chats list shows. */
    recentChats: number;
    /**
     * Projects pinned above the recent ones in the Projects list, in the
     * order they were pinned. An id the person can no longer open stays
     * here; the sidebar just leaves it out.
     */
    pinnedProjects: string[];
    /**
     * The icon colour the person gave a project, by project id. A project
     * with the usual colour has no entry.
     */
    projectColors: Record<string, ProjectColorId>;
};

export const DEFAULT_SIDEBAR_PREFERENCE: SidebarPreference = {
    nav: [...SIDEBAR_NAV_IDS],
    sections: [...SIDEBAR_SECTION_IDS],
    hidden: [],
    recentProjects: DEFAULT_RECENT_PROJECTS,
    recentChats: DEFAULT_RECENT_CHATS,
    pinnedProjects: [],
    projectColors: {},
};

/** The account keeps at most this many (the server's list limit). */
export const MAX_PINNED_PROJECTS = 30;

/** A project id as the account stores it (the server's token shape). */
function isProjectId(value: unknown): value is string {
    return (
        typeof value === "string" &&
        value.length > 0 &&
        value.length <= 40 &&
        /^[a-z0-9-]+$/i.test(value)
    );
}

function normalisePinnedProjects(saved: unknown): string[] {
    if (!Array.isArray(saved)) return [];
    const ids: string[] = [];
    for (const id of saved) {
        if (isProjectId(id) && !ids.includes(id)) ids.push(id);
    }
    return ids.slice(0, MAX_PINNED_PROJECTS);
}

/** The account keeps at most this many coloured projects (the server's limit). */
export const MAX_PROJECT_COLORS = 200;

function normaliseProjectColors(
    saved: unknown,
): Record<string, ProjectColorId> {
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    const colors: Record<string, ProjectColorId> = {};
    for (const [id, color] of Object.entries(saved).slice(
        0,
        MAX_PROJECT_COLORS,
    )) {
        if (
            isProjectId(id) &&
            isProjectColorId(color) &&
            color !== DEFAULT_PROJECT_COLOR
        ) {
            colors[id] = color;
        }
    }
    return colors;
}

function normaliseCount(saved: unknown, fallback: number): number {
    return (SIDEBAR_RECENT_COUNT_OPTIONS as readonly unknown[]).includes(saved)
        ? (saved as number)
        : fallback;
}

const STORAGE_KEY = "mike.sidebarPreference";

/**
 * A saved order, kept to known entries, each once. An entry the saved value
 * lacks (one added in a later release) goes where the default order has it:
 * right after the entry it follows there, wherever the person has moved that
 * one, or first when it follows none.
 */
function normaliseOrder<T extends string>(
    known: readonly T[],
    saved: unknown,
): T[] {
    const order: T[] = [];
    if (Array.isArray(saved)) {
        for (const id of saved) {
            if (known.includes(id as T) && !order.includes(id as T)) {
                order.push(id as T);
            }
        }
    }
    known.forEach((id, index) => {
        if (order.includes(id)) return;
        // Every entry before this one in the default order is placed by now.
        const after = index === 0 ? -1 : order.indexOf(known[index - 1]);
        order.splice(after + 1, 0, id);
    });
    return order;
}

export function normaliseSidebarPreference(saved: unknown): SidebarPreference {
    const value =
        saved && typeof saved === "object"
            ? (saved as Partial<Record<keyof SidebarPreference, unknown>>)
            : {};
    const known: readonly string[] = [...SIDEBAR_NAV_IDS, ...SIDEBAR_SECTION_IDS];
    const hidden = Array.isArray(value.hidden)
        ? (value.hidden.filter(
              (id, index, all) =>
                  known.includes(id) && all.indexOf(id) === index,
          ) as SidebarItemId[])
        : [];
    return {
        nav: normaliseOrder(SIDEBAR_NAV_IDS, value.nav),
        sections: normaliseOrder(SIDEBAR_SECTION_IDS, value.sections),
        hidden,
        recentProjects: normaliseCount(
            value.recentProjects,
            DEFAULT_RECENT_PROJECTS,
        ),
        recentChats: normaliseCount(value.recentChats, DEFAULT_RECENT_CHATS),
        pinnedProjects: normalisePinnedProjects(value.pinnedProjects),
        projectColors: normaliseProjectColors(value.projectColors),
    };
}

/**
 * The preference with a project's icon in the given colour. The usual colour
 * removes the entry; a new colour beyond the limit changes nothing.
 */
export function withProjectColor(
    preference: SidebarPreference,
    projectId: string,
    color: ProjectColorId,
): SidebarPreference {
    const current = preference.projectColors[projectId] ?? DEFAULT_PROJECT_COLOR;
    if (current === color || !isProjectId(projectId)) return preference;
    const rest = { ...preference.projectColors };
    delete rest[projectId];
    if (color === DEFAULT_PROJECT_COLOR) {
        return { ...preference, projectColors: rest };
    }
    if (Object.keys(rest).length >= MAX_PROJECT_COLORS) return preference;
    return { ...preference, projectColors: { ...rest, [projectId]: color } };
}

/**
 * The preference with a project pinned (added last) or unpinned. Pinning
 * beyond the limit changes nothing; the menu offers no Pin then.
 */
export function withProjectPinned(
    preference: SidebarPreference,
    projectId: string,
    pinned: boolean,
): SidebarPreference {
    const rest = preference.pinnedProjects.filter((id) => id !== projectId);
    if (!pinned) {
        return rest.length === preference.pinnedProjects.length
            ? preference
            : { ...preference, pinnedProjects: rest };
    }
    if (
        rest.length !== preference.pinnedProjects.length ||
        rest.length >= MAX_PINNED_PROJECTS ||
        !isProjectId(projectId)
    ) {
        return preference;
    }
    return { ...preference, pinnedProjects: [...rest, projectId] };
}

/** The saved choice, or the default when nothing usable is saved. */
export function loadSidebarPreference(): SidebarPreference {
    try {
        return normaliseSidebarPreference(
            JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null"),
        );
    } catch {
        // Private windows and blocked storage read as "nothing saved".
        return DEFAULT_SIDEBAR_PREFERENCE;
    }
}

/** The preference with one entry shown or left out. */
export function withSidebarItemVisible(
    preference: SidebarPreference,
    id: SidebarItemId,
    visible: boolean,
): SidebarPreference {
    const hidden = preference.hidden.filter((entry) => entry !== id);
    return { ...preference, hidden: visible ? hidden : [...hidden, id] };
}

/** The preference with Projects or Chats listed first. */
export function withSidebarSectionFirst(
    preference: SidebarPreference,
    first: SidebarSectionId,
): SidebarPreference {
    return {
        ...preference,
        sections: [first, ...preference.sections.filter((id) => id !== first)],
    };
}

/** The preference with one entry moved a place up (-1) or down (+1). */
export function withSidebarItemMoved(
    preference: SidebarPreference,
    id: SidebarItemId,
    direction: -1 | 1,
): SidebarPreference {
    const move = <T extends string>(order: T[]): T[] => {
        const from = order.indexOf(id as T);
        const to = from + direction;
        if (from < 0 || to < 0 || to >= order.length) return order;
        const next = [...order];
        [next[from], next[to]] = [next[to], next[from]];
        return next;
    };
    return {
        ...preference,
        nav: move(preference.nav),
        sections: move(preference.sections),
    };
}

// The current choice as a store React can subscribe to
// (useSyncExternalStore): read from storage once, then kept here.
let current: SidebarPreference | null = null;
const listeners = new Set<() => void>();

export function subscribeSidebarPreference(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function getSidebarPreference(): SidebarPreference {
    return (current ??= loadSidebarPreference());
}

export function getServerSidebarPreference(): SidebarPreference {
    return DEFAULT_SIDEBAR_PREFERENCE;
}

/** Use the choice now and remember it in this browser. */
export function saveSidebarPreference(preference: SidebarPreference): void {
    current = preference;
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preference));
    } catch {
        // Still used for this page; it just will not survive a reload.
    }
    for (const listener of listeners) listener();
}

/** Forget the in-memory copy, so the next read comes from storage (tests). */
export function resetSidebarPreferenceCache(): void {
    current = null;
}
