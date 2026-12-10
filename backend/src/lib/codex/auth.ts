// Connecting and disconnecting a user's ChatGPT subscription.
//
// Sign-in is Codex's own device-code flow: Mike asks Codex, running in the
// user's home directory, to start one, and shows the user the link and the
// one-time code Codex answers with. The user enters the code at OpenAI; Codex
// notices, fetches its credentials and stores them itself. Mike sees neither
// the password nor the credentials.
import fs from "node:fs";

import {
    startCodexAppServer,
    withCodexAppServer,
    type CodexAppServer,
} from "./appServer";
import {
    chatgptSubscriptionEnabled,
    clearCodexConnection,
    codexUserDir,
    ensureCodexUserDir,
    readCodexConnection,
    writeCodexConnection,
    type CodexConnection,
} from "./config";

// OpenAI's codes last a quarter of an hour.
const LOGIN_SESSION_TTL_MS = 15 * 60_000;
// The code Codex shows: a few letters and digits, with a dash.
const LOGIN_CODE_RE = /^[A-Za-z0-9-]{4,32}$/;

export type ChatGptSubscriptionStatus = {
    /** False when the deployment has not enabled ChatGPT subscriptions. */
    available: boolean;
    connected: boolean;
    account: string | null;
    plan: string | null;
    /** The page of a sign-in that is waiting for its code to be entered. */
    loginUrl: string | null;
    /** The one-time code to enter there. */
    loginCode: string | null;
    /** The last sign-in ended without a connection. */
    loginFailed: boolean;
};

export type ChatGptSubscriptionFailure = {
    ok: false;
    kind: "unavailable" | "error";
    detail: string;
};
export type ChatGptSubscriptionResult =
    | { ok: true; status: ChatGptSubscriptionStatus }
    | ChatGptSubscriptionFailure;

type LoginSession = {
    server: CodexAppServer;
    loginId: string;
    url: string;
    code: string;
    expiry: NodeJS.Timeout;
};

type AccountAnswer = {
    account?: {
        type?: unknown;
        email?: unknown;
        planType?: unknown;
    } | null;
};

const logins = new Map<string, LoginSession>();
const failedLogins = new Set<string>();

const UNAVAILABLE: ChatGptSubscriptionFailure = {
    ok: false,
    kind: "unavailable",
    detail: "ChatGPT subscriptions are not enabled on this deployment.",
};

function endLogin(userId: string, options: { cancel?: boolean } = {}): void {
    const session = logins.get(userId);
    if (!session) return;
    logins.delete(userId);
    clearTimeout(session.expiry);
    if (options.cancel) {
        // Best effort: the code stops working at OpenAI either way once
        // the process that was waiting for it is gone.
        void session.server
            .request("account/login/cancel", { loginId: session.loginId })
            .catch(() => {})
            .finally(() => session.server.close());
    } else {
        session.server.close();
    }
}

function statusOf(
    userId: string,
    connection: CodexConnection | null,
): ChatGptSubscriptionStatus {
    const login = logins.get(userId);
    return {
        available: true,
        connected: connection !== null,
        account: connection?.account ?? null,
        plan: connection?.plan ?? null,
        loginUrl: login?.url ?? null,
        loginCode: login?.code ?? null,
        loginFailed: !login && failedLogins.has(userId),
    };
}

/** Only a ChatGPT sign-in counts: an API key is not what this offers. */
function connectionFrom(answer: AccountAnswer): CodexConnection | null {
    const account = answer?.account;
    if (!account || account.type !== "chatgpt") return null;
    return {
        account: typeof account.email === "string" ? account.email : null,
        plan: typeof account.planType === "string" ? account.planType : null,
    };
}

function recordConnection(
    userId: string,
    answer: AccountAnswer,
): CodexConnection | null {
    const connection = connectionFrom(answer);
    if (connection) writeCodexConnection(userId, connection);
    else clearCodexConnection(userId);
    return connection;
}

/**
 * Ask Codex who is signed in, and bring Mike's marker in line with the
 * answer. `undefined` means it could not be asked; the marker is left alone
 * then.
 */
async function syncConnection(
    userId: string,
): Promise<CodexConnection | null | undefined> {
    const dir = codexUserDir(userId);
    // Somebody who never started a sign-in has no directory, and nothing
    // to ask Codex about.
    if (!fs.existsSync(dir)) return null;
    try {
        const answer = await withCodexAppServer(dir, (server) =>
            server.request<AccountAnswer>("account/read", {
                refreshToken: false,
            }),
        );
        return recordConnection(userId, answer);
    } catch {
        return undefined;
    }
}

