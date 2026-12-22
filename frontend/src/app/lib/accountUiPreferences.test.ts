import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
    get: vi.fn(),
    update: vi.fn(),
}));
vi.mock("@/app/lib/mikeApi", () => ({
    getAccountUiPreferences: api.get,
    updateAccountUiPreferences: api.update,
}));
vi.mock("@/app/lib/i18n/interfaceLanguage", async (importOriginal) => {
    const actual =
        await importOriginal<typeof import("@/app/lib/i18n/interfaceLanguage")>();
    // The real store, without loading a dictionary or translating the page.
    let current: string | null = null;
    const listeners = new Set<() => void>();
    return {
        ...actual,
        getInterfaceLanguage: () => current ?? "en",
        saveInterfaceLanguage: (language: string) => {
            current = language;
            for (const listener of listeners) listener();
        },
        subscribeInterfaceLanguage: (listener: () => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
});

import {
    fontFromAccount,
    startAccountUiPreferencesSync,
} from "./accountUiPreferences";
import {
    DEFAULT_FONT_PREFERENCE,
    getFontPreference,
    resetFontPreferenceCache,
    saveFontPreference,
} from "./fontPreference";
import {
    DEFAULT_SIDEBAR_PREFERENCE,
    getSidebarPreference,
    resetSidebarPreferenceCache,
    saveSidebarPreference,
    withSidebarItemVisible,
} from "./sidebarPreference";
import {
    getInterfaceLanguage,
    saveInterfaceLanguage,
} from "./i18n/interfaceLanguage";
import {
    getWordSavePreference,
    resetWordSavePreference,
    saveWordSavePreference,
} from "./wordSavePreference";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("account appearance preferences", () => {
    let stop: (() => void) | null = null;

    beforeEach(() => {
        vi.clearAllMocks();
        window.localStorage.clear();
        resetFontPreferenceCache();
        resetSidebarPreferenceCache();
        saveInterfaceLanguage("en");
        api.update.mockResolvedValue({});
    });
    afterEach(() => {
        stop?.();
        stop = null;
        vi.useRealTimers();
    });

    it("shows the account's choices and does not echo them back", async () => {
        api.get.mockResolvedValue({
            font: { reading: "garamond" },
            sidebar: { hidden: ["ide"] },
            language: "cs",
        });
        stop = startAccountUiPreferencesSync("u1");
        await flush();
        expect(getFontPreference()).toEqual({
            ...DEFAULT_FONT_PREFERENCE,
            reading: "garamond",
        });
        expect(getSidebarPreference().hidden).toEqual(["ide"]);
        expect(getInterfaceLanguage()).toBe("cs");
        expect(api.update).not.toHaveBeenCalled();
    });

    it("moves this browser's earlier choices to an account without them", async () => {
        saveSidebarPreference(
            withSidebarItemVisible(DEFAULT_SIDEBAR_PREFERENCE, "ide", false),
        );
        api.get.mockResolvedValue({ language: "cs" });
        stop = startAccountUiPreferencesSync("u1");
        await flush();
        expect(api.update).toHaveBeenCalledTimes(1);
        expect(api.update).toHaveBeenCalledWith({
            sidebar: { ...DEFAULT_SIDEBAR_PREFERENCE, hidden: ["ide"] },
        });
    });

    it("does not copy another person's cached choices into this account", async () => {
        window.localStorage.setItem("mike.uiPreferencesOwner", "someone-else");
        saveFontPreference({ ...DEFAULT_FONT_PREFERENCE, reading: "garamond" });
        api.get.mockResolvedValue({});
        stop = startAccountUiPreferencesSync("u1");
        await flush();
        expect(api.update).not.toHaveBeenCalled();
    });

    it("keeps what a double click on a Word document does with the account", async () => {
        resetWordSavePreference();
        api.get.mockResolvedValue({ wordSave: "new-version" });
        stop = startAccountUiPreferencesSync("u1");
        await flush();
        expect(getWordSavePreference()).toBe("new-version");
        expect(api.update).not.toHaveBeenCalled();
        vi.useFakeTimers();
        saveWordSavePreference("same-version");
        vi.advanceTimersByTime(500);
        expect(api.update).toHaveBeenCalledWith({ wordSave: "same-version" });
    });

    it("saves a later change to the account", async () => {
        api.get.mockResolvedValue({});
        stop = startAccountUiPreferencesSync("u1");
        await flush();
        vi.useFakeTimers();
        saveInterfaceLanguage("cs");
        vi.advanceTimersByTime(500);
        expect(api.update).toHaveBeenCalledWith({ language: "cs" });
    });

    it("reads unknown values as the defaults", () => {
        expect(fontFromAccount({ reading: "comic-sans" })).toEqual(
            DEFAULT_FONT_PREFERENCE,
        );
        expect(fontFromAccount("x")).toBeNull();
    });
});
