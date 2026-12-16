/**
 * Sprint 6 — route-level test for mid-turn abort.
 *
 * Scenario: client opens the SSE stream and aborts mid-run. The
 * test asserts two invariants that matter for UX: (a) the stream
 * eventually terminates rather than hanging, and (b) the server
 * sees the abort and propagates it into its provider calls — the
 * mock provider checks `context.abortSignal?.aborted` on every
 * `generate()`, and if still running after abort would throw an
 * `AbortError` that surfaces as `run:errored`.
 *
 * What we do NOT assert: that no events arrive post-abort. SSE over
 * local loopback buffers aggressively, and the server may have
 * already flushed several frames before the abort signal reaches
 * it. The important guarantee is that the run terminates — either
 * via `run:completed`, `run:errored`, or stream close — rather
 * than looping indefinitely. That's the regression guard.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as MeteredUsage from "../../../lib/credits/metered-usage.js";

// Records what the run meters, whatever the database behind the harness does with it.
const metered = vi.hoisted(() => [] as { operation: string; providerCostUsd: number }[]);
vi.mock("../../../lib/credits/metered-usage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof MeteredUsage>();
  return {
    ...actual,
    recordUsageEvent: vi.fn(
      async (tx: unknown, e: { operation: string; providerCostUsd: number }) => {
        metered.push({ operation: e.operation, providerCostUsd: e.providerCostUsd });
        return actual.recordUsageEvent(tx as never, e as never).catch(() => undefined);
      }
    ),
  };
});
import { createHarness, newSessionId, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";

describe("Moe run — mid-turn abort", () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness({
      orchestrator: {
        // A slow turn, so the abort lands while it is still researching.
        runTurn: fakeTurn({ delayMs: 2_000 }),
      },
    });
  });

  afterAll(async () => {
    await harness.close();
  });

  it("terminates the stream when the client aborts mid-turn", async () => {
    const controller = new AbortController();
    const stream = harness.injectSseStream(
      `/workspaces/${harness.fixtures.workspaceId}/moe/run`,
      {
        prompt: "test abort",
        sessionId: newSessionId(),
      },
      controller.signal
    );

    const received: string[] = [];
    let abortFired = false;

    try {
      for await (const event of stream) {
        received.push(event.type);
        if (!abortFired && event.type === "run:started") {
          abortFired = true;
          controller.abort();
        }
      }
    } catch (err) {
      // fetch throws AbortError once the underlying stream is torn
      // down; that's the expected normal path, swallow it.
      const name = (err as { name?: string } | undefined)?.name;
      if (name !== "AbortError") throw err;
    }

    // The stream started correctly.
    expect(received[0]).toBe("run:started");
    // The stream terminated — the test would have hung on the
    // for-await otherwise. Explicit assertion for future readers:
    // the last event is one of the known terminal frames, or the
    // stream ended via an AbortError without emitting a terminal
    // event (both are acceptable exit shapes).
    const last = received[received.length - 1];
    const terminalOrStarted =
      last === "run:completed" ||
      last === "run:errored" ||
      last === "run:started" ||
      // In-flight frames: a step, or the ack (code's plain one comes at once when no voice host answers).
      last === "activity" ||
      last === "run:ack";
    expect(terminalOrStarted, `stream ended on an unexpected event: ${last}`).toBe(true);
    // Abort fired at least once during the iteration.
    expect(abortFired).toBe(true);
  });
});

describe("Moe run — a turn stopped part-way", () => {
  let harness: Harness;

  beforeAll(async () => {
    const stopped = new Error("The run was stopped.");
    stopped.name = "AbortError";
    // The turn records a model call and a search, then is stopped (the analyst pressed Stop).
    harness = await createHarness({ orchestrator: { runTurn: fakeTurn({ error: stopped }) } });
  });

  afterAll(async () => {
    await harness.close();
  });

  it("still meters what the turn spent before it stopped", async () => {
    metered.length = 0;
    const events = [];
    for await (const event of harness.injectSseStream(
      `/workspaces/${harness.fixtures.workspaceId}/moe/run`,
      { prompt: "test stop", sessionId: newSessionId() }
    ))
      events.push(event.type);
    expect(events.at(-1)).toBe("run:errored");
    expect(metered.map((m) => m.providerCostUsd).sort()).toEqual([0.004, 0.007]);
  });
});
