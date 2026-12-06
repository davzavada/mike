// Which entries the left sidebar shows, and in what order. The choice belongs
// to this browser (localStorage), like the font preference: nothing about it
// is account data, and a default needs no stored value.

export const SIDEBAR_NAV_IDS = [
    "assistant",
    "ide",
    "projects",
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
    library: "Library",
    "tabular-reviews": "Tabular Review",
    workflows: "Workflows",
    playbooks: "Playbooks",
    "recent-projects": "Recent Projects",
    history: "History",
};

export type SidebarPreference = {
    /** The navigation links, top to bottom. */
    nav: SidebarNavId[];
    /** The lists under them, top to bottom. */
    sections: SidebarSectionId[];
    /** Entries left out of the sidebar. */
    hidden: SidebarItemId[];
};

export const DEFAULT_SIDEBAR_PREFERENCE: SidebarPreference = {
    nav: [...SIDEBAR_NAV_IDS],
    sections: [...SIDEBAR_SECTION_IDS],
    hidden: [],
};

const STORAGE_KEY = "mike.sidebarPreference";

/**
 * A saved order, kept to known entries, each once, with any entry the saved
 * value lacks (one added in a later release) appended in its default place.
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
    for (const id of known) if (!order.includes(id)) order.push(id);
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
    };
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
