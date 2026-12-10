// Per-user ChatGPT subscriptions through the Codex CLI
// (docs/chatgpt-subscription.md).
//
// Each Mike user who connects a subscription gets their own Codex home
// directory. The unmodified Codex binary that ships with @openai/codex signs
// in there through OpenAI's own flow and keeps its credentials there. Mike
// never reads, copies or logs them; it only records, in a marker file of its
// own, that a login succeeded.
import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const USER_ID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MARKER_FILE = "mike-connection.json";
/** Never a user id, so it cannot collide with a user's directory. */
const CATALOG_DIR = "catalog";
const CATALOG_TIMEOUT_MS = 20_000;

/** Off unless the operator opts in: the fork then behaves like upstream. */
export function chatgptSubscriptionEnabled(): boolean {
    const value = process.env.CHATGPT_SUBSCRIPTION?.trim().toLowerCase();
    return value === "on" || value === "true" || value === "1";
}

export function codexDataDir(): string {
    return (
        process.env.CHATGPT_CODEX_DATA_DIR?.trim() ||
        path.join(os.homedir(), ".mike", "codex")
    );
}

/**
 * The directory one user's Codex runs in. The id becomes a path segment, so
 * anything that is not a UUID is refused rather than sanitized.
 */
export function codexUserDir(userId: string): string {
    if (!USER_ID_RE.test(userId)) {
        throw new Error("Codex needs a UUID user id.");
    }
    return path.join(codexDataDir(), userId.toLowerCase());
}

export function ensureCodexUserDir(userId: string): string {
    const dir = codexUserDir(userId);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
}

/** How many Codex processes may answer requests at once. */
export function codexMaxConcurrency(): number {
    const parsed = Number.parseInt(
        process.env.CHATGPT_CODEX_MAX_CONCURRENCY ?? "",
        10,
    );
    return Number.isFinite(parsed) && parsed >= 1 ? Math.min(parsed, 16) : 3;
}

/** The platform packages @openai/codex installs, by Node platform and arch. */
const PLATFORM_PACKAGES: Record<string, { name: string; triple: string }> = {
    "linux-x64": {
        name: "@openai/codex-linux-x64",
        triple: "x86_64-unknown-linux-musl",
    },
    "linux-arm64": {
        name: "@openai/codex-linux-arm64",
        triple: "aarch64-unknown-linux-musl",
    },
    "darwin-x64": {
        name: "@openai/codex-darwin-x64",
        triple: "x86_64-apple-darwin",
    },
    "darwin-arm64": {
        name: "@openai/codex-darwin-arm64",
        triple: "aarch64-apple-darwin",
    },
    "win32-x64": {
        name: "@openai/codex-win32-x64",
        triple: "x86_64-pc-windows-msvc",
    },
    "win32-arm64": {
        name: "@openai/codex-win32-arm64",
        triple: "aarch64-pc-windows-msvc",
    },
};

let cachedExecutable: string | null = null;

/**
 * The Codex binary as published by OpenAI: the platform package that
 * @openai/codex installs. CHATGPT_CODEX_EXECUTABLE points at another copy of
 * the same binary when the platform package is not the one to use.
 */
export function codexExecutable(): string {
    const override = process.env.CHATGPT_CODEX_EXECUTABLE?.trim();
    if (override) return override;
    if (cachedExecutable) return cachedExecutable;
    const target = PLATFORM_PACKAGES[`${process.platform}-${process.arch}`];
    if (target) {
        // The platform package is a dependency of @openai/codex, so it is
        // looked up from there: a package manager may nest it.
        const requireFromApp = createRequire(
            path.join(process.cwd(), "package.json"),
        );
        const binary = process.platform === "win32" ? "codex.exe" : "codex";
        try {
            const requireFromCodex = createRequire(
                requireFromApp.resolve("@openai/codex/package.json"),
            );
            const manifest = requireFromCodex.resolve(
                `${target.name}/package.json`,
            );
            const candidate = path.join(
                path.dirname(manifest),
                "vendor",
                target.triple,
                "bin",
                binary,
            );
            if (fs.existsSync(candidate)) {
                cachedExecutable = candidate;
                return candidate;
            }
        } catch {
            // Not installed for this platform; reported below.
        }
    }
    throw new Error(
        "The Codex binary was not found. Install backend dependencies " +
            "with optional packages, or set CHATGPT_CODEX_EXECUTABLE.",
    );
}

/**
 * The environment a Codex process gets. Built from scratch rather than
 * inherited: the deployment's provider keys must not reach it (Codex could
 * sign in with an OPENAI_API_KEY instead of the user's subscription), and
 * nothing else in the backend's environment is its business.
 */
export function codexEnv(homeDir: string): Record<string, string> {
    const env: Record<string, string> = {
        CODEX_HOME: homeDir,
        // With HOME on the Codex home, nothing one user's Codex writes under
        // "~" lands in a home shared with another user's.
        HOME: homeDir,
    };
    for (const name of [
        "PATH",
        "LANG",
        "LC_ALL",
        "TMPDIR",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "NO_PROXY",
        "http_proxy",
        "https_proxy",
        "no_proxy",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
    ]) {
        const value = process.env[name];
        if (value) env[name] = value;
    }
    return env;
}

export type CodexConfigValue = string | number | boolean;

/**
 * Settings every Codex process of Mike's runs with. Only a ChatGPT sign-in
 * counts, kept in the user's own directory and nowhere else; nothing is
 * reported to OpenAI beyond the requests themselves.
 */
