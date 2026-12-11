/**
 * The model Mike builds around Codex (codex.ts): what it asks the provider
 * for, how Mike's tools reach it, and that every call's process is ended.
 * The provider package is replaced by scripted models; no Codex process.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { textStep } from "./__tests__/mockLanguageModel";
import type { CodexRequest } from "./codex";

type Call = { instance: number; params: Record<string, unknown> };
type Settings = Record<string, unknown> & {
  env: Record<string, string>;
  configOverrides: Record<string, unknown>;
  mcpServers?: Record<
    string,
    {
      name: string;
      tools: Array<{
        name: string;
        description: string;
        inputSchema: Record<string, unknown>;
        execute: (input: unknown) => Promise<unknown>;
      }>;
    }
  >;
};

const provider = vi.hoisted(() => ({
  settings: [] as Array<Record<string, unknown>>,
  closed: [] as number[],
  generateCalls: [] as Call[],
  streamCalls: [] as Call[],
  generate: null as ((call: Call) => Promise<unknown>) | null,
  stream: null as ((call: Call) => Promise<unknown>) | null,
  authenticationError: null as unknown,
}));

vi.mock("ai-sdk-provider-codex-cli", () => ({
  isAuthenticationError: (error: unknown) =>
    error === provider.authenticationError,
  createSdkMcpServer: (options: unknown) => options,
  createCodexAppServer: (options: {
    defaultSettings: Record<string, unknown>;
  }) => {
    const instance = provider.settings.push(options.defaultSettings);
    const model = (modelId: string) => ({
      specificationVersion: "v4",
      provider: "codex-app-server",
      modelId,
      supportedUrls: {},
      doGenerate: (params: Record<string, unknown>) => {
        const call = { instance, params };
        provider.generateCalls.push(call);
        return provider.generate!(call);
      },
      doStream: (params: Record<string, unknown>) => {
        const call = { instance, params };
        provider.streamCalls.push(call);
        return provider.stream!(call);
      },
    });
    return Object.assign(model, {
      close: async () => void provider.closed.push(instance),
    });
  },
}));

vi.mock("../codex/config", async (original) => ({
  ...(await original<typeof import("../codex/config")>()),
  codexModelCatalog: async () => "/data/codex/catalog/models.json",
}));

const answer = (value: string) => ({
  content: [{ type: "text", text: value }],
  finishReason: { unified: "stop", raw: "stop" },
  usage: {
    inputTokens: {
      total: 1,
      noCache: 1,
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
  warnings: [],
});

const prompt = [
  { role: "user" as const, content: [{ type: "text" as const, text: "go" }] },
];

const HOME = "/data/codex/user-dir";

/** A fresh module: its slot counter starts empty for every test. */
async function codexModel(request?: CodexRequest) {
  vi.resetModules();
  const { createCodexModel } = await import("./codex.js");
  return createCodexModel({ modelId: "gpt-6-astra", homeDir: HOME }, request);
}

async function drain(result: { stream: ReadableStream<unknown> }) {
  const reader = result.stream.getReader();
  while (!(await reader.read()).done) {
    // Read to the end: the process lives until the stream closes.
  }
}

const settings = (index = 0) => provider.settings[index] as Settings;

const echoTools = (
  run: NonNullable<CodexRequest["tools"]>["run"],
): NonNullable<CodexRequest["tools"]> => ({
  schemas: [
    {
      type: "function",
      function: {
        name: "echo",
        description: "Echo a text back.",
        parameters: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
      },
    },
  ],
  run,
});

