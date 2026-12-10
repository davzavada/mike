// How wide the open left sidebar is on this screen. Kept in this browser
// only (localStorage): the right width depends on the display, so it does
// not travel with the account the way the sidebar's entries do.

import { useSyncExternalStore } from "react";

/** Tailwind's w-62, the width the sidebar always had. */
export const DEFAULT_SIDEBAR_WIDTH = 248;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 480;

const STORAGE_KEY = "mike.sidebarWidth";

export function clampSidebarWidth(width: number): number {
    if (!Number.isFinite(width)) return DEFAULT_SIDEBAR_WIDTH;
    return Math.round(
        Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)),
    );
}

function loadSidebarWidth(): number {
    try {
        const saved = window.localStorage.getItem(STORAGE_KEY);
        return saved === null
            ? DEFAULT_SIDEBAR_WIDTH
            : clampSidebarWidth(Number(saved));
    } catch {
        // Private windows and blocked storage read as "nothing saved".
        return DEFAULT_SIDEBAR_WIDTH;
    }
}

let current: number | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function getSidebarWidth(): number {
    return (current ??= loadSidebarWidth());
}

/**
 * Use the width now. A drag passes `remember: false` until it ends, so
 * storage is written once rather than on every pointer move.
 */
export function setSidebarWidth(width: number, remember = true): void {
    const next = clampSidebarWidth(width);
    if (next !== current) {
        current = next;
        for (const listener of Array.from(listeners)) listener();
    }
    if (!remember) return;
    try {
        if (next === DEFAULT_SIDEBAR_WIDTH) {
            window.localStorage.removeItem(STORAGE_KEY);
        } else {
            window.localStorage.setItem(STORAGE_KEY, String(next));
        }
    } catch {
        // Still used for this page; it just will not survive a reload.
    }
}

/** The width to render with; the default on the server and before hydration. */
export function useSidebarWidth(): number {
    return useSyncExternalStore(
        subscribe,
        getSidebarWidth,
        () => DEFAULT_SIDEBAR_WIDTH,
    );
}

/** Forget the in-memory copy, so the next read comes from storage (tests). */
export function resetSidebarWidthCache(): void {
    current = null;
}
