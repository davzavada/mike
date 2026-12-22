// user appearance preferences — implementation behind the module facade.
//
// The web app's appearance choices from Settings > Appearance: fonts, the
// sidebar's links and lists, and the interface language. They are kept per
// account so they follow the person to every browser. Like response style
// they have their own endpoint and one JSON column,
// user_profiles.ui_preferences, so the profile select cascade does not carry
// them.
//
// The web app owns the options and the defaults (a font, a sidebar entry, a
// language it no longer knows reads as its default), so this module checks
// only the shape and the size: a new option needs no backend change. Pinned
// project ids and the colours given to projects' icons are kept as plain
// tokens too: a project the person can no longer open is left out by the web
// app, not checked here.
import {
    failure,
    internalFailure,
    ok,
    type ServiceResult,
} from "../../lib/serviceResult";
import { type Db } from "./user.shared";

export type UiPreferences = {
    font?: { reading?: string; interface?: string };
    sidebar?: {
        nav?: string[];
        sections?: string[];
        hidden?: string[];
        recentProjects?: number;
        recentChats?: number;
        /** Ids of the projects pinned to the top of the Projects list. */
        pinnedProjects?: string[];
        /** The icon colour the person gave a project, by project id. */
        projectColors?: Record<string, string>;
    };
    language?: string;
    /** What saving in desktop Word does after a double click on a document. */
    wordSave?: string;
};
export type UiPreferenceField = keyof UiPreferences;

const COLUMN = "ui_preferences";
const MERGE_FUNCTION = "merge_user_ui_preferences";
const FIELDS: UiPreferenceField[] = ["font", "sidebar", "language", "wordSave"];
const MAX_TOKEN_LENGTH = 40;
const MAX_LIST_LENGTH = 30;
const MAX_COUNT = 50;
const MAX_MAP_ENTRIES = 200;

function errorCode(error: unknown): string {
    const code =
        error && typeof error === "object"
            ? (error as { code?: unknown }).code
            : undefined;
    return typeof code === "string" ? code : "";
}

/** The column or the merge function is not there yet: deployed before migrating. */
function isNotMigrated(error: unknown): boolean {
    const message =
        error && typeof error === "object"
            ? (error as { message?: unknown }).message
            : undefined;
    const text = typeof message === "string" ? message : "";
    const code = errorCode(error);
    return (
        ((code === "42703" || code === "PGRST204") && text.includes(COLUMN)) ||
        ((code === "PGRST202" || code === "42883") &&
            text.includes(MERGE_FUNCTION))
    );
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function isToken(value: unknown): value is string {
    return (
        typeof value === "string" &&
        value.length > 0 &&
        value.length <= MAX_TOKEN_LENGTH &&
        /^[a-z0-9-]+$/i.test(value)
    );
}

function isTokenList(value: unknown): value is string[] {
    return (
        Array.isArray(value) &&
        value.length <= MAX_LIST_LENGTH &&
        value.every(isToken)
    );
}

/** Tokens by token, such as a colour name by project id. */
function isTokenMap(value: unknown): value is Record<string, string> {
    if (!isRecord(value)) return false;
    const entries = Object.entries(value);
    return (
        entries.length <= MAX_MAP_ENTRIES &&
        entries.every(([key, entry]) => isToken(key) && isToken(entry))
    );
}

/** A list length the sidebar may show: a whole number from 1 to 50. */
function isSmallCount(value: unknown): value is number {
    return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 1 &&
        value <= MAX_COUNT
    );
}

/** The value of one field when its shape is right, else undefined. */
function readField(
    field: UiPreferenceField,
    value: unknown,
): UiPreferences[UiPreferenceField] | undefined {
    if (field === "language" || field === "wordSave")
        return isToken(value) ? value : undefined;
    if (!isRecord(value)) return undefined;
    if (field === "font") {
        const font: NonNullable<UiPreferences["font"]> = {};
        for (const key of ["reading", "interface"] as const) {
            if (value[key] === undefined) continue;
            if (!isToken(value[key])) return undefined;
            font[key] = value[key];
        }
        return font;
    }
    const sidebar: NonNullable<UiPreferences["sidebar"]> = {};
    for (const key of ["nav", "sections", "hidden", "pinnedProjects"] as const) {
        if (value[key] === undefined) continue;
        if (!isTokenList(value[key])) return undefined;
        sidebar[key] = value[key];
    }
    for (const key of ["recentProjects", "recentChats"] as const) {
        if (value[key] === undefined) continue;
        if (!isSmallCount(value[key])) return undefined;
        sidebar[key] = value[key];
    }
    if (value.projectColors !== undefined) {
        if (!isTokenMap(value.projectColors)) return undefined;
        sidebar.projectColors = value.projectColors;
    }
    return sidebar;
}

/** Reads a stored object, keeping only fields of the right shape. */
function toUiPreferences(stored: unknown): UiPreferences {
    const record = isRecord(stored) ? stored : {};
    const preferences: UiPreferences = {};
    for (const field of FIELDS) {
        const value = readField(field, record[field]);
        if (value !== undefined) {
            (preferences as Record<string, unknown>)[field] = value;
        }
    }
    return preferences;
}

export async function getUiPreferences(
    db: Db,
    userId: string,
): Promise<ServiceResult<UiPreferences>> {
    const { data, error } = await db
        .from("user_profiles")
        .select(COLUMN)
        .eq("user_id", userId)
        .maybeSingle();
    if (error) {
        // Not migrated yet: nothing is saved, so the browser's own choices
        // stand.
        if (isNotMigrated(error)) return ok({});
        return internalFailure(error);
    }
    return ok(
        toUiPreferences(
            (data as { ui_preferences?: unknown } | null)?.ui_preferences,
        ),
    );
}

/**
 * Accepts any non-empty subset of the fields. A field set to null returns to
 * the web app's default.
 */
export function validateUiPreferencesPayload(
    body: unknown,
):
    | { ok: true; patch: Record<string, unknown> }
    | { ok: false; detail: string } {
    if (!isRecord(body)) {
        return { ok: false, detail: "Expected a JSON object" };
    }
    const keys = Object.keys(body);
    const invalidField = keys.find(
        (key) => !(FIELDS as string[]).includes(key),
    );
    if (invalidField) {
        return {
            ok: false,
            detail: `Unsupported appearance field: ${invalidField}`,
        };
    }
    if (keys.length === 0) {
        return { ok: false, detail: "Expected at least one appearance field" };
    }
    const patch: Record<string, unknown> = {};
    for (const field of keys as UiPreferenceField[]) {
        if (body[field] === null) {
            patch[field] = null;
            continue;
        }
        const value = readField(field, body[field]);
        if (value === undefined) {
            return { ok: false, detail: `${field} is not valid` };
        }
        patch[field] = value;
    }
    return { ok: true, patch };
}

export async function saveUiPreferences(
    db: Db,
    userId: string,
    patch: Record<string, unknown>,
): Promise<ServiceResult<UiPreferences>> {
    const { data, error } = await db.rpc(MERGE_FUNCTION, {
        p_user_id: userId,
        p_patch: patch,
    });
    if (error) {
        if (isNotMigrated(error)) {
            return failure(
                "unavailable",
                "Appearance settings cannot be saved to your account yet.",
            );
        }
        return internalFailure(error);
    }
    // The function returns null when no profile row matched.
    if (data === null || data === undefined) {
        return failure("not_found", "Profile not found");
    }
    return ok(toUiPreferences(data));
}
