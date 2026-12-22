// What a double click on a Word document does with the changes saved in Word:
// write them into the version that was opened, or start a new one. Kept in
// this browser and, once signed in, with the account
// (lib/accountUiPreferences.ts).
import type { WordEditMode } from "@/app/lib/mikeApi";

export const WORD_SAVE_OPTIONS = [
    {
        value: "same-version",
        label: "Save into the same version",
        description:
            "A double click opens the document in Word. What you save there replaces the current version.",
    },
    {
        value: "new-version",
        label: "Create a new version",
        description:
            "A double click opens the document in Word. What you save there becomes a new version, and the current one stays.",
    },
] as const;

export type WordSavePreference = (typeof WORD_SAVE_OPTIONS)[number]["value"];

export const DEFAULT_WORD_SAVE_PREFERENCE: WordSavePreference = "same-version";

export const WORD_EDIT_MODES: Record<WordSavePreference, WordEditMode> = {
    "same-version": "same_version",
    "new-version": "new_version",
};

const STORAGE_KEY = "mike.wordSave";

export function isWordSavePreference(value: unknown): value is WordSavePreference {
    return WORD_SAVE_OPTIONS.some((option) => option.value === value);
}

function load(): WordSavePreference {
    try {
        const saved = window.localStorage.getItem(STORAGE_KEY);
        return isWordSavePreference(saved) ? saved : DEFAULT_WORD_SAVE_PREFERENCE;
    } catch {
        // Private windows and blocked storage read as "nothing saved".
        return DEFAULT_WORD_SAVE_PREFERENCE;
    }
}

let current: WordSavePreference | null = null;
const listeners = new Set<() => void>();

export function subscribeWordSavePreference(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function getWordSavePreference(): WordSavePreference {
    return (current ??= load());
}

export function saveWordSavePreference(preference: WordSavePreference): void {
    current = preference;
    try {
        window.localStorage.setItem(STORAGE_KEY, preference);
    } catch {
        // Still used on this page; it just will not survive a reload.
    }
    for (const listener of listeners) listener();
}

/** Forget the in-memory copy (tests). */
export function resetWordSavePreference(): void {
    current = null;
}
