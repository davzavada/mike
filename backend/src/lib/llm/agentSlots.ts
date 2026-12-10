// Slots for models that answer through an agent CLI of their own (Claude
// Code in claudeCode.ts, Codex in codex.ts). Each kind of agent has its own
// set: a process is started per call, and the set bounds how many run at once.
import { AsyncLocalStorage } from "node:async_hooks";

import type { LanguageModelMiddleware } from "ai" with {
  "resolution-mode": "import",
};

import { abortable } from "../abortable";
import { streamRunDeadlines } from "../runtimeConfig";

type Waiter = {
  start: () => void;
  onAbort: () => void;
  /** Someone is watching this answer arrive (a streamed chat turn). */
  interactive: boolean;
};

/** How often a turn that waits for a slot reports that it still does. */
const SLOT_WAIT_REPORT_MS = 30_000;

export type AgentSlots = {
  /**
   * The middleware that makes each call wait for a slot and hold it for as
   * long as its process lives. `mapError` turns the agent's failures into
   * the ones the person can act on.
   */
  limit: (
    mapError: (error: unknown) => unknown,
    onWaiting?: () => void,
  ) => LanguageModelMiddleware;
  /** Runs one of Mike's tools on behalf of a process that holds a slot. */
  runTool: <T>(run: () => Promise<T>) => Promise<T>;
};

/** One set of slots, `maxConcurrency()` wide. */
export function createAgentSlots(maxConcurrency: () => number): AgentSlots {
  const waiters: Waiter[] = [];
  let running = 0;

  // Set while one of Mike's tools runs on behalf of an agent process. A
  // request made from inside it (a delegated subagent) belongs to a turn that
  // already holds a slot; making it wait for another could leave every slot
  // held by a parent waiting on its own child.
  const insideToolCall = new AsyncLocalStorage<true>();

  /**
   * One slot per agent process. Each is a full CLI with its own memory, so
   * a burst of requests queues here instead of exhausting the host. Returns
   * the function that gives the slot back.
   */
  async function acquireSlot(
    signal: AbortSignal | undefined,
    interactive: boolean,
    onWaiting?: () => void,
  ): Promise<() => void> {
    if (insideToolCall.getStore()) return () => {};
    // Every slot is held by a call with deadlines of its own, so one will come
    // back. Saying so keeps a queued turn from being ended as an idle one.
    const waiting = onWaiting
      ? setInterval(onWaiting, SLOT_WAIT_REPORT_MS)
      : undefined;
    waiting?.unref?.();
    try {
      await waitForSlot(signal, interactive);
    } finally {
      clearInterval(waiting);
    }
    return releaseSlot;
  }

  function waitForSlot(
    signal: AbortSignal | undefined,
    interactive: boolean,
  ): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (running < maxConcurrency()) {
      running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        interactive,
        start: () => {
          signal?.removeEventListener("abort", waiter.onAbort);
          resolve();
        },
        onAbort: () => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) waiters.splice(index, 1);
          reject(signal?.reason);
        },
      };
      signal?.addEventListener("abort", waiter.onAbort, { once: true });
      // One-shot work (table cells, titles) arrives in bursts and nobody
      // watches it arrive. A chat turn is watched, and its wait here counts
      // against its first-output deadline, so it goes ahead of that work.
      const firstOneShot = interactive
        ? waiters.findIndex((queued) => !queued.interactive)
        : -1;
      if (firstOneShot >= 0) waiters.splice(firstOneShot, 0, waiter);
      else waiters.push(waiter);
    });
  }

  function releaseSlot(): void {
    const next = waiters.shift();
    // The slot passes straight to the next waiter, so `running` is unchanged.
    if (next) next.start();
    else running -= 1;
  }

  function limit(
    mapError: (error: unknown) => unknown,
    onWaiting?: () => void,
  ): LanguageModelMiddleware {
    return {
      wrapGenerate: async ({ model, params }) => {
        const giveBack = await acquireSlot(params.abortSignal, false);
        // A streamed turn is bounded by providerDeadlines; a one-shot call has
        // no stream to time, and unlike an HTTP request no transport timeout
        // either. Without a limit, a process that hangs keeps its slot for
        // good, and once every slot is held no request of this kind is answered
        // again. The clock starts with the process, not with the wait above.
        const limitMs = streamRunDeadlines().idleMs;
        const controller = new AbortController();
        const forwardAbort = () => controller.abort(params.abortSignal?.reason);
        if (params.abortSignal?.aborted) forwardAbort();
        else
          params.abortSignal?.addEventListener("abort", forwardAbort, {
            once: true,
          });
        // The answer arrives in one piece, so this is its first-chunk deadline:
        // the wording is what marks a provider that stopped responding.
        const timer = setTimeout(
          () =>
            controller.abort(
              new DOMException(
                `First chunk timeout of ${limitMs}ms exceeded`,
                "TimeoutError",
              ),
            ),
          limitMs,
        );
        timer.unref?.();
        try {
          controller.signal.throwIfAborted();
          // abortable: the slot comes back even if the process outlives its
          // abort signal.
          return await abortable(
            Promise.resolve(
              model.doGenerate({ ...params, abortSignal: controller.signal }),
            ),
            controller.signal,
          );
        } catch (error) {
          throw mapError(error);
        } finally {
          clearTimeout(timer);
          params.abortSignal?.removeEventListener("abort", forwardAbort);
          giveBack();
        }
      },
      wrapStream: async ({ doStream, params }) => {
        const giveBack = await acquireSlot(params.abortSignal, true, onWaiting);
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          giveBack();
        };
        try {
          const result = await doStream();
          const reader = result.stream.getReader();
          // The process lives as long as its stream: hold the slot until the
          // stream ends, fails or is cancelled.
          const stream = new ReadableStream<
            Awaited<ReturnType<typeof reader.read>>["value"]
          >({
            async pull(controller) {
              try {
                const { done, value } = await reader.read();
                if (done) {
                  release();
                  controller.close();
                } else if (value.type === "error") {
                  controller.enqueue({
                    ...value,
                    error: mapError(value.error),
                  });
                } else {
                  controller.enqueue(value);
                }
              } catch (error) {
                release();
                controller.error(mapError(error));
              }
            },
            async cancel(reason) {
              release();
              await reader.cancel(reason);
            },
          });
          return { ...result, stream } as typeof result;
        } catch (error) {
          release();
          throw mapError(error);
        }
      },
    };
  }

  return {
    limit,
    runTool: (run) => insideToolCall.run(true, run),
  };
}
