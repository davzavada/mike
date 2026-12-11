import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { writeFakeCodex } from "./__tests__/fakeCodex";
import {
    CODEX_MODEL_OVERRIDES,
    chatgptSubscriptionEnabled,
    clearCodexConnection,
    clearCodexModelCatalog,
    codexConfigArgs,
    codexEnv,
    codexMaxConcurrency,
    codexModelCatalog,
    codexUserDir,
    readCodexConnection,
    writeCodexConnection,
} from "./config";

const USER = "3f0e2c1a-9b7d-4e55-8a11-0c2d4e6f8a90";

describe("Codex configuration", () => {
    let root: string;
    let dataDir: string;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "mike-codex-"));
        dataDir = path.join(root, "data");
        vi.stubEnv("CHATGPT_CODEX_DATA_DIR", dataDir);
        vi.stubEnv("CHATGPT_SUBSCRIPTION", "on");
        clearCodexModelCatalog();
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        fs.rmSync(root, { recursive: true, force: true });
    });

    it.each([
        ["on", true],
        ["TRUE", true],
        ["1", true],
        ["", false],
        ["off", false],
    ])("CHATGPT_SUBSCRIPTION=%j enables it: %s", (value, enabled) => {
        vi.stubEnv("CHATGPT_SUBSCRIPTION", value);
        expect(chatgptSubscriptionEnabled()).toBe(enabled);
    });

    it("gives each user a directory of their own under the data directory", () => {
        expect(codexUserDir(USER)).toBe(path.join(dataDir, USER));
        expect(codexUserDir(USER.toUpperCase())).toBe(path.join(dataDir, USER));
    });

    it.each(["../etc", "catalog", "", "not-a-uuid", `${USER}/..`])(
        "refuses %j as a user id",
        (userId) => {
            expect(() => codexUserDir(userId)).toThrow();
        },
    );

    it("builds the environment from scratch, without the deployment's keys", () => {
        vi.stubEnv("OPENAI_API_KEY", "sk-deployment");
        vi.stubEnv("DATABASE_URL", "postgres://secret");
        vi.stubEnv("CODEX_API_KEY", "sk-codex");
        vi.stubEnv("HTTPS_PROXY", "http://proxy:3128");
        const env = codexEnv("/data/codex/user");
        expect(env).toMatchObject({
            CODEX_HOME: "/data/codex/user",
            HOME: "/data/codex/user",
            HTTPS_PROXY: "http://proxy:3128",
        });
        expect(env).not.toHaveProperty("OPENAI_API_KEY");
        expect(env).not.toHaveProperty("DATABASE_URL");
        expect(env).not.toHaveProperty("CODEX_API_KEY");
    });

    it("bounds how many Codex processes run at once", () => {
        expect(codexMaxConcurrency()).toBe(3);
        vi.stubEnv("CHATGPT_CODEX_MAX_CONCURRENCY", "5");
        expect(codexMaxConcurrency()).toBe(5);
        vi.stubEnv("CHATGPT_CODEX_MAX_CONCURRENCY", "400");
        expect(codexMaxConcurrency()).toBe(16);
        vi.stubEnv("CHATGPT_CODEX_MAX_CONCURRENCY", "zero");
        expect(codexMaxConcurrency()).toBe(3);
    });

    it("writes settings as command-line overrides Codex reads as TOML", () => {
        expect(
            codexConfigArgs({
                forced_login_method: "chatgpt",
                "features.shell_tool": false,
                "mcp_servers.mike.tool_timeout_sec": 3600,
            }),
        ).toEqual([
            "-c",
            'forced_login_method="chatgpt"',
            "-c",
            "features.shell_tool=false",
            "-c",
            "mcp_servers.mike.tool_timeout_sec=3600",
        ]);
    });

    it("remembers a connection in a marker file of its own", () => {
        expect(readCodexConnection(USER)).toBeNull();
        writeCodexConnection(USER, { account: "person@example.com", plan: "plus" });
        expect(readCodexConnection(USER)).toEqual({
            account: "person@example.com",
            plan: "plus",
        });
        clearCodexConnection(USER);
        expect(readCodexConnection(USER)).toBeNull();
    });

    it("reports no connection while the feature is off", () => {
        writeCodexConnection(USER, { account: "person@example.com", plan: "plus" });
        vi.stubEnv("CHATGPT_SUBSCRIPTION", "");
        expect(readCodexConnection(USER)).toBeNull();
    });

    describe.skipIf(process.platform === "win32")("model catalog", () => {
        beforeEach(() => {
            vi.stubEnv("CHATGPT_CODEX_EXECUTABLE", writeFakeCodex(root));
        });

        it("lays the tool settings over every model Codex ships", async () => {
            const file = await codexModelCatalog();
            expect(file).toBe(path.join(dataDir, "catalog", "models.json"));
            const { models } = JSON.parse(fs.readFileSync(file, "utf8")) as {
                models: Array<Record<string, unknown>>;
            };
            expect(models.map((model) => model.slug)).toEqual(["gpt-a", "gpt-b"]);
            for (const model of models) {
                expect(model).toMatchObject(CODEX_MODEL_OVERRIDES);
            }
            // Everything else about a model stays as Codex has it.
            expect(models[0].context_window).toBe(1000);
        });

        it("writes the catalog once per process", async () => {
            const first = await codexModelCatalog();
            fs.rmSync(first);
            await codexModelCatalog();
            expect(fs.existsSync(first)).toBe(false);
            clearCodexModelCatalog();
            await codexModelCatalog();
            expect(fs.existsSync(first)).toBe(true);
        });

        it("asks again after a failure", async () => {
            vi.stubEnv("CHATGPT_CODEX_EXECUTABLE", path.join(root, "missing"));
            await expect(codexModelCatalog()).rejects.toThrow();
            vi.stubEnv("CHATGPT_CODEX_EXECUTABLE", writeFakeCodex(root));
            await expect(codexModelCatalog()).resolves.toContain("models.json");
        });
    });
});
