// How much of a person's ChatGPT plan is used, as Codex reports it.
//
// Codex asks OpenAI with the person's own sign-in; Mike starts it in the
// person's home directory, sends the rate-limit request and nothing else, and
// passes the answer on. No prompt is sent, so reading the usage does not
// itself use any of the plan.
import { withCodexAppServer } from "./appServer";
import {
    chatgptSubscriptionEnabled,
    codexUserDir,
    readCodexConnection,
} from "./config";

// Each read starts a Codex process; the settings card may ask often.
const CACHE_MS = 60_000;
const DAY_MINUTES = 24 * 60;

export type ChatGptSubscriptionUsageWindow = {
    /** A window of hours (the rolling session) or of days (the week). */
    kind: "session" | "week";
    /** How long the window is, when OpenAI says. */
    minutes: number | null;
    /** 0–100. */
    usedPercent: number;
    /** ISO 8601, or null when OpenAI gives no reset time. */
    resetsAt: string | null;
};

export type ChatGptSubscriptionUsage = {
    /** When Mike asked; the figures are at most a minute older than shown. */
    checkedAt: string;
    windows: ChatGptSubscriptionUsageWindow[];
};

export type ChatGptSubscriptionUsageResult =
    | { ok: true; usage: ChatGptSubscriptionUsage }
    | { ok: false; kind: "unavailable" | "not_connected" | "error" };

type RawWindow = {
    usedPercent?: unknown;
    windowDurationMins?: unknown;
    /** Seconds since the epoch. */
    resetsAt?: unknown;
} | null;

type RawUsage = {
    rateLimits?: {
        primary?: RawWindow;
        secondary?: RawWindow;
    } | null;
};

function window(
    raw: RawWindow | undefined,
    fallback: ChatGptSubscriptionUsageWindow["kind"],
): ChatGptSubscriptionUsageWindow[] {
    if (!raw || typeof raw.usedPercent !== "number") return [];
    const minutes =
        typeof raw.windowDurationMins === "number" && raw.windowDurationMins > 0
            ? raw.windowDurationMins
            : null;
    const resets =
        typeof raw.resetsAt === "number" && raw.resetsAt > 0
            ? new Date(raw.resetsAt * 1000)
            : null;
    return [
        {
            kind:
                minutes === null
                    ? fallback
                    : minutes <= DAY_MINUTES
                      ? "session"
                      : "week",
            minutes,
            usedPercent: Math.min(100, Math.max(0, raw.usedPercent)),
            resetsAt:
                resets && !Number.isNaN(resets.getTime())
                    ? resets.toISOString()
                    : null,
        },
    ];
}

/** The windows OpenAI reports, in the order the settings card shows them. */
export function usageWindows(raw: RawUsage): ChatGptSubscriptionUsageWindow[] {
    const limits = raw?.rateLimits;
    if (!limits) return [];
    return [
        ...window(limits.primary, "session"),
        ...window(limits.secondary, "week"),
    ];
}

function askCodex(homeDir: string): Promise<RawUsage> {
    return withCodexAppServer(homeDir, (server) =>
        server.request<RawUsage>("account/rateLimits/read"),
    );
}

const cache = new Map<
    string,
    { at: number; usage: Promise<ChatGptSubscriptionUsage> }
>();

/** For tests: forget every cached answer. */
export function clearChatGptSubscriptionUsageCache(): void {
    cache.clear();
}

/**
 * The connected person's plan usage. `windows` is empty when OpenAI reports
 * none for the account.
 */
export async function getChatGptSubscriptionUsage(
    userId: string,
    ask: (homeDir: string) => Promise<RawUsage> = askCodex,
): Promise<ChatGptSubscriptionUsageResult> {
    if (!chatgptSubscriptionEnabled()) return { ok: false, kind: "unavailable" };
    if (!readCodexConnection(userId)) {
        cache.delete(userId);
        return { ok: false, kind: "not_connected" };
    }
    const cached = cache.get(userId);
    const fresh = cached && Date.now() - cached.at < CACHE_MS;
    const entry = fresh
        ? cached
        : {
              at: Date.now(),
              // Requests that arrive together share one process.
              usage: ask(codexUserDir(userId)).then((raw) => ({
                  checkedAt: new Date().toISOString(),
                  windows: usageWindows(raw),
              })),
          };
    if (!fresh) cache.set(userId, entry);
    try {
        return { ok: true, usage: await entry.usage };
    } catch {
        // Not kept: the next request asks again.
        if (cache.get(userId) === entry) cache.delete(userId);
        return { ok: false, kind: "error" };
    }
}
