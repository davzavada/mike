/**
 * Which credential answers an OpenAI request when the person has connected a
 * ChatGPT subscription: a saved key first, then the subscription, then the
 * deployment's key. No network and no Codex process.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createCodexModel } = vi.hoisted(() => ({
  createCodexModel: vi.fn(),
}));

vi.mock("./codex", () => ({ createCodexModel }));

import { completeWithProvider } from "./providers";

const SUBSCRIPTION = { homeDir: "/data/codex/user-dir" };

function openAiResponse() {
  return Response.json({
    id: "resp_1",
    object: "response",
    created_at: 1,
    status: "completed",
    model: "gpt-6-astra",
    output: [
      {
        type: "message",
        id: "msg_1",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "from the API", annotations: [] }],
      },
    ],
    usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
  });
}

async function subscriptionModel() {
  const { MockLanguageModelV3 } = await import("ai/test");
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: "text", text: "from the subscription" }],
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
    }),
  });
}

describe("ChatGPT subscription precedence", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    fetchMock = vi.fn().mockResolvedValue(openAiResponse());
    vi.stubGlobal("fetch", fetchMock);
    createCodexModel.mockReset();
    createCodexModel.mockResolvedValue(await subscriptionModel());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("runs on the subscription when no key is saved", async () => {
    await expect(
      completeWithProvider({
        model: "gpt-6-astra",
        user: "hello",
        apiKeys: { codex: SUBSCRIPTION },
      }),
    ).resolves.toBe("from the subscription");
    expect(createCodexModel).toHaveBeenCalledWith({
      modelId: "gpt-6-astra",
      homeDir: SUBSCRIPTION.homeDir,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["user", "org"] as const)(
    "a key saved by the %s takes precedence",
    async (origin) => {
      await expect(
        completeWithProvider({
          model: "gpt-6-astra",
          user: "hello",
          apiKeys: {
            openai: "sk-saved",
            keySources: { openai: origin },
            codex: SUBSCRIPTION,
          },
        }),
      ).resolves.toBe("from the API");
      expect(createCodexModel).not.toHaveBeenCalled();
    },
  );

  it("is preferred to the deployment's key", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-deployment");
    await expect(
      completeWithProvider({
        model: "gpt-6-astra",
        user: "hello",
        apiKeys: {
          openai: "sk-deployment",
          keySources: { openai: "env" },
          codex: SUBSCRIPTION,
        },
      }),
    ).resolves.toBe("from the subscription");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never answers for a person who has not connected one", async () => {
    await expect(
      completeWithProvider({
        model: "gpt-6-astra",
        user: "hello",
        apiKeys: {},
      }),
    ).rejects.toThrow(/API key is not configured/);
    expect(createCodexModel).not.toHaveBeenCalled();
  });

  it("does not answer for another provider's models", async () => {
    await expect(
      completeWithProvider({
        model: "claude-opus-5-5",
        user: "hello",
        apiKeys: { codex: SUBSCRIPTION },
      }),
    ).rejects.toThrow(/API key is not configured/);
    expect(createCodexModel).not.toHaveBeenCalled();
  });

  it("stays off when the person switched the provider off", async () => {
    await expect(
      completeWithProvider({
        model: "gpt-6-astra",
        user: "hello",
        apiKeys: { disabledProviders: ["openai"], codex: SUBSCRIPTION },
      }),
    ).rejects.toThrow(/turned off/);
    expect(createCodexModel).not.toHaveBeenCalled();
  });
});
