/**
 * A stand-in for the Codex binary: a Node script that answers the app-server
 * requests Mike sends (`account/*`) and `debug models`, and keeps its
 * "credentials" in CODEX_HOME. A test plays the person at OpenAI by dropping
 * a file there: `fake-approve` or `fake-deny`.
 */
import fs from "node:fs";
import path from "node:path";

export const FAKE_LOGIN_URL = "https://auth.openai.com/codex/device";
export const FAKE_LOGIN_CODE = "ABCD-12345";

const SCRIPT = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");

const home = process.env.CODEX_HOME;
const at = (name) => path.join(home, name);
const args = process.argv.slice(2);

if (args[0] === "debug" && args[1] === "models") {
  console.log(JSON.stringify({
    models: [
      { slug: "gpt-a", tool_mode: "code_mode_only", shell_type: "unified_exec", apply_patch_tool_type: "freeform", multi_agent_version: "v2", supports_search_tool: true, experimental_supported_tools: ["clock"], context_window: 1000 },
      { slug: "gpt-b", shell_type: "unified_exec", apply_patch_tool_type: "freeform", supports_search_tool: true, context_window: 2000 },
    ],
  }));
  process.exit(0);
}
if (args[0] !== "app-server") process.exit(2);

fs.appendFileSync(at("fake-starts.log"), JSON.stringify({
  args,
  openaiKey: process.env.OPENAI_API_KEY ?? null,
  databaseUrl: process.env.DATABASE_URL ?? null,
}) + "\\n");

const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const account = () =>
  fs.existsSync(at("fake-credentials"))
    ? { type: fs.existsSync(at("fake-api-key")) ? "apiKey" : "chatgpt", email: "person@example.com", planType: "plus", workspaceName: null }
    : null;

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  const reply = (result) => send({ id: message.id, result });
  switch (message.method) {
    case "initialize":
      return reply({ userAgent: "fake-codex" });
    case "initialized":
      return;
    case "account/read":
      return reply({ account: account(), requiresOpenaiAuth: true });
    case "account/login/start": {
      if (fs.existsSync(at("fake-no-device-code"))) {
        return send({ id: message.id, error: { code: -32600, message: "device code login is disabled" } });
      }
      reply({ type: "chatgptDeviceCode", loginId: "login-1", verificationUrl: "${FAKE_LOGIN_URL}", userCode: "${FAKE_LOGIN_CODE}" });
      const timer = setInterval(() => {
        const approved = fs.existsSync(at("fake-approve"));
        if (!approved && !fs.existsSync(at("fake-deny"))) return;
        clearInterval(timer);
        if (approved) fs.writeFileSync(at("fake-credentials"), "{}");
        send({ method: "account/login/completed", params: { loginId: "login-1", success: approved, error: approved ? null : "denied" } });
      }, 10);
      return;
    }
    case "account/login/cancel":
      fs.writeFileSync(at("fake-cancelled"), "");
      return reply({ status: "canceled" });
    case "account/logout":
      if (!fs.existsSync(at("fake-logout-fails"))) fs.rmSync(at("fake-credentials"), { force: true });
      return reply({});
    case "account/rateLimits/read":
      if (!account()) return send({ id: message.id, error: { code: -32600, message: "authentication required" } });
      return reply({
        rateLimits: {
          primary: { usedPercent: 12.5, windowDurationMins: 300, resetsAt: 1800000000 },
          secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: null },
        },
      });
    default:
      if (message.id !== undefined) send({ id: message.id, error: { code: -32601, message: "unknown method" } });
  }
});
`;

/** Write the stand-in into `dir` and return its path. */
export function writeFakeCodex(dir: string): string {
    const executable = path.join(dir, "codex");
    fs.writeFileSync(executable, SCRIPT, { mode: 0o755 });
    return executable;
}

/** What each start of the stand-in in `homeDir` was given. */
export function fakeCodexStarts(homeDir: string): Array<{
    args: string[];
    openaiKey: string | null;
    databaseUrl: string | null;
}> {
    try {
        return fs
            .readFileSync(path.join(homeDir, "fake-starts.log"), "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line));
    } catch {
        return [];
    }
}
