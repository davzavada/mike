import type { Chat, Document } from "@/app/components/shared/types";

/** How many files the project home lists under "Recent files". */
export const PROJECT_HOME_RECENT_FILES = 12;

const DAY_MS = 24 * 60 * 60 * 1000;

function time(iso: string | null | undefined): number {
    const value = iso ? Date.parse(iso) : NaN;
    return Number.isNaN(value) ? 0 : value;
}

/** A document's latest activity: its last update, else its upload. */
export function documentActivity(document: Document): number {
    return Math.max(time(document.updated_at), time(document.created_at));
}

/** The project's most recently changed files, newest first. */
export function recentDocuments(
    documents: readonly Document[],
    limit = PROJECT_HOME_RECENT_FILES,
): Document[] {
    return [...documents]
        .sort((a, b) => documentActivity(b) - documentActivity(a))
        .slice(0, limit);
}

export type ChatAgeGroup = {
    id: "today" | "week" | "older";
    label: "Today" | "Previous 7 days" | "Older";
    chats: Chat[];
};

/**
 * Chats grouped by their latest activity relative to `now`: today (since
 * local midnight), the previous seven days, and older. Empty groups are
 * left out; each group lists its newest chat first.
 */
export function groupChatsByAge(
    chats: readonly Chat[],
    now: Date = new Date(),
): ChatAgeGroup[] {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    const today = midnight.getTime();
    const weekAgo = today - 7 * DAY_MS;
    const groups: ChatAgeGroup[] = [
        { id: "today", label: "Today", chats: [] },
        { id: "week", label: "Previous 7 days", chats: [] },
        { id: "older", label: "Older", chats: [] },
    ];
    const activity = (chat: Chat) =>
        Math.max(time(chat.updated_at), time(chat.created_at));
    for (const chat of [...chats].sort((a, b) => activity(b) - activity(a))) {
        const at = activity(chat);
        groups[at >= today ? 0 : at >= weekAgo ? 1 : 2].chats.push(chat);
    }
    return groups.filter((group) => group.chats.length > 0);
}