export const CODEX_BASE_CONFIG: Record<string, CodexConfigValue> = {
    forced_login_method: "chatgpt",
    cli_auth_credentials_store: "file",
    check_for_update_on_startup: false,
    "analytics.enabled": false,
    "feedback.enabled": false,
    "history.persistence": "none",
};

/**
 * What turns Codex, a coding agent, into a model that only answers and calls
 * Mike's tools. Codex runs on the server, next to other people's data, so
 * every tool of its own is switched off: the shell, file edits, its code
 * runner, images, subagents, apps, plugins, skills, memories and web search.
 * The messages about its workspace and permissions go too: they describe a
 * machine the model has no business with.
 *
 * What the model is left with was read off the requests Codex 0.175.0 sends
 * (see "Checking a new Codex version" in docs/chatgpt-subscription.md). Three
 * tools for reading MCP resources stay; Mike's tool server offers none.
 */
export const CODEX_CHAT_CONFIG: Record<string, CodexConfigValue> = {
    "features.shell_tool": false,
    "features.unified_exec": false,
    "features.view_image": false,
    "features.goals": false,
    "features.multi_agent": false,
    "features.sleep_tool": false,
    "features.apps": false,
    "features.plugins": false,
    "features.image_generation": false,
    "features.tool_suggest": false,
    "features.hooks": false,
    "features.code_mode_host": false,
    "features.browser_use": false,
    "features.computer_use": false,
    "features.memories": false,
    "agents.enabled": false,
    "skills.bundled.enabled": false,
    "skills.include_instructions": false,
    "tools.experimental_request_user_input.enabled": false,
    web_search: "disabled",
    personality: "none",
    include_environment_context: false,
    include_permissions_instructions: false,
    include_apps_instructions: false,
    include_collaboration_mode_instructions: false,
};

/**
 * Laid over every model in Codex's catalog. The catalog tells Codex how to
 * offer tools to each model; for current models that is through a JavaScript
 * runner of Codex's own, in which Mike's tools are hidden until the model
 * goes looking for them. With these fields the tools are offered directly,
 * described as Mike describes them, and Codex's file-patching, shell and
 * subagent tools are not offered at all.
 */
export const CODEX_MODEL_OVERRIDES: Record<string, unknown> = {
    tool_mode: null,
    shell_type: "disabled",
    apply_patch_tool_type: null,
    experimental_supported_tools: [],
    multi_agent_version: null,
    supports_search_tool: false,
};

/** `-c key=value` arguments for a Codex command line. */
export function codexConfigArgs(
    config: Record<string, CodexConfigValue>,
): string[] {
    return Object.entries(config).flatMap(([key, value]) => [
        "-c",
        // TOML and JSON agree on how these scalars are written.
        `${key}=${JSON.stringify(value)}`,
    ]);
}

let catalog: Promise<string> | null = null;

async function writeModelCatalog(): Promise<string> {
    const dir = path.join(codexDataDir(), CATALOG_DIR);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stdout = await new Promise<string>((resolve, reject) => {
        execFile(
            codexExecutable(),
            ["debug", "models"],
            {
                env: codexEnv(dir),
                timeout: CATALOG_TIMEOUT_MS,
                maxBuffer: 64 * 1024 * 1024,
            },
            (error, out) => (error ? reject(error) : resolve(String(out))),
        );
    });
    const parsed = JSON.parse(stdout) as { models?: unknown };
    if (!Array.isArray(parsed.models) || parsed.models.length === 0) {
        throw new Error("Codex did not print its model catalog.");
    }
    const models = parsed.models.map((model) => ({
        ...(model as Record<string, unknown>),
        ...CODEX_MODEL_OVERRIDES,
    }));
    const file = path.join(dir, "models.json");
    const partial = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(partial, JSON.stringify({ ...parsed, models }), {
        mode: 0o600,
    });
    fs.renameSync(partial, file);
    return file;
}

/**
 * The path of the model catalog Mike's chat requests run with: the one this
 * Codex binary ships, with CODEX_MODEL_OVERRIDES laid over every model.
 * Written once per process, so it always matches the installed binary.
 */
export function codexModelCatalog(): Promise<string> {
    catalog ??= writeModelCatalog().catch((error) => {
        catalog = null;
        throw error;
    });
    return catalog;
}

/** For tests: write the catalog again on the next request. */
export function clearCodexModelCatalog(): void {
    catalog = null;
}

export type CodexConnection = {
    /** The ChatGPT account's email, as Codex reports it. */
    account: string | null;
    /** The subscription plan, as Codex reports it. */
    plan: string | null;
};

function markerPath(userId: string): string {
    return path.join(codexUserDir(userId), MARKER_FILE);
}

/**
 * Whether this user has connected a subscription, from Mike's own marker
 * file. Cheap enough to run on every request that resolves a user's keys;
 * the settings page re-checks with Codex itself.
 */
export function readCodexConnection(userId: string): CodexConnection | null {
    if (!chatgptSubscriptionEnabled() || !USER_ID_RE.test(userId)) return null;
    try {
        const parsed = JSON.parse(
            fs.readFileSync(markerPath(userId), "utf8"),
        ) as Partial<CodexConnection>;
        return {
            account: typeof parsed.account === "string" ? parsed.account : null,
            plan: typeof parsed.plan === "string" ? parsed.plan : null,
        };
    } catch {
        return null;
    }
}

export function writeCodexConnection(
    userId: string,
    connection: CodexConnection,
): void {
    ensureCodexUserDir(userId);
    fs.writeFileSync(
        markerPath(userId),
        JSON.stringify({ ...connection, connectedAt: new Date().toISOString() }),
        { mode: 0o600 },
    );
}

export function clearCodexConnection(userId: string): void {
    fs.rmSync(markerPath(userId), { force: true });
}
