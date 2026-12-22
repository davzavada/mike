// Keeps the appearance choices (Settings → Appearance: fonts, sidebar,
// interface language) and what a double click on a Word document does
// (Settings → Personalisation) with the account, so they follow the person to every
// browser. Each choice still lives in its own store, cached in this browser's
// localStorage so the page paints with it before anything loads; this module
// brings the stores in step with the account once signed in, and saves every
// later change back to it.
import {
    getAccountUiPreferences,
    updateAccountUiPreferences,
    type AccountUiPreferences,
} from "@/app/lib/mikeApi";
import {
    DEFAULT_FONT_PREFERENCE,
    INTERFACE_FONT_OPTIONS,
    READING_FONT_OPTIONS,
    getFontPreference,
    saveFontPreference,
    subscribeFontPreference,
    type FontPreference,
} from "@/app/lib/fontPreference";
import {
    DEFAULT_SIDEBAR_PREFERENCE,
    getSidebarPreference,
    normaliseSidebarPreference,
    saveSidebarPreference,
    subscribeSidebarPreference,
} from "@/app/lib/sidebarPreference";
import {
    DEFAULT_INTERFACE_LANGUAGE,
    INTERFACE_LANGUAGE_OPTIONS,
    getInterfaceLanguage,
    saveInterfaceLanguage,
    subscribeInterfaceLanguage,
    type InterfaceLanguage,
} from "@/app/lib/i18n/interfaceLanguage";

import {
    DEFAULT_WORD_SAVE_PREFERENCE,
    getWordSavePreference,
    isWordSavePreference,
    saveWordSavePreference,
    subscribeWordSavePreference,
} from "@/app/lib/wordSavePreference";

type Field = keyof AccountUiPreferences;
const FIELDS: Field[] = ["font", "sidebar", "language", "wordSave"];
const SAVE_DELAY_MS = 400;
// Whose choices this browser's cache holds, so one person's choices are not
// copied into another account that signs in here.
const OWNER_KEY = "mike.uiPreferencesOwner";

function oneOf<T extends string>(
    options: readonly { value: T }[],
    value: unknown,
): T | undefined {
    return options.find((option) => option.value === value)?.value;
}

export function fontFromAccount(value: unknown): FontPreference | null {
    if (!value || typeof value !== "object") return null;
    const saved = value as Record<string, unknown>;
    return {
        reading:
            oneOf(READING_FONT_OPTIONS, saved.reading) ??
            DEFAULT_FONT_PREFERENCE.reading,
        interface:
            oneOf(INTERFACE_FONT_OPTIONS, saved.interface) ??
            DEFAULT_FONT_PREFERENCE.interface,
    };
}

export function languageFromAccount(value: unknown): InterfaceLanguage | null {
    return oneOf(INTERFACE_LANGUAGE_OPTIONS, value) ?? null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function current(field: Field) {
    if (field === "font") return getFontPreference();
    if (field === "sidebar") return getSidebarPreference();
    if (field === "wordSave") return getWordSavePreference();
    return getInterfaceLanguage();
}

function isDefault(field: Field): boolean {
    if (field === "font") return same(getFontPreference(), DEFAULT_FONT_PREFERENCE);
    if (field === "sidebar") {
        return same(getSidebarPreference(), DEFAULT_SIDEBAR_PREFERENCE);
    }
    if (field === "wordSave") {
        return getWordSavePreference() === DEFAULT_WORD_SAVE_PREFERENCE;
    }
    return getInterfaceLanguage() === DEFAULT_INTERFACE_LANGUAGE;
}

/** Show the account's value for `field`, unless it is already shown. */
function apply(field: Field, saved: AccountUiPreferences): void {
    if (field === "font") {
        const font = fontFromAccount(saved.font);
        if (font && !same(font, getFontPreference())) saveFontPreference(font);
    } else if (field === "sidebar") {
        if (!saved.sidebar) return;
        const sidebar = normaliseSidebarPreference(saved.sidebar);
        if (!same(sidebar, getSidebarPreference())) saveSidebarPreference(sidebar);
    } else if (field === "wordSave") {
        if (
            isWordSavePreference(saved.wordSave) &&
            saved.wordSave !== getWordSavePreference()
        ) {
            saveWordSavePreference(saved.wordSave);
        }
    } else {
        const language = languageFromAccount(saved.language);
        if (language && language !== getInterfaceLanguage()) {
            saveInterfaceLanguage(language);
        }
    }
}

function readOwner(): string | null {
    try {
        return window.localStorage.getItem(OWNER_KEY);
    } catch {
        return null;
    }
}

function writeOwner(userId: string): void {
    try {
        window.localStorage.setItem(OWNER_KEY, userId);
    } catch {
        // Blocked storage: nothing is cached to mix up.
    }
}

/**
 * Start keeping the appearance choices in step with `userId`'s account.
 * Returns the function that stops it (sign-out, another account).
 */
export function startAccountUiPreferencesSync(userId: string): () => void {
    let stopped = false;
    let applying = false;
    let loaded = false;
    // Choices changed before the account's arrived: the newer choice wins.
    const changedEarly = new Set<Field>();
    const timers = new Map<Field, ReturnType<typeof setTimeout>>();
    const controller = new AbortController();

    const send = (fields: Field[]) => {
        if (stopped || fields.length === 0) return;
        const update: AccountUiPreferences = {};
        for (const field of fields) {
            (update as Record<Field, unknown>)[field] = current(field);
        }
        void updateAccountUiPreferences(update).catch(() => {
            // Still shown and cached here; the next change tries again.
        });
    };

    const changed = (field: Field) => {
        if (applying || stopped) return;
        if (!loaded) {
            changedEarly.add(field);
            return;
        }
        clearTimeout(timers.get(field));
        timers.set(
            field,
            setTimeout(() => {
                timers.delete(field);
                send([field]);
            }, SAVE_DELAY_MS),
        );
    };

    const unsubscribe = [
        subscribeFontPreference(() => changed("font")),
        subscribeSidebarPreference(() => changed("sidebar")),
        subscribeInterfaceLanguage(() => changed("language")),
        subscribeWordSavePreference(() => changed("wordSave")),
    ];

    const cacheIsMine = readOwner() === userId || readOwner() === null;
    void getAccountUiPreferences(controller.signal).then(
        (saved) => {
            if (stopped) return;
            applying = true;
            try {
                for (const field of FIELDS) {
                    if (!changedEarly.has(field)) apply(field, saved);
                }
            } finally {
                applying = false;
            }
            loaded = true;
            writeOwner(userId);
            // What the account lacks and this browser has chosen (choices
            // made before they were kept with the account) moves to it.
            send(
                FIELDS.filter(
                    (field) =>
                        changedEarly.has(field) ||
                        (cacheIsMine &&
                            saved[field] === undefined &&
                            !isDefault(field)),
                ),
            );
        },
        () => {
            // Offline or refused: keep this browser's choices, and save
            // later changes as usual.
            if (!stopped) loaded = true;
        },
    );

    return () => {
        stopped = true;
        controller.abort();
        for (const timer of timers.values()) clearTimeout(timer);
        for (const stop of unsubscribe) stop();
    };
}
