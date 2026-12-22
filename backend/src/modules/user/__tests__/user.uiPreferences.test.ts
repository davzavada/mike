import { describe, expect, it, vi } from "vitest";
import {
    getUiPreferences,
    saveUiPreferences,
    validateUiPreferencesPayload,
} from "../user.uiPreferences";

/** A client whose profile read and merge function both resolve to `result`. */
function db(result: { data: unknown; error: unknown }) {
    const chain: Record<string, unknown> = {};
    for (const method of ["from", "select", "eq"]) {
        chain[method] = vi.fn(() => chain);
    }
    chain.maybeSingle = vi.fn(async () => result);
    chain.rpc = vi.fn(async () => result);
    return chain as never;
}

const rpcOf = (client: unknown) =>
    (client as { rpc: ReturnType<typeof vi.fn> }).rpc;

describe("validateUiPreferencesPayload", () => {
    it("accepts fonts, a sidebar layout and a language", () => {
        expect(
            validateUiPreferencesPayload({
                font: { reading: "garamond", interface: "default" },
                sidebar: {
                    nav: ["projects", "assistant"],
                    sections: ["history", "recent-projects"],
                    hidden: ["ide"],
                    recentProjects: 5,
                    recentChats: 3,
                },
                language: "cs",
                wordSave: "new-version",
            }),
        ).toEqual({
            ok: true,
            patch: {
                font: { reading: "garamond", interface: "default" },
                sidebar: {
                    nav: ["projects", "assistant"],
                    sections: ["history", "recent-projects"],
                    hidden: ["ide"],
                    recentProjects: 5,
                    recentChats: 3,
                },
                language: "cs",
                wordSave: "new-version",
            },
        });
    });

    it("passes null through, to return a field to its default", () => {
        expect(validateUiPreferencesPayload({ sidebar: null })).toEqual({
            ok: true,
            patch: { sidebar: null },
        });
    });

    it("rejects unknown fields, empty bodies and malformed values", () => {
        expect(validateUiPreferencesPayload({ theme: "x" }).ok).toBe(false);
        expect(validateUiPreferencesPayload({}).ok).toBe(false);
        expect(validateUiPreferencesPayload([]).ok).toBe(false);
        expect(validateUiPreferencesPayload({ language: 3 }).ok).toBe(false);
        expect(
            validateUiPreferencesPayload({ language: "<script>" }).ok,
        ).toBe(false);
        expect(
            validateUiPreferencesPayload({ font: { reading: ["x"] } }).ok,
        ).toBe(false);
        expect(
            validateUiPreferencesPayload({
                sidebar: { nav: Array.from({ length: 31 }, () => "a") },
            }).ok,
        ).toBe(false);
        for (const recentChats of [0, 51, 2.5, "5"]) {
            expect(
                validateUiPreferencesPayload({ sidebar: { recentChats } }).ok,
            ).toBe(false);
        }
    });
    it("keeps pinned project ids as a bounded list of ids", () => {
        const pinnedProjects = [
            "0b9f8e52-3c1d-4a8e-9f00-6d2c1b7a5e41",
            "5d7c2a10-8e4b-4f1a-b2c3-9a8b7c6d5e4f",
        ];
        expect(
            validateUiPreferencesPayload({ sidebar: { pinnedProjects } }),
        ).toEqual({ ok: true, patch: { sidebar: { pinnedProjects } } });
        expect(
            validateUiPreferencesPayload({
                sidebar: { pinnedProjects: [] },
            }),
        ).toEqual({ ok: true, patch: { sidebar: { pinnedProjects: [] } } });
        for (const bad of [
            "0b9f8e52-3c1d-4a8e-9f00-6d2c1b7a5e41",
            ["../projects"],
            ["a".repeat(41)],
            [""],
            [42],
            Array.from({ length: 31 }, (_, index) => `p${index}`),
        ]) {
            expect(
                validateUiPreferencesPayload({
                    sidebar: { pinnedProjects: bad },
                }).ok,
            ).toBe(false);
        }
    });
    it("keeps project icon colours as a bounded map of tokens", () => {
        const projectColors = {
            "0b9f8e52-3c1d-4a8e-9f00-6d2c1b7a5e41": "green",
            "5d7c2a10-8e4b-4f1a-b2c3-9a8b7c6d5e4f": "blue",
        };
        expect(
            validateUiPreferencesPayload({ sidebar: { projectColors } }),
        ).toEqual({ ok: true, patch: { sidebar: { projectColors } } });
        expect(
            validateUiPreferencesPayload({ sidebar: { projectColors: {} } }),
        ).toEqual({ ok: true, patch: { sidebar: { projectColors: {} } } });
        for (const bad of [
            ["green"],
            "green",
            { "../projects": "green" },
            { p1: "#00ff00" },
            { p1: 7 },
            { p1: "a".repeat(41) },
            Object.fromEntries(
                Array.from({ length: 201 }, (_, index) => [`p${index}`, "red"]),
            ),
        ]) {
            expect(
                validateUiPreferencesPayload({
                    sidebar: { projectColors: bad },
                }).ok,
            ).toBe(false);
        }
    });
});

describe("getUiPreferences", () => {
    it("keeps only well-formed stored fields", async () => {
        const result = await getUiPreferences(
            db({
                data: {
                    ui_preferences: {
                        language: "cs",
                        font: "broken",
                        sidebar: { hidden: ["ide"] },
                        extra: true,
                    },
                },
                error: null,
            }),
            "u1",
        );
        expect(result).toEqual({
            ok: true,
            data: { language: "cs", sidebar: { hidden: ["ide"] } },
        });
    });

    it("reads as nothing saved before the migration", async () => {
        const result = await getUiPreferences(
            db({
                data: null,
                error: {
                    code: "42703",
                    message: "column user_profiles.ui_preferences does not exist",
                },
            }),
            "u1",
        );
        expect(result).toEqual({ ok: true, data: {} });
    });
});

describe("saveUiPreferences", () => {
    it("merges the patch in the database and returns the result", async () => {
        const client = db({ data: { language: "cs" }, error: null });
        const result = await saveUiPreferences(client, "u1", {
            language: "cs",
        });
        expect(rpcOf(client)).toHaveBeenCalledWith(
            "merge_user_ui_preferences",
            { p_user_id: "u1", p_patch: { language: "cs" } },
        );
        expect(result).toEqual({ ok: true, data: { language: "cs" } });
    });

    it("says when the profile is missing or the database is not migrated", async () => {
        expect(
            (await saveUiPreferences(db({ data: null, error: null }), "u1", {
                language: "cs",
            })).ok,
        ).toBe(false);
        const notMigrated = await saveUiPreferences(
            db({
                data: null,
                error: {
                    code: "PGRST202",
                    message:
                        "Could not find the function public.merge_user_ui_preferences(p_patch, p_user_id)",
                },
            }),
            "u1",
            { language: "cs" },
        );
        expect(notMigrated).toMatchObject({
            ok: false,
            kind: "unavailable",
        });
    });
});
