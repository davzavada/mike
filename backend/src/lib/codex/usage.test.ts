import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeCodexStarts, writeFakeCodex } from "./__tests__/fakeCodex";
import { codexUserDir, writeCodexConnection } from "./config";
import {
    clearChatGptSubscriptionUsageCache,
    getChatGptSubscriptionUsage,
    usageWindows,
} from "./usage";

const USER = "3f0e2c1a-9b7d-4e55-8a11-0c2d4e6f8a90";

describe("ChatGPT plan usage", () => {
    let root: string;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "mike-codex-usage-"));
        vi.stubEnv("CHATGPT_CODEX_DATA_DIR", path.join(root, "data"));
        vi.stubEnv("CHATGPT_SUBSCRIPTION", "on");
        clearChatGptSubscriptionUsageCache();
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        fs.rmSync(root, { recursive: true, force: true });
    });

    it("reads the session and the week from Codex's two windows", () => {
        expect(
            usageWindows({
                rateLimits: {
                    primary: {
                        usedPercent: 12.5,
                        windowDurationMins: 300,
                        resetsAt: 1_800_000_000,
                    },
                    secondary: {
                        usedPercent: 140,
                        windowDurationMins: 10_080,
                        resetsAt: null,
                    },
                },
            }),
        ).toEqual([
            {
                kind: "session",
                minutes: 300,
                usedPercent: 12.5,
                resetsAt: "2027-01-15T08:00:00.000Z",
            },
            { kind: "week", minutes: 10_080, usedPercent: 100, resetsAt: null },
        ]);
    });

    it("goes by the window's length, not by its place", () => {
        // A plan with no session limit reports its week first.
        expect(
            usageWindows({
                rateLimits: {
                    primary: { usedPercent: 3, windowDurationMins: 10_080 },
                    secondary: null,
                },
            }),
        ).toEqual([
            { kind: "week", minutes: 10_080, usedPercent: 3, resetsAt: null },
        ]);
    });

    it("reports nothing when OpenAI reports nothing", () => {
        expect(usageWindows({})).toEqual([]);
        expect(usageWindows({ rateLimits: null })).toEqual([]);
        expect(
            usageWindows({ rateLimits: { primary: { usedPercent: "many" } } }),
        ).toEqual([]);
    });

    it("is unavailable while the feature is off, and for nobody connected", async () => {
        expect(await getChatGptSubscriptionUsage(USER)).toEqual({
            ok: false,
            kind: "not_connected",
        });
        vi.stubEnv("CHATGPT_SUBSCRIPTION", "");
        expect(await getChatGptSubscriptionUsage(USER)).toEqual({
            ok: false,
            kind: "unavailable",
        });
    });

    it("asks Codex once for requests that come close together", async () => {
        writeCodexConnection(USER, { account: "person@example.com", plan: "plus" });
        const ask = vi.fn().mockResolvedValue({
            rateLimits: { primary: { usedPercent: 50, windowDurationMins: 300 } },
        });
        const [first, second] = await Promise.all([
            getChatGptSubscriptionUsage(USER, ask),
            getChatGptSubscriptionUsage(USER, ask),
        ]);
        expect(ask).toHaveBeenCalledTimes(1);
        expect(ask).toHaveBeenCalledWith(codexUserDir(USER));
        expect(first).toMatchObject({
            ok: true,
            usage: { windows: [{ kind: "session", usedPercent: 50 }] },
        });
        expect(second).toEqual(first);
    });

    it("asks again after a failure", async () => {
        writeCodexConnection(USER, { account: "person@example.com", plan: "plus" });
        const ask = vi
            .fn()
            .mockRejectedValueOnce(new Error("Codex exited."))
            .mockResolvedValue({ rateLimits: null });
        expect(await getChatGptSubscriptionUsage(USER, ask)).toEqual({
            ok: false,
            kind: "error",
        });
        expect(await getChatGptSubscriptionUsage(USER, ask)).toMatchObject({
            ok: true,
            usage: { windows: [] },
        });
    });

    it.skipIf(process.platform === "win32")(
        "reads the figures through Codex's app server",
        async () => {
            vi.stubEnv("CHATGPT_CODEX_EXECUTABLE", writeFakeCodex(root));
            vi.stubEnv("OPENAI_API_KEY", "sk-deployment");
            writeCodexConnection(USER, { account: "person@example.com", plan: "plus" });
            fs.writeFileSync(path.join(codexUserDir(USER), "fake-credentials"), "{}");

            expect(await getChatGptSubscriptionUsage(USER)).toMatchObject({
                ok: true,
                usage: {
                    windows: [
                        { kind: "session", minutes: 300, usedPercent: 12.5 },
                        { kind: "week", minutes: 10_080, usedPercent: 40 },
                    ],
                },
            });
            expect(fakeCodexStarts(codexUserDir(USER))[0].openaiKey).toBeNull();
        },
    );
});
