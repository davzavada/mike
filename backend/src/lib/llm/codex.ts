// GPT models on a person's own ChatGPT subscription, through the Codex CLI
// (docs/chatgpt-subscription.md).
//
// Codex is an agent: it runs its own tool loop inside one model call, instead
// of handing tool calls back to the AI SDK step by step. Mike's tools are
// therefore offered to it as an MCP server on this process's loopback
// interface, and each call comes back into this process, where the usual
// runTools path executes it. Codex's own tools (shell, file edits, web) are
// all switched off: the process runs on the server, next to other people's
// data (CODEX_CHAT_CONFIG in lib/codex/config.ts).
import type { LanguageModel, LanguageModelMiddleware } from "ai" with {
  "resolution-mode": "import",
};

import {
  CODEX_BASE_CONFIG,
  CODEX_CHAT_CONFIG,
  codexEnv,
  codexExecutable,
  codexMaxConcurrency,
  codexModelCatalog,
} from "../codex/config";
import { UserFacingError } from "../userFacingError";
import { createAgentSlots } from "./agentSlots";
import type { ClaudeCodeRequest, ClaudeCodeTools } from "./claudeCode";
import { ProviderConfigurationError } from "./providerErrors";

/** MCP server name; Codex offers the tools in the `mcp__mike` namespace. */
export const CODEX_TOOL_SERVER = "mike";

/**
 * What a chat request hands an agent model: its system prompt, tools and
 * deadlines. The same for every agent (aiSdk.ts builds one kind).
 */
export type CodexRequest = ClaudeCodeRequest;

type SdkModel = Exclude<LanguageModel, string>;
type CodexProvider = typeof import("ai-sdk-provider-codex-cli", {
  with: { "resolution-mode": "import" },
});

/** One slot per Codex process (agentSlots.ts). */
const slots = createAgentSlots(codexMaxConcurrency);

/** Codex's own error codes for a plan that has run out. */
const USAGE_LIMIT_RE =
  /usage ?limit|usageLimitExceeded|rate ?limit|rateLimitExceeded|sessionBudgetExceeded/i;

/**
 * Failures the person can act on, in words that say how. Everything else
 * keeps its identity for the shared provider-error handling.
 */
function subscriptionError(
  error: unknown,
  isAuthenticationError: (error: unknown) => boolean,
): unknown {
  const message = error instanceof Error ? error.message : "";
  if (
    isAuthenticationError(error) ||
    /unauthorized|not (logged|signed) in|401/i.test(message)
  ) {
    return new ProviderConfigurationError(
      "Your ChatGPT subscription is not signed in. Connect it again in Settings → API Keys.",
      { cause: error },
    );
  }
  if (USAGE_LIMIT_RE.test(message)) {
    return new UserFacingError(
      `Your ChatGPT plan's usage limit was reached. ${message}`.trim(),
      { cause: error },
    );
  }
  return error;
}

/**
 * The subprocess environment. The provider lays these over a copy of this
 * process's whole environment and has no way to leave a variable out, so
 * every variable Codex is not meant to see is emptied instead: the
 * deployment's keys and database credentials never reach it, and an
 * OPENAI_API_KEY can never take the place of the person's subscription.
 */
export function codexSubprocessEnv(homeDir: string): Record<string, string> {
  const allowed = codexEnv(homeDir);
  const env: Record<string, string> = {};
  for (const name of Object.keys(process.env)) {
    if (!(name in allowed)) env[name] = "";
  }
  return { ...env, ...allowed };
}

/**
 * Ask for the summary of the model's reasoning. Codex's catalog asks for
 * none: the stream then carries nothing for as long as the model thinks, and
 * providerDeadlines ends a long thought as a provider that stopped
 * responding.
 */
function summarizedReasoning(): LanguageModelMiddleware {
  return {
    transformParams: async ({ params }) => {
      // Codex has no level below "low", and none that switches reasoning
      // off: without a level it runs the model's own default.
      const reasoning =
        params.reasoning === "none"
          ? undefined
          : params.reasoning === "minimal"
            ? "low"
            : params.reasoning;
      return {
        ...params,
        reasoning,
        providerOptions: {
          ...params.providerOptions,
          "codex-app-server": {
            summary: "auto",
            ...params.providerOptions?.["codex-app-server"],
          },
        },
      };
    },
  };
}

const TOOL_TIMEOUT_SECONDS = 60 * 60;

/** What a tool answers once the turn has used up its tool calls. */
const TOOL_LIMIT_NOTICE =
  "The limit of tool calls for this answer is reached. Do not call another tool: answer now with what you have, and say what is left undone.";

/**
 * Mike's tools as the provider's MCP server takes them. Each tool keeps its
 * JSON Schema exactly as Mike declares it. Codex has no limit on tool-call
 * rounds to set, and makes one call per round, so the calls are counted
 * here: past `maxCalls` a tool answers with a notice instead of running.
 */
