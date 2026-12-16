/**
 * Moe run — a run the analyst stopped must say so (Fix: stop_reason).
 *
 * Pressing Stop sets a cross-instance cancel key (routes/moe/cancel.ts,
 * which also writes `stop_reason = 'cancelled'` on the row). The
 * producer notices at its next poll and aborts — and its abort finalize
 * is the authoritative close, so it used to overwrite that reason with
 * the null of a run that ended for no stated reason. After a reload the
 * web app saw `status: "aborted", stop_reason: null` for a user stop and
 * for a dropped connection alike, and told an analyst who had pressed
 * Stop that they had navigated away.
 *
 * These cases pin the producer's half: it labels an abort 'cancelled'
 * when — and only when — it saw the cancel signal. `persistence.test.ts`
 * pins the other half (a finalize with no reason of its own leaves the
 * row's reason alone).
 *
 * Hermetic: a fake Redis stands in for the cancel key, and the cancel is
 * issued the way another instance's cancel route would — by setting the
 * key — so no cancel route, socket or database is involved. The
 * non-cancel abort is driven through the turn rather than by dropping
 * the client: the harness's SSE client is a `fetch` over loopback whose
 * abort never reaches the hijacked reply, so the server would go on
 * generating (see run-abort.test.ts, which asserts only that the client
 * side terminates).
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type * as Persistence from "../persistence.js";

/** What every `finalizeRun` this run makes was asked to write. */
const finalized = vi.hoisted(() => [] as Array<{ status: string; stopReason: string | null }>);
vi.mock("../persistence.js", async (importOriginal) => {
  const actual = await importOriginal<typeof Persistence>();
  return {
    ...actual,
    finalizeRun: vi.fn(
      async (
        db: Parameters<typeof actual.finalizeRun>[0],
        ctx: Parameters<typeof actual.finalizeRun>[1],
        input: Parameters<typeof actual.finalizeRun>[2]
      ) => {
        finalized.push({ status: input.status, stopReason: input.stopReason });
        return actual.finalizeRun(db, ctx, input);
      }
    ),
  };
});

import { createHarness, newSessionId, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";

/** The grace coordinator's keyspace (lib/run-grace.ts). */
const CANCEL_PREFIX = "blitz-sse-cancel:";

/**
 * Enough ioredis for the grace coordinator (set/get/del) and the SSE
 * event store's fire-and-forget pipeline (multi → xadd → expire → exec).
 */
function makeFakeRedis() {
  const store = new Map<string, string>();
  const pipeline = {
    xadd: () => pipeline,
    expire: () => pipeline,
    exec: async () => [],
  };
  const redis = {
    async set(key: string, value: string) {
      store.set(key, value);
      return "OK";
    },
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async del(key: string) {
      return store.delete(key) ? 1 : 0;
    },
    multi: () => pipeline,
  };
  return { redis: redis as unknown as FastifyInstance["redis"], store };
}

describe("Moe run — stop reason of an aborted run", () => {
  /** Grace on, a long turn: the cancel lands while it is still researching. */
  let cancelled: Harness;
  /** Grace on, a turn that is stopped for a reason of its own. */
  let interrupted: Harness;
  let store: Map<string, string>;
  const previousResume = process.env.MOE_SSE_RESUME;

  beforeAll(async () => {
    // The cancel signal only exists when resume/grace is on — the cancel
    // route answers 503 otherwise.
    process.env.MOE_SSE_RESUME = "1";
    const fake = makeFakeRedis();
    store = fake.store;
    cancelled = await createHarness({
      redis: fake.redis,
      orchestrator: { runTurn: fakeTurn({ delayMs: 20_000 }) },
    });
    const stopped = new Error("The run was stopped.");
    stopped.name = "AbortError";
    interrupted = await createHarness({
      redis: makeFakeRedis().redis,
      orchestrator: { runTurn: fakeTurn({ error: stopped }) },
    });
  });

  afterAll(async () => {
    await cancelled.close();
    await interrupted.close();
    if (previousResume === undefined) delete process.env.MOE_SSE_RESUME;
    else process.env.MOE_SSE_RESUME = previousResume;
  });

  /** Wait for the producer's finalize, which outlives the stream. */
  async function waitForFinalize(timeoutMs: number) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (finalized.length > 0) return finalized[0];
      await new Promise((r) => setTimeout(r, 100));
    }
    return null;
  }

  it("labels a run the analyst stopped 'cancelled'", { timeout: 30_000 }, async () => {
    finalized.length = 0;
    const stream = cancelled.injectSseStream(
      `/workspaces/${cancelled.fixtures.workspaceId}/moe/run`,
      { prompt: "stop me", sessionId: newSessionId() }
    );

    for await (const event of stream) {
      if (event.type === "run:started") {
        // What POST …/run/:runId/cancel does on whichever instance the
        // analyst's click reached: set the cross-instance cancel key of the
        // turn that owns the run (every frame carries the turn's round id).
        store.set(CANCEL_PREFIX + String(event.runId) + ":" + String(event.roundId), "1");
      }
      if (event.type === "run:errored" || event.type === "run:completed") break;
    }

    const finalize = await waitForFinalize(10_000);
    expect(finalize).toEqual({ status: "aborted", stopReason: "cancelled" });
  });

  it("leaves an abort with no cancel signal unlabelled", { timeout: 30_000 }, async () => {
    finalized.length = 0;
    // The run is aborted for some other reason — a grace deadline on an
    // abandoned run, a shutdown, a provider abort. Nobody pressed Stop,
    // so it must not claim they did.
    const stream = interrupted.injectSseStream(
      `/workspaces/${interrupted.fixtures.workspaceId}/moe/run`,
      { prompt: "walk away", sessionId: newSessionId() }
    );
    for await (const event of stream) {
      if (event.type === "run:errored" || event.type === "run:completed") break;
    }

    const finalize = await waitForFinalize(10_000);
    expect(finalize).toEqual({ status: "aborted", stopReason: null });
  });
});
