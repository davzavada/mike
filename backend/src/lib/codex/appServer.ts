// A short conversation with `codex app-server`, Codex's own JSON-RPC
// interface, for the things Mike asks it outside a chat: who is signed in,
// starting and ending a sign-in, and the plan's usage. Chat requests go
// through the AI SDK provider instead (lib/llm/codex.ts).
import { spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";

import {
    CODEX_BASE_CONFIG,
    codexConfigArgs,
    codexEnv,
    codexExecutable,
} from "./config";

const START_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 20_000;

type Pending = {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
};

export type CodexAppServer = {
    /** Rejects when Codex answers with an error, exits or stays silent. */
    request: <T>(method: string, params?: unknown) => Promise<T>;
    /** Called for every notification Codex sends, in order. */
    onNotification: (
        handler: (method: string, params: unknown) => void,
    ) => void;
    /** Resolves once the process is gone. */
    exited: Promise<void>;
    close: () => void;
};

/**
 * Start Codex's app server in one user's home and complete its handshake.
 * The caller closes it; nothing is left running otherwise.
 */
export async function startCodexAppServer(
    homeDir: string,
): Promise<CodexAppServer> {
    let child: ChildProcess;
    try {
        child = spawn(
            codexExecutable(),
            ["app-server", ...codexConfigArgs(CODEX_BASE_CONFIG)],
            {
                cwd: homeDir,
                // BROWSER stops Codex from trying to open one on the server.
                env: { ...codexEnv(homeDir), BROWSER: "/bin/true" },
                stdio: ["pipe", "pipe", "pipe"],
            },
        );
    } catch {
        throw new Error("Codex could not be started.");
    }

    const pending = new Map<number, Pending>();
    const handlers: Array<(method: string, params: unknown) => void> = [];
    let nextId = 1;
    let closed = false;

    const failAll = (reason: string) => {
        for (const [id, entry] of pending) {
            clearTimeout(entry.timer);
            entry.reject(new Error(reason));
            pending.delete(id);
        }
    };
    const exited = new Promise<void>((resolve) => {
        const done = () => {
            closed = true;
            failAll("Codex exited.");
            resolve();
        };
        child.once("exit", done);
        child.once("error", done);
    });
    const send = (message: Record<string, unknown>) => {
        if (closed || !child.stdin?.writable) return;
        child.stdin.write(`${JSON.stringify(message)}\n`);
    };

    // Its log lines are not Mike's to keep; draining them keeps the process
    // from blocking on a full pipe.
    child.stderr?.resume();
    child.stdin?.on("error", () => {});
    const lines = readline.createInterface({ input: child.stdout! });
    lines.on("line", (line) => {
        let message: {
            id?: unknown;
            method?: unknown;
            params?: unknown;
            result?: unknown;
            error?: { message?: unknown };
        };
        try {
            message = JSON.parse(line);
        } catch {
            return;
        }
        if (typeof message.method === "string") {
            if (message.id !== undefined) {
                // A request of Codex's own (an approval, a question). There
                // is nobody here to answer one.
                send({
                    id: message.id,
                    error: { code: -32601, message: "Not supported." },
                });
                return;
            }
            for (const handler of handlers) {
                handler(message.method, message.params);
            }
            return;
        }
        if (typeof message.id !== "number") return;
        const entry = pending.get(message.id);
        if (!entry) return;
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) {
            const detail = message.error.message;
            entry.reject(
                new Error(
                    typeof detail === "string" ? detail : "Codex refused.",
                ),
            );
        } else {
            entry.resolve(message.result);
        }
    });

    const request = <T>(
        method: string,
        params?: unknown,
        timeoutMs = REQUEST_TIMEOUT_MS,
    ): Promise<T> =>
        new Promise<T>((resolve, reject) => {
            if (closed) return reject(new Error("Codex exited."));
            const id = nextId++;
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error("Codex did not answer in time."));
            }, timeoutMs);
            timer.unref?.();
            pending.set(id, {
                resolve: resolve as (value: unknown) => void,
                reject,
                timer,
            });
            send({ id, method, ...(params === undefined ? {} : { params }) });
        });

    const close = () => {
        if (closed) return;
        closed = true;
        lines.close();
        failAll("Codex was closed.");
        if (child.exitCode === null) child.kill();
    };

    try {
        await request(
            "initialize",
            {
                clientInfo: { name: "mike", title: "Mike", version: "1.0.0" },
                capabilities: null,
            },
            START_TIMEOUT_MS,
        );
        send({ method: "initialized" });
    } catch (error) {
        close();
        throw error;
    }

    return {
        request: (method, params) => request(method, params),
        onNotification: (handler) => void handlers.push(handler),
        exited,
        close,
    };
}

/** Start it, ask, and close it again whatever the answer. */
export async function withCodexAppServer<T>(
    homeDir: string,
    ask: (server: CodexAppServer) => Promise<T>,
): Promise<T> {
    const server = await startCodexAppServer(homeDir);
    try {
        return await ask(server);
    } finally {
        server.close();
    }
}