function toolServer(
  codex: CodexProvider,
  tools: ClaudeCodeTools,
  maxCalls: number,
) {
  let calls = 0;
  return codex.createSdkMcpServer({
    name: CODEX_TOOL_SERVER,
    tools: tools.schemas.map((schema) => ({
      name: schema.function.name,
      description: schema.function.description ?? "",
      inputSchema: {
        ...schema.function.parameters,
        type: "object" as const,
      },
      execute: async (input: unknown) => {
        calls += 1;
        if (calls > maxCalls) throw new Error(TOOL_LIMIT_NOTICE);
        const { text, isError } = await slots.runTool(() =>
          tools.run({
            name: schema.function.name,
            input: (input ?? {}) as Record<string, unknown>,
          }),
        );
        // The MCP server reports a thrown error to the model as the call's
        // failure, which is what a tool's own error is.
        if (isError) throw new Error(text);
        return text;
      },
    })),
  });
}

type StreamPart = { type: string; [key: string]: unknown };

/**
 * A model that answers one request through the given person's Codex.
 * Built per request, because the request's tools travel with it.
 */
export async function createCodexModel(
  target: { modelId: string; homeDir: string },
  request: CodexRequest = {},
): Promise<SdkModel> {
  const [codex, { wrapLanguageModel }] = await Promise.all([
    import("ai-sdk-provider-codex-cli"),
    import("ai"),
  ]);
  const maxCalls = Math.min(100, Math.max(1, request.maxTurns ?? 1));
  // Every call gets a Codex process, and a tool server, of its own: nothing
  // is kept between requests, Mike holds the conversation and sends it each
  // turn. `close` ends both.
  const fresh = async () => {
    const catalog = await codexModelCatalog();
    const server = request.tools
      ? toolServer(codex, request.tools, maxCalls)
      : null;
    const provider = codex.createCodexAppServer({
      defaultSettings: {
        codexPath: codexExecutable(),
        cwd: target.homeDir,
        env: codexSubprocessEnv(target.homeDir),
        // Its warnings are about settings it does not use; errors still throw.
        logger: false,
        // Nothing asks for approval (there is nothing left to approve), and
        // anything that would is refused without a prompt.
        approvalPolicy: "never",
        sandboxPolicy: "read-only",
        autoApprove: false,
        threadMode: "stateless",
        // Replaces Codex's own instructions, which are a coding agent's.
        ...(request.systemPrompt !== undefined
          ? { baseInstructions: request.systemPrompt }
          : {}),
        ...(server ? { mcpServers: { [CODEX_TOOL_SERVER]: server } } : {}),
        configOverrides: {
          ...CODEX_BASE_CONFIG,
          ...CODEX_CHAT_CONFIG,
          model_catalog_json: catalog,
          ...(server
            ? {
                // The tools are Mike's own; each call is checked where it
                // runs (toAgentTools), not by a prompt from Codex.
                [`mcp_servers.${CODEX_TOOL_SERVER}.default_tools_approval_mode`]:
                  "approve",
                // Codex gives a tool a minute by default; Mike's tools read
                // and write whole documents and have deadlines of their own.
                [`mcp_servers.${CODEX_TOOL_SERVER}.tool_timeout_sec`]:
                  TOOL_TIMEOUT_SECONDS,
              }
            : {}),
        },
      },
    });
    let closed = false;
    return {
      model: provider(target.modelId),
      close: () => {
        if (closed) return;
        closed = true;
        void provider.close().catch(() => {});
      },
    };
  };
  const processPerCall: LanguageModelMiddleware = {
    wrapGenerate: async ({ params }) => {
      const { model, close } = await fresh();
      try {
        return await model.doGenerate(params);
      } finally {
        close();
      }
    },
    wrapStream: async ({ params }) => {
      const { model, close } = await fresh();
      try {
        const result = await model.doStream(params);
        const reader = result.stream.getReader();
        // The process lives as long as its stream: it is ended when the
        // stream ends, fails or is cancelled.
        const stream = new ReadableStream<StreamPart>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                close();
                controller.close();
              } else {
                controller.enqueue(value as StreamPart);
              }
            } catch (error) {
              close();
              controller.error(error);
            }
          },
          async cancel(reason) {
            try {
              await reader.cancel(reason);
            } finally {
              close();
            }
          },
        });
        return { ...result, stream } as typeof result;
      } catch (error) {
        close();
        throw error;
      }
    },
  };
  // Stands for the model's identity only; processPerCall answers the calls.
  const unreachable = async (): Promise<never> => {
    throw new Error("Codex calls are answered by a process of their own.");
  };
  const identity = {
    specificationVersion: "v4" as const,
    provider: "codex-app-server",
    modelId: target.modelId,
    supportedUrls: {},
    doGenerate: unreachable,
    doStream: unreachable,
  };
  return wrapLanguageModel({
    model: identity,
    // Outermost first: a call waits for its slot before its deadlines start.
    middleware: [
      summarizedReasoning(),
      slots.limit(
        (error) => subscriptionError(error, codex.isAuthenticationError),
        request.onWaiting,
      ),
      ...(request.deadlines ? [request.deadlines] : []),
      processPerCall,
    ],
  }) as SdkModel;
}
