/**
 * Launch B-2 (22 Oct 2026): chat turns end cleanly. Real Postgres (skipped without DATABASE_URL).
 *
 * - E34: a database error after the stream opened (reading the chat's highest source id) used to throw past the
 *   turn's try: the spinner ran on and the row sat 'running', counting against the cap. It now ends the turn through
 *   its errored path.
 * - S5: with Redis down, Stop set no cancel key; the turn ran on, was charged and was marked completed. The producer
 *   now also reads the row the cancel route flips to 'aborted'.
 * - S8: one whole-turn deadline stops a turn that never ends, so its finalize writes the row.
 * - S6: on a restart (SIGTERM) the live turn is stopped with a restart reason; the analyst is told, the row closed.
 */
import "dotenv/config";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as MoeSources from "../../../db/moe-sources.js";
import type * as Reaper from "../../../lib/stale-run-reaper.js";

const knobs = vi.hoisted(() => ({ ordinalFails: false, deadlineMs: null as number | null }));
vi.mock("../../../db/moe-sources.js", async (importOriginal) => {
  const actual = await importOriginal<typeof MoeSources>();
  return {
    ...actual,
    getMaxSourceOrdinal: vi.fn(async (...args: Parameters<typeof actual.getMaxSourceOrdinal>) => {
      if (knobs.ordinalFails) throw new Error("connection terminated unexpectedly");
      return actual.getMaxSourceOrdinal(...args);
    }),
  };
});
vi.mock("../../../lib/stale-run-reaper.js", async (importOriginal) => {
  const actual = await importOriginal<typeof Reaper>();
  return {
    ...actual,
    turnDeadlineMs: (...args: Parameters<typeof actual.turnDeadlineMs>) =>
      knobs.deadlineMs ?? actual.turnDeadlineMs(...args),
  };
});

import { collectSse, createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { fakeTurn } from "../../../test-utils/fake-turn.js";
import { stopLiveWork } from "../../../lib/live-work.js";
import type { runAgentTurn } from "../../../moe-next/run.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

/** Redis that is down: every cancel-key read and write throws; the event store's pipeline is inert. */
function downRedis() {
  const down = async () => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:6379");
  };
  const pipeline = { xadd: () => pipeline, expire: () => pipeline, exec: async () => [] };
  return {
    set: down,
    get: down,
    del: down,
    multi: () => pipeline,
  } as unknown as FastifyInstance["redis"];
}

describe.runIf(RUN)("Moe run — turns end cleanly (B-2)", () => {
  const orgId = "00000000-0000-0000-0000-0000000009e1";
  const userId = "00000000-0000-0000-0000-0000000009e2";
  const clerkOrgId = "clerk_9e1";
  const clerkUserId = "clerk_u_9e2";
  const wsId = "00000000-0000-0000-0000-0000000009e3";
  const previousResume = process.env.MOE_SSE_RESUME;

  let harness: Harness;
  /** The next turn waits this long (honouring the abort) before answering. */
  let slow = false;
  const quick = fakeTurn();
  const long = fakeTurn({ delayMs: 60_000 });
  const turn = (input: Parameters<typeof quick>[0]) => (slow ? long(input) : quick(input));

  const row = async (runId: string) => {
    const [r] = await harness.migratorClient!<{ status: string; stop_reason: string | null }[]>`
      SELECT status, stop_reason FROM moe_runs WHERE id = ${runId}`;
    return r;
  };
  const run = (body: Record<string, unknown>) =>
    harness.injectSseStream(`/workspaces/${wsId}/moe/run`, {
      prompt: "Size the EV market",
      ...body,
    });

  beforeAll(async () => {
    // Grace on (the cancel key exists only then), over a Redis that is down.
    process.env.MOE_SSE_RESUME = "1";
    harness = await createHarness({
      useRealDb: true,
      redis: downRedis(),
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: wsId },
      orchestrator: { runTurn: turn as typeof runAgentTurn },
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
    "E34: a database error after the stream opened ends the turn as errored",
    { timeout: 60_000 },
    async () => {
      slow = false;
      const first = await collectSse(run({}));
      const runId = String(first.find((e) => e.type === "run:started")?.runId);
      expect(first.some((e) => e.type === "run:completed")).toBe(true);

      knobs.ordinalFails = true;
      try {
        const second = await collectSse(run({ sessionId: runId, prompt: "And in 2025?" }));
        expect(second.some((e) => e.type === "run:errored")).toBe(true);
      } finally {
        knobs.ordinalFails = false;
      }
      expect((await row(runId)).status).toBe("errored");
    }
  );

  it(
    "S5: with Redis down, Stop still stops the turn, and it is not marked completed",
    { timeout: 60_000 },
    async () => {
      slow = true;
      const events: string[] = [];
      let runId = "";
      const started = Date.now();
      for await (const e of run({})) {
        events.push(e.type);
        if (e.type === "run:started") {
          runId = String(e.runId);
          // What the cancel route does when its Redis write fails: it still flips the row.
          await harness.migratorClient!`
          UPDATE moe_runs SET status = 'aborted', stop_reason = 'cancelled' WHERE id = ${runId}`;
        }
      }
      expect(Date.now() - started).toBeLessThan(30_000);
      expect(events).toContain("run:errored");
      expect(events).not.toContain("run:completed");
      expect(await row(runId)).toEqual({ status: "aborted", stop_reason: "cancelled" });
    }
  );

  it(
    "S8: a turn past its whole-turn deadline is stopped and its row written",
    { timeout: 60_000 },
    async () => {
      slow = true;
      knobs.deadlineMs = 1_500;
      try {
        const events = await collectSse(run({}));
        const runId = String(events.find((e) => e.type === "run:started")?.runId);
        const errored = events.find((e) => e.type === "run:errored");
        expect(errored?.error).toBe("turn_deadline");
        expect(await row(runId)).toEqual({ status: "errored", stop_reason: "turn_deadline" });
      } finally {
        knobs.deadlineMs = null;
      }
    }
  );

  it(
    "S6: a restart stops the live turn, tells the analyst and closes the row",
    { timeout: 60_000 },
    async () => {
      slow = true;
      const events: Array<{ type: string; error?: unknown }> = [];
      let runId = "";
      for await (const e of run({})) {
        events.push(e);
        if (e.type === "run:started") {
          runId = String(e.runId);
          // What server.ts does on SIGTERM, before draining.
          void stopLiveWork();
        }
      }
      expect(events.find((e) => e.type === "run:errored")?.error).toBe("run_interrupted");
      expect(await row(runId)).toEqual({ status: "errored", stop_reason: "restart" });
    }
  );
});
