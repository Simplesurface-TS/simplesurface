/**
 * Stop, then send at once (review of PR #915, finding 1, BLOCKER).
 *
 * The analyst presses Stop and sends a follow-up straight away. The run row is keyed by the chat's stable id, so both
 * turns share it. Before the fix the follow-up cleared the chat-wide cancel key before the stopped turn saw it, and the
 * stopped turn's late finalize then wrote 'aborted' (or 'completed') over the row the follow-up now owned: the
 * follow-up was aborted, or its row closed while it still ran.
 *
 * Now each turn owns the row by its round id (moe_runs.round_id). Here the stopped turn must stop within its cancel
 * poll (2 s), and the follow-up must run to its answer with the row still its own.
 *
 * Real Postgres (the round guard is SQL) and a fake Redis (the cancel key); the real cancel route is mounted.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  collectSse,
  createHarness,
  type Harness,
  type SseEvent,
} from "../../../test-utils/inject-sse.js";
import { fakeTurn, type TurnInput } from "../../../test-utils/fake-turn.js";
import type { runAgentTurn } from "../../../moe-next/run.js";
import { registerCancelRoute } from "../cancel.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

/** Enough ioredis for the grace coordinator (set/get/del) and the SSE event store's pipeline. */
function makeFakeRedis() {
  const store = new Map<string, string>();
  const pipeline = { xadd: () => pipeline, expire: () => pipeline, exec: async () => [] };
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
  return redis as unknown as FastifyInstance["redis"];
}

describe.runIf(RUN)("Moe run — Stop, then send at once", () => {
  const orgId = "00000000-0000-0000-0000-0000000009e1";
  const userId = "00000000-0000-0000-0000-0000000009e2";
  const clerkOrgId = "clerk_9e1";
  const clerkUserId = "clerk_u_9e2";
  const wsId = "00000000-0000-0000-0000-0000000009e3";
  const previousResume = process.env.MOE_SSE_RESUME;

  let harness: Harness;
  const calls: TurnInput[] = [];
  // The first turn researches until it is stopped; the follow-up takes 4 s, so the stopped turn's cancel poll and its
  // finalize both run while the follow-up owns the row.
  const stoppable = fakeTurn({ delayMs: 30_000 });
  const followUp = fakeTurn({ delayMs: 4_000 });
  const turn = async (input: TurnInput) => {
    calls.push(input);
    return calls.length === 1 ? stoppable(input) : followUp(input);
  };

  beforeAll(async () => {
    // The cancel signal exists only with resume/grace on (the cancel route answers 503 otherwise).
    process.env.MOE_SSE_RESUME = "1";
    harness = await createHarness({
      useRealDb: true,
      redis: makeFakeRedis(),
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: { runTurn: turn as typeof runAgentTurn },
      routes: (fastify) => registerCancelRoute(fastify),
    });
    const m = harness.migratorClient!;
    await m`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, ${clerkOrgId}, 'Org 9E', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u9e2@rls.test', 'U 9E2', ${clerkUserId})
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS 9E', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await m`
      INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    if (previousResume === undefined) delete process.env.MOE_SSE_RESUME;
    else process.env.MOE_SSE_RESUME = previousResume;
    if (!harness) return;
    const m = harness.migratorClient!;
    await m`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await m`DELETE FROM workspaces WHERE id = ${wsId}`;
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await m`DELETE FROM users WHERE id = ${userId}`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  it(
    "the stopped turn stops within its poll and the follow-up runs to its answer",
    { timeout: 60_000 },
    async () => {
      // Turn 1: read its run and round from run:started, then keep reading it in the background.
      const first = harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
        prompt: "What was EV market share in 2024?",
      });
      // next() rather than for-await: a `break` would close the stream.
      let started: SseEvent | undefined;
      while (!started) {
        const r = await first.next();
        if (r.done) throw new Error("turn 1 ended before run:started");
        if (r.value.type === "run:started") started = r.value;
      }
      const runId = String(started.runId);
      const firstRound = String(started.roundId);
      await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 20_000, interval: 20 });
      const firstEnd: { type?: string; at?: number } = {};
      const firstDone = (async () => {
        for await (const event of first) {
          if (event.type === "run:errored" || event.type === "run:completed") {
            firstEnd.type = event.type;
            firstEnd.at = Date.now();
          }
        }
      })();

      // Stop, then send at once.
      const stoppedAt = Date.now();
      const cancel = await fetch(`${harness.baseUrl}/workspaces/${wsId}/moe/run/${runId}/cancel`, {
        method: "POST",
        headers: { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId },
      });
      expect(cancel.status).toBe(202);
      const next = await collectSse(
        harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
          prompt: "And in 2025?",
          sessionId: runId,
        })
      );

      // The stopped turn stopped within its cancel poll (2 s), well before its own 30 s answer.
      await firstDone;
      expect(firstEnd.type).toBe("run:errored");
      expect(firstEnd.at! - stoppedAt).toBeLessThan(6_000);

      // The follow-up survived: it answered, and the row is its own and completed.
      expect(next.some((e) => e.type === "run:completed")).toBe(true);
      expect(next.some((e) => e.type === "run:errored")).toBe(false);
      const nextRound = String(next.find((e) => e.type === "run:started")!.roundId);
      expect(nextRound).not.toBe(firstRound);
      const [row] = await harness.migratorClient!<{ status: string; round_id: string }[]>`
        SELECT status, round_id FROM moe_runs WHERE id = ${runId}`;
      expect(row).toEqual({ status: "completed", round_id: nextRound });
      expect(calls).toHaveLength(2);
    }
  );
});
