/**
 * The sign-in flow against a stand-in for the Codex binary
 * (__tests__/fakeCodex.ts): no OpenAI, no real Codex process.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    FAKE_LOGIN_CODE,
    FAKE_LOGIN_URL,
    fakeCodexStarts,
    writeFakeCodex,
} from "./__tests__/fakeCodex";
import {
    cancelChatGptSubscriptionLogin,
    disconnectChatGptSubscription,
    getChatGptSubscriptionStatus,
    resetChatGptSubscriptionLogins,
    startChatGptSubscriptionLogin,
    type ChatGptSubscriptionStatus,
} from "./auth";
import { codexUserDir, readCodexConnection, writeCodexConnection } from "./config";

const USER = "3f0e2c1a-9b7d-4e55-8a11-0c2d4e6f8a90";
const OTHER = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

/** Ask for the status, as the settings card does, until it changes. */
async function statusWhen(
    userId: string,
    done: (status: ChatGptSubscriptionStatus) => boolean,
): Promise<ChatGptSubscriptionStatus> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
        const status = await getChatGptSubscriptionStatus(userId, {
            refresh: true,
        });
        if (done(status)) return status;
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("The sign-in did not finish.");
}

describe.skipIf(process.platform === "win32")("ChatGPT subscription sign-in", () => {
    let root: string;
    const drop = (userId: string, name: string) =>
        fs.writeFileSync(path.join(codexUserDir(userId), name), "");

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "mike-codex-auth-"));
        vi.stubEnv("CHATGPT_CODEX_EXECUTABLE", writeFakeCodex(root));
        vi.stubEnv("CHATGPT_CODEX_DATA_DIR", path.join(root, "data"));
        vi.stubEnv("CHATGPT_SUBSCRIPTION", "on");
        vi.stubEnv("OPENAI_API_KEY", "sk-deployment");
        vi.stubEnv("DATABASE_URL", "postgres://secret");
    });

    afterEach(() => {
        resetChatGptSubscriptionLogins();
        vi.unstubAllEnvs();
        fs.rmSync(root, { recursive: true, force: true });
    });

    it("is unavailable until the deployment enables it", async () => {
        vi.stubEnv("CHATGPT_SUBSCRIPTION", "");
        expect(await getChatGptSubscriptionStatus(USER)).toMatchObject({
            available: false,
            connected: false,
        });
        expect(await startChatGptSubscriptionLogin(USER)).toMatchObject({
            ok: false,
            kind: "unavailable",
        });
        expect(await disconnectChatGptSubscription(USER)).toMatchObject({
            ok: false,
            kind: "unavailable",
        });
    });

    it("starts no process for somebody who never began a sign-in", async () => {
        expect(
            await getChatGptSubscriptionStatus(USER, { refresh: true }),
        ).toMatchObject({ available: true, connected: false, loginUrl: null });
        expect(fs.existsSync(codexUserDir(USER))).toBe(false);
    });

    it("connects once the code is entered at OpenAI", async () => {
        const started = await startChatGptSubscriptionLogin(USER);
        expect(started).toMatchObject({
            ok: true,
            status: {
                connected: false,
                loginUrl: FAKE_LOGIN_URL,
                loginCode: FAKE_LOGIN_CODE,
            },
        });
        // Asking again while it waits starts no second Codex.
        expect(
            await getChatGptSubscriptionStatus(USER, { refresh: true }),
        ).toMatchObject({ connected: false, loginCode: FAKE_LOGIN_CODE });
        expect(fakeCodexStarts(codexUserDir(USER))).toHaveLength(1);

        drop(USER, "fake-approve");
        const status = await statusWhen(USER, (next) => next.connected);
        expect(status).toEqual({
            available: true,
            connected: true,
            account: "person@example.com",
            plan: "plus",
            loginUrl: null,
            loginCode: null,
            loginFailed: false,
        });
        expect(readCodexConnection(USER)).toEqual({
            account: "person@example.com",
            plan: "plus",
        });
        // Nobody else is connected by it.
        expect(readCodexConnection(OTHER)).toBeNull();
    });

    it("runs Codex without the deployment's keys, for a ChatGPT sign-in only", async () => {
        await startChatGptSubscriptionLogin(USER);
        const [start] = fakeCodexStarts(codexUserDir(USER));
        expect(start.openaiKey).toBeNull();
        expect(start.databaseUrl).toBeNull();
        expect(start.args).toContain('forced_login_method="chatgpt"');
        expect(start.args).toContain('cli_auth_credentials_store="file"');
    });

    it("says so when the sign-in is refused", async () => {
        await startChatGptSubscriptionLogin(USER);
        drop(USER, "fake-deny");
        const status = await statusWhen(USER, (next) => next.loginFailed);
        expect(status).toMatchObject({
            connected: false,
            loginUrl: null,
            loginFailed: true,
        });
        // A new sign-in starts clean.
        const again = await startChatGptSubscriptionLogin(USER);
        expect(again).toMatchObject({
            ok: true,
            status: { loginFailed: false, loginCode: FAKE_LOGIN_CODE },
        });
    });

    it("explains a refusal to hand out a code", async () => {
        fs.mkdirSync(codexUserDir(USER), { recursive: true });
        drop(USER, "fake-no-device-code");
        const result = await startChatGptSubscriptionLogin(USER);
        expect(result).toMatchObject({ ok: false, kind: "error" });
        expect(result.ok ? "" : result.detail).toMatch(/security settings/);
        expect(
            await getChatGptSubscriptionStatus(USER),
        ).toMatchObject({ loginUrl: null });
    });

    it("gives up a waiting sign-in on request", async () => {
        await startChatGptSubscriptionLogin(USER);
        expect(await cancelChatGptSubscriptionLogin(USER)).toMatchObject({
            ok: true,
            status: { loginUrl: null, loginCode: null, loginFailed: false },
        });
        await vi.waitFor(() =>
            expect(
                fs.existsSync(path.join(codexUserDir(USER), "fake-cancelled")),
            ).toBe(true),
        );
    });

    it("signs Codex out and forgets the connection", async () => {
        await startChatGptSubscriptionLogin(USER);
        drop(USER, "fake-approve");
        await statusWhen(USER, (next) => next.connected);

        expect(await disconnectChatGptSubscription(USER)).toMatchObject({
            ok: true,
            status: { connected: false, account: null },
        });
        expect(readCodexConnection(USER)).toBeNull();
        expect(
            fs.existsSync(path.join(codexUserDir(USER), "fake-credentials")),
        ).toBe(false);
    });

    it("keeps the connection when Codex could not be signed out", async () => {
        await startChatGptSubscriptionLogin(USER);
        drop(USER, "fake-approve");
        await statusWhen(USER, (next) => next.connected);
        drop(USER, "fake-logout-fails");

        expect(await disconnectChatGptSubscription(USER)).toMatchObject({
            ok: false,
            kind: "error",
        });
        expect(readCodexConnection(USER)).not.toBeNull();
    });

    it("forgets a connection Codex no longer has", async () => {
        writeCodexConnection(USER, { account: "person@example.com", plan: "plus" });
        expect(
            await getChatGptSubscriptionStatus(USER, { refresh: true }),
        ).toMatchObject({ connected: false });
        expect(readCodexConnection(USER)).toBeNull();
    });

    it("does not count an API-key sign-in as a subscription", async () => {
        fs.mkdirSync(codexUserDir(USER), { recursive: true });
        drop(USER, "fake-credentials");
        drop(USER, "fake-api-key");
        writeCodexConnection(USER, { account: null, plan: null });
        expect(
            await getChatGptSubscriptionStatus(USER, { refresh: true }),
        ).toMatchObject({ connected: false });
    });

    it("keeps what it knows when Codex cannot be asked", async () => {
        writeCodexConnection(USER, { account: "person@example.com", plan: "plus" });
        vi.stubEnv("CHATGPT_CODEX_EXECUTABLE", path.join(root, "missing"));
        expect(
            await getChatGptSubscriptionStatus(USER, { refresh: true }),
        ).toMatchObject({ connected: true, account: "person@example.com" });
    });
});