/** The settings card's view; `refresh` re-checks with Codex itself. */
export async function getChatGptSubscriptionStatus(
    userId: string,
    options: { refresh?: boolean } = {},
): Promise<ChatGptSubscriptionStatus> {
    if (!chatgptSubscriptionEnabled()) {
        return {
            available: false,
            connected: false,
            account: null,
            plan: null,
            loginUrl: null,
            loginCode: null,
            loginFailed: false,
        };
    }
    // While a sign-in waits, its own process reports the outcome: a second
    // Codex in the same home would only get in its way.
    if (options.refresh && !logins.has(userId)) {
        const synced = await syncConnection(userId);
        if (synced !== undefined) return statusOf(userId, synced);
    }
    return statusOf(userId, readCodexConnection(userId));
}

function signInPage(value: unknown): string | null {
    if (typeof value !== "string") return null;
    try {
        const url = new URL(value);
        return url.protocol === "https:" ? url.toString() : null;
    } catch {
        return null;
    }
}

/**
 * Start a sign-in and return the page the user opens and the code they
 * enter there. The settings card then asks for the status until Codex has
 * seen the code entered.
 */
export async function startChatGptSubscriptionLogin(
    userId: string,
): Promise<ChatGptSubscriptionResult> {
    if (!chatgptSubscriptionEnabled()) return UNAVAILABLE;
    endLogin(userId, { cancel: true });
    failedLogins.delete(userId);
    const dir = ensureCodexUserDir(userId);

    let server: CodexAppServer;
    try {
        server = await startCodexAppServer(dir);
    } catch {
        return {
            ok: false,
            kind: "error",
            detail: "Codex could not be started.",
        };
    }

    let session: LoginSession | null = null;
    const finish = (connected: boolean) => {
        if (!session || logins.get(userId) !== session) return;
        if (!connected) failedLogins.add(userId);
        endLogin(userId);
    };
    server.onNotification((method, params) => {
        if (method !== "account/login/completed" || !session) return;
        const done = (params ?? {}) as { loginId?: unknown; success?: unknown };
        if (typeof done.loginId === "string" && done.loginId !== session.loginId)
            return;
        if (done.success !== true) return finish(false);
        void server
            .request<AccountAnswer>("account/read", { refreshToken: false })
            .then((answer) => finish(recordConnection(userId, answer) !== null))
            .catch(() => finish(false));
    });
    void server.exited.then(() => finish(false));

    let started: {
        loginId?: unknown;
        verificationUrl?: unknown;
        userCode?: unknown;
    };
    try {
        started = await server.request("account/login/start", {
            type: "chatgptDeviceCode",
        });
    } catch {
        server.close();
        return {
            ok: false,
            kind: "error",
            detail:
                "Codex did not offer a sign-in code. Device code sign-in may need to be enabled in your ChatGPT security settings.",
        };
    }
    const url = signInPage(started?.verificationUrl);
    const code =
        typeof started?.userCode === "string" ? started.userCode.trim() : "";
    if (!url || !LOGIN_CODE_RE.test(code) || typeof started.loginId !== "string") {
        server.close();
        return {
            ok: false,
            kind: "error",
            detail: "Codex did not offer a sign-in code.",
        };
    }

    const expiry = setTimeout(() => {
        if (session && logins.get(userId) === session) {
            failedLogins.add(userId);
            endLogin(userId, { cancel: true });
        }
    }, LOGIN_SESSION_TTL_MS);
    expiry.unref();
    session = { server, loginId: started.loginId, url, code, expiry };
    logins.set(userId, session);
    return { ok: true, status: statusOf(userId, readCodexConnection(userId)) };
}

/** Give up a sign-in that is waiting for its code. */
export async function cancelChatGptSubscriptionLogin(
    userId: string,
): Promise<ChatGptSubscriptionResult> {
    if (!chatgptSubscriptionEnabled()) return UNAVAILABLE;
    endLogin(userId, { cancel: true });
    failedLogins.delete(userId);
    return { ok: true, status: statusOf(userId, readCodexConnection(userId)) };
}

/** Sign Codex out for this user and forget the connection. */
export async function disconnectChatGptSubscription(
    userId: string,
): Promise<ChatGptSubscriptionResult> {
    if (!chatgptSubscriptionEnabled()) return UNAVAILABLE;
    endLogin(userId, { cancel: true });
    failedLogins.delete(userId);
    const dir = codexUserDir(userId);
    if (fs.existsSync(dir)) {
        let remaining: CodexConnection | null;
        try {
            remaining = await withCodexAppServer(dir, async (server) => {
                await server.request("account/logout");
                return connectionFrom(
                    await server.request<AccountAnswer>("account/read", {
                        refreshToken: false,
                    }),
                );
            });
        } catch {
            remaining = readCodexConnection(userId);
        }
        if (remaining) {
            return {
                ok: false,
                kind: "error",
                detail: "Codex could not be signed out.",
            };
        }
    }
    clearCodexConnection(userId);
    return { ok: true, status: statusOf(userId, null) };
}

/** For tests: forget every waiting sign-in. */
export function resetChatGptSubscriptionLogins(): void {
    for (const userId of [...logins.keys()]) endLogin(userId);
    failedLogins.clear();
}