beforeEach(() => {
  provider.settings = [];
  provider.closed = [];
  provider.generateCalls = [];
  provider.streamCalls = [];
  provider.generate = async () => answer("ok");
  provider.stream = async () => textStep("ok");
  provider.authenticationError = null;
  vi.stubEnv("CHATGPT_CODEX_EXECUTABLE", "/usr/bin/codex");
  vi.stubEnv("CHATGPT_CODEX_MAX_CONCURRENCY", "1");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("process", () => {
  it("runs Codex in the person's home, as a model with no tools of its own", async () => {
    const model = await codexModel({ systemPrompt: "You are Mike." });
    await model.doGenerate({ prompt });

    expect(settings()).toMatchObject({
      codexPath: "/usr/bin/codex",
      cwd: HOME,
      approvalPolicy: "never",
      sandboxPolicy: "read-only",
      autoApprove: false,
      threadMode: "stateless",
      baseInstructions: "You are Mike.",
    });
    expect(settings().mcpServers).toBeUndefined();
    expect(settings().configOverrides).toMatchObject({
      "features.shell_tool": false,
      "features.unified_exec": false,
      "features.multi_agent": false,
      "features.apps": false,
      "features.plugins": false,
      "features.memories": false,
      "skills.bundled.enabled": false,
      web_search: "disabled",
      include_environment_context: false,
      model_catalog_json: "/data/codex/catalog/models.json",
      forced_login_method: "chatgpt",
      cli_auth_credentials_store: "file",
      "analytics.enabled": false,
    });
  });

  it("keeps the deployment's environment away from Codex", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-deployment");
    vi.stubEnv("DATABASE_URL", "postgres://secret");
    vi.stubEnv("PATH", "/usr/bin");
    const model = await codexModel();
    await model.doGenerate({ prompt });

    // The provider lays these over its own environment, so a variable is
    // kept from Codex by being emptied.
    expect(settings().env).toMatchObject({
      CODEX_HOME: HOME,
      HOME,
      PATH: "/usr/bin",
      OPENAI_API_KEY: "",
      DATABASE_URL: "",
    });
  });

  it("answers each call with a process of its own, and ends it", async () => {
    const model = await codexModel();
    await model.doGenerate({ prompt });
    expect(provider.closed).toEqual([1]);

    const result = await model.doStream({ prompt });
    expect(provider.closed).toEqual([1]);
    await drain(result);
    expect(provider.closed).toEqual([1, 2]);
    expect(provider.generateCalls[0].instance).toBe(1);
    expect(provider.streamCalls[0].instance).toBe(2);
  });

  it("ends the process of a call that fails", async () => {
    provider.generate = async () => {
      throw new Error("Codex exited");
    };
    const model = await codexModel();
    await expect(model.doGenerate({ prompt })).rejects.toThrow("Codex exited");
    expect(provider.closed).toEqual([1]);

    provider.stream = async () => {
      throw new Error("Codex exited");
    };
    await expect(model.doStream({ prompt })).rejects.toThrow("Codex exited");
    expect(provider.closed).toEqual([1, 2]);
  });

  it("ends the process when its reader stops listening", async () => {
    const model = await codexModel();
    const result = await model.doStream({ prompt });
    await result.stream.cancel();
    expect(provider.closed).toEqual([1]);
  });

  it("starts the next call only when the one before has finished", async () => {
    const model = await codexModel();
    const first = await model.doStream({ prompt });
    const second = model.doStream({ prompt });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(provider.streamCalls).toHaveLength(1);
    await drain(first);
    await drain(await second);
    expect(provider.streamCalls).toHaveLength(2);
  });
});

describe("reasoning", () => {
  const sent = () => provider.generateCalls[0].params;

  it("asks for the summary, with the level Mike asked for", async () => {
    const model = await codexModel();
    await model.doGenerate({ prompt, reasoning: "high" });
    expect(sent().reasoning).toBe("high");
    expect(sent().providerOptions).toMatchObject({
      "codex-app-server": { summary: "auto" },
    });
  });

  it("leaves the level to Codex when Mike asks for none", async () => {
    const model = await codexModel();
    await model.doGenerate({ prompt, reasoning: "none" });
    expect(sent().reasoning).toBeUndefined();
    expect(sent().providerOptions).toMatchObject({
      "codex-app-server": { summary: "auto" },
    });
  });

  it("asks for Codex's lowest level in place of one below it", async () => {
    const model = await codexModel();
    await model.doGenerate({ prompt, reasoning: "minimal" });
    expect(sent().reasoning).toBe("low");
  });
});

describe("tools", () => {
  it("offers Mike's tools as an MCP server, approved in advance", async () => {
    const run = vi.fn().mockResolvedValue({ text: "ECHO:ahoj" });
    const model = await codexModel({ tools: echoTools(run), maxTurns: 5 });
    await model.doGenerate({ prompt });

    const server = settings().mcpServers!.mike;
    expect(server.name).toBe("mike");
    expect(server.tools).toHaveLength(1);
    expect(server.tools[0]).toMatchObject({
      name: "echo",
      description: "Echo a text back.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
    });
    expect(settings().configOverrides).toMatchObject({
      "mcp_servers.mike.default_tools_approval_mode": "approve",
      "mcp_servers.mike.tool_timeout_sec": 3600,
    });

    await expect(server.tools[0].execute({ text: "ahoj" })).resolves.toBe(
      "ECHO:ahoj",
    );
    expect(run).toHaveBeenCalledWith({ name: "echo", input: { text: "ahoj" } });
  });

  it("reports a tool's own error to the model as the call's failure", async () => {
    const model = await codexModel({
      tools: echoTools(async () => ({ text: "No such document.", isError: true })),
      maxTurns: 5,
    });
    await model.doGenerate({ prompt });
    await expect(
      settings().mcpServers!.mike.tools[0].execute({ text: "x" }),
    ).rejects.toThrow("No such document.");
  });

  it("stops running tools once the turn has used up its calls", async () => {
    const run = vi.fn().mockResolvedValue({ text: "ok" });
    const model = await codexModel({ tools: echoTools(run), maxTurns: 2 });
    await model.doGenerate({ prompt });
    const [echo] = settings().mcpServers!.mike.tools;

    await echo.execute({ text: "1" });
    await echo.execute({ text: "2" });
    await expect(echo.execute({ text: "3" })).rejects.toThrow(
      /limit of tool calls/,
    );
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("counts each call's tools separately", async () => {
    const run = vi.fn().mockResolvedValue({ text: "ok" });
    const model = await codexModel({ tools: echoTools(run), maxTurns: 1 });
    await model.doGenerate({ prompt });
    await model.doGenerate({ prompt });
    await settings(0).mcpServers!.mike.tools[0].execute({ text: "1" });
    await expect(
      settings(1).mcpServers!.mike.tools[0].execute({ text: "1" }),
    ).resolves.toBe("ok");
  });
});

describe("failures", () => {
  it("tells a person whose sign-in ended to connect again", async () => {
    provider.authenticationError = new Error("401");
    provider.generate = async () => {
      throw provider.authenticationError;
    };
    const model = await codexModel();
    await expect(model.doGenerate({ prompt })).rejects.toThrow(
      /ChatGPT subscription is not signed in/,
    );
  });

  it("names a plan that has run out, in a failed stream too", async () => {
    provider.generate = async () => {
      throw new Error("You've hit your usage limit. Try again at 4:00 PM.");
    };
    const model = await codexModel();
    await expect(model.doGenerate({ prompt })).rejects.toThrow(
      /ChatGPT plan's usage limit was reached\. You've hit your usage limit/,
    );

    provider.stream = async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({
            type: "error",
            error: new Error("usageLimitExceeded"),
          });
          controller.close();
        },
      }),
    });
    const result = await model.doStream({ prompt });
    const reader = result.stream.getReader();
    const first = await reader.read();
    expect((first.value as { error: Error }).error.message).toMatch(
      /usage limit was reached/,
    );
  });

  it("leaves every other failure as it is", async () => {
    const failure = new Error("The model is overloaded.");
    provider.generate = async () => {
      throw failure;
    };
    const model = await codexModel();
    await expect(model.doGenerate({ prompt })).rejects.toBe(failure);
  });
});
