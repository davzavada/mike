# ChatGPT subscriptions

A deployment can let each person run OpenAI models on their own ChatGPT plan
(Plus, Pro, Business or Enterprise) instead of an API key. It is off by
default. It is the OpenAI counterpart of
[Claude subscriptions](claude-subscription.md) and works the same way from
the person's side.

## What it does

With `CHATGPT_SUBSCRIPTION=on`, Settings → API Keys shows a ChatGPT
Subscription section. The person clicks Connect, opens OpenAI's sign-in page
from the link, signs in and enters the code the section shows. From then on
the `gpt-*` models answer through that person's plan, and usage counts
against that plan's limits.

Which credential answers an OpenAI request:

1. a key the person saved (personal work) or their organization saved
   (organization work);
2. otherwise the person's own subscription, when connected;
3. otherwise the deployment's `OPENAI_API_KEY`.

A subscription is always the acting person's own. It is never shared with
other users, and an organization cannot provide one.

OpenAI lets an account sign in with a device code only where that is allowed:
in the account's ChatGPT security settings, or by the workspace's
administrator. Where it is not, OpenAI refuses the code and the section says
so.

## How it works

The backend runs Codex, the binary published by OpenAI and installed with
`@openai/codex`, once per request:

- Each person has a Codex home directory, `CHATGPT_CODEX_DATA_DIR/<user id>`.
  Codex performs the device-code sign-in with OpenAI and stores its
  credentials there (`backend/src/lib/codex/auth.ts`). The backend passes on
  the link and the code. It does not read, copy or log the credentials, and
  keeps only a marker file (`mike-connection.json`) with the account email
  and plan that Codex reports.
- Codex is a coding agent. All of its own tools are switched off: the shell,
  file edits, its code runner, images, subagents, apps, plugins, skills,
  memories and web search (`CODEX_CHAT_CONFIG` in
  `backend/src/lib/codex/config.ts`). It also runs read-only and never asks
  for approval. Mike's tools reach it as an MCP server on the backend's
  loopback interface, protected by a token made for that one request, and
  each call runs through the same code as with any other provider
  (`backend/src/lib/llm/codex.ts`).
- Codex's model catalog decides how tools are offered to each model. For
  current models that is a JavaScript runner of Codex's own, in which other
  tools stay hidden until the model looks for them. Mike gives Codex a copy
  of its own catalog with that mode switched off (`CODEX_MODEL_OVERRIDES`,
  written to `CHATGPT_CODEX_DATA_DIR/catalog/models.json` when the first
  request arrives), so the model gets Mike's tools directly, with Mike's
  descriptions.
- Mike's system prompt replaces Codex's own instructions.
- The subprocess environment is built from scratch. The deployment's
  provider keys are never passed to it, and only a ChatGPT sign-in is
  accepted (`forced_login_method`), so Codex cannot fall back to an API key.
- Mike sends the whole conversation on each turn. Codex keeps no thread,
  history or memory between requests, and its analytics, feedback and update
  check are off.
- Mike asks for the summary of the model's reasoning, as it does through the
  API.

## Plan usage

Once a subscription is connected, the section shows how much of the plan is
used: the session (five hours on current plans) and the week, with the time
each resets. The figures are OpenAI's. Mike starts Codex in the person's
directory and asks it for the account's rate limits
(`backend/src/lib/codex/usage.ts`); no prompt goes to a model, so reading
them uses none of the plan. An answer is kept for a minute.

## Deadlines and waiting

A chat turn has the same silence limits as with any other provider
(`STREAM_FIRST_CHUNK_TIMEOUT_MS`, `STREAM_CHUNK_TIMEOUT_MS`,
`STREAM_IDLE_TIMEOUT_MS`), counted from the start of its Codex process. Time
a tool takes inside Codex does not count
(`backend/src/lib/llm/providerDeadlines.ts`).

When every slot is taken, further requests wait. The wait counts against no
limit: a waiting turn starts when a slot is free, and a waiting chat turn
starts before waiting one-shot calls. Raise `CHATGPT_CODEX_MAX_CONCURRENCY`
if turns wait noticeably. The slots are separate from Claude Code's.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `CHATGPT_SUBSCRIPTION` | off | `on` enables the feature. |
| `CHATGPT_CODEX_DATA_DIR` | `~/.mike/codex` | Where the per-user directories live. Mount a volume here in a container. |
| `CHATGPT_CODEX_MAX_CONCURRENCY` | 3 | Codex processes answering at once (1–16). Further requests wait. |
| `CHATGPT_CODEX_EXECUTABLE` | the package's binary | Path to another copy of the published binary. |

The data directory holds live sign-ins. Treat it, and any backup of it, like
a credential store.

The Codex binary adds roughly 400 MB to the backend image.

## Limits

- OpenAI's web search tool is not available on this path. Mike's own web
  search (`docs/web-search.md`) works.
- The input of one tool call is limited to 1 MiB (the limit of the local
  tool server). A larger call fails.
- A turn that uses up its tool-call rounds gets a refusal for every further
  call and ends with what the model writes then. Through the API the turn is
  stopped and a notice added instead.
- Three tools for reading MCP resources stay offered to the model. Mike's
  tool server has no resources, so they return nothing.
- When a sign-in expires or is revoked, the next request fails with "Your
  ChatGPT subscription is not signed in"; the person reconnects in Settings.

## Checking a new Codex version

`@openai/codex` is pinned to an exact version, because what Codex offers the
model is decided by its feature flags and its model catalog, and both change
between versions. A new tool that this configuration does not switch off
would run on the server. Before raising the version:

1. Run `codex features list` and `codex debug models` with the new binary
   and compare them with the old one's. Look for new features that are on by
   default and for new catalog fields that name tools.
2. Point Codex at a local stand-in for the Responses API
   (`-c model_provider=…` with a `model_providers.<id>.base_url` of your
   own) and start a chat turn through `createCodexModel`. Read the request
   Codex sends: the `instructions` must be Mike's system prompt, and the
   tools must be only `mcp__mike` and the three MCP-resource tools.
3. Add what is needed to `CODEX_CHAT_CONFIG` or `CODEX_MODEL_OVERRIDES` and
   repeat until the request is clean.
4. Check the sign-in in Settings and one real chat turn with a tool call.

The configuration for 0.175.0 was read off such requests. It was not run
against OpenAI's service with a signed-in account before the feature was
merged; do step 4 before relying on it.

## OpenAI's terms

Read OpenAI's terms and the Codex documentation before enabling this for
anyone but yourself. The pages on Codex sign-in neither allow nor forbid
running the Codex CLI's sign-in inside a server application for its users.
OpenAI's own programme for signing in to third-party applications with
ChatGPT covers applications that run on the person's machine, not hosted
ones, and the Codex documentation warns against exposing Codex execution in
untrusted or public environments. Whether a deployment like this one is
acceptable is a question for OpenAI, not for this document.
