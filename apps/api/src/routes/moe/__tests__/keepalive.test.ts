/**
 * Sprint 36 hardening — SSE keepalive heartbeat.
 *
 * Long research / skill runs go minutes between text deltas while a
 * skill executes. An LB or proxy idle timeout would cull the
 * connection mid-run unless the server keeps the socket warm. The
 * orchestrator writes a `: ping` SSE *comment* frame on a fixed
 * interval (15s in production; the route accepts a `keepaliveIntervalMs`
 * override via `OrchestratorRouteOptions` so this test can observe a
 * ping in a few ms instead of waiting 15 real seconds).
 *
 * A comment frame is deliberately NOT a `data:` event — the browser's
 * EventSource and our own SSE parser only dispatch `data:` lines — so
 * the heartbeat never reaches an app handler and can't perturb event
 * semantics. That's also why this test reads the RAW response bytes
 * rather than going through `injectSseStream`, whose parser drops
 * comment frames (`if (frame.startsWith("data:"))`).
 *
 * The scenario mirrors a stalled skill: a `MockProvider` with
 * `generateDelayMs` holds the single turn open with zero deltas long
 * enough for several heartbeats to fire. We assert:
 *   (a) the stream opened (`data: ... run:started`),
 *   (b) at least one `: ping` comment was written during the gap,
 *   (c) the run still completed (`data: ... run:completed`) — proving
 *       the heartbeat coexists with normal events,
 *   (d) the read loop terminated rather than hanging — proving the
 *       interval was cleared in the handler's `finally` (a leaked
 *       interval would keep writing `: ping` and the body would never
 *       end).
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, newSessionId, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";

describe("Moe run — SSE keepalive heartbeat", () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness({
      orchestrator: {
        // Hold the single turn open ~80ms with no text deltas — the
        // "skill is running, nothing to stream yet" gap that an idle
        // timeout would otherwise cull.
        runTurn: fakeTurn({ delayMs: 80 }),
        // 5ms heartbeat → ~10+ pings fit inside the 80ms gap. Real
        // deployments use the 15_000ms default.
        keepaliveIntervalMs: 5,
      },
    });
  });

  afterAll(async () => {
    await harness.close();
  });

  it("writes : ping comment frames during a silent gap and still completes", async () => {
    // Hit the server directly so we see the raw byte stream — the
    // harness's injectSseStream parser discards comment frames, which
    // are exactly what we're here to assert.
    const response = await fetch(
      `${harness.baseUrl}/workspaces/${harness.fixtures.workspaceId}/moe/run`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-test-user-id": harness.fixtures.userId,
          "x-test-clerk-org-id": harness.fixtures.clerkOrgId,
        },
        body: JSON.stringify({
          prompt: "Run something that stalls quietly.",
          sessionId: newSessionId(),
        }),
      }
    );
    expect(response.ok).toBe(true);
    expect(response.body).not.toBeNull();

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let raw = "";
    // The read loop terminates when the server ends the stream. A
    // leaked keepalive interval (no clearInterval in finally) would
    // keep the socket open and writing pings forever, so reaching
    // `done` is itself the (d) assertion.
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      raw += decoder.decode(value, { stream: true });
    }
    reader.releaseLock();

    // (b) at least one heartbeat fired during the gap.
    const pingFrames = raw.split("\n\n").filter((f) => f.trim() === ": ping");
    expect(
      pingFrames.length,
      `expected >=1 ": ping" comment frame during the ${80}ms gap, got ${pingFrames.length}.\nraw:\n${raw}`
    ).toBeGreaterThanOrEqual(1);

    // (a) + (c) the heartbeat coexists with the normal data events:
    // the stream opened and the run still reached completion.
    expect(raw).toContain('data: {"type":"run:started"');
    expect(raw).toContain('"type":"run:completed"');

    // Inc 8.6a — every data frame carries a monotonic `id:` line (the
    // Last-Event-ID resume seam for Inc 8.7); the first frame is id 1.
    expect(raw).toMatch(/id: 1\ndata: \{"type":"run:started"/);
  });
});
