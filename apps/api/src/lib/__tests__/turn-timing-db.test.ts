// The strip's usual time against the real tables (F1 rule for the chat): recentTurnTimes reads the analyst's own
// answered turns of one depth, under row security, and leaves out stopped, rewound and older summaries. DB-backed:
// skipped without DATABASE_URL.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../../db/index.js";
import * as schema from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { recentTurnTimes } from "../turn-timing.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("recentTurnTimes on Postgres", () => {
  const id = (n: number) => `00000000-0000-0000-dddd-0000000003${String(n).padStart(2, "0")}`;
  const orgId = id(1);
  const userId = id(2);
  const otherId = id(3);
  const wsId = id(4);
  const otherWs = id(5);
  const runA = id(6);
  const runB = id(7);
  const otherRun = id(8);
  let client: ReturnType<typeof postgres>;
  /** The runtime role, RLS on: what the API itself connects as. */
  let runtime: ReturnType<typeof postgres>;
  let rdb: Database;

  const summary = (elapsedMs: number, more: Record<string, unknown> = {}) => [
    { type: "text", text: "An answer." },
    {
      type: "run_summary",
      summary: {
        elapsedMs,
        searches: 1,
        reads: 1,
        sources: 1,
        claims: 0,
        priceUsd: 0,
        charged: true,
        steps: [],
        ...more,
      },
    },
  ];
  let seq = 0;
  const answer = (
    run: string,
    segments: unknown,
    minutesAgo: number,
    opts: { hidden?: boolean; role?: string } = {}
  ) => {
    seq += 1;
    return client`
      INSERT INTO moe_messages (run_id, role, segments, sequence_num, created_at, hidden_at)
      VALUES (${run}, ${opts.role ?? "assistant"}, ${client.json(segments as never)}, ${seq},
              now() - ${`${minutesAgo} minutes`}::interval, ${opts.hidden ? new Date() : null})`;
  };

  beforeAll(async () => {
    client = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
    rdb = drizzle(runtime, { schema }) as unknown as Database;
    await client`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, 'clerk_dddd_t1', 'Org timing', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    for (const [u, clerk] of [
      [userId, "clerk_u_dddd_t1"],
      [otherId, "clerk_u_dddd_t2"],
    ] as const)
      await client`
        INSERT INTO users (id, email, name, clerk_user_id) VALUES (${u}, ${`${clerk}@rls.test`}, 'Timing', ${clerk})
        ON CONFLICT (clerk_user_id) DO NOTHING`;
    for (const [ws, owner] of [
      [wsId, userId],
      [otherWs, otherId],
    ] as const) {
      await client`
        INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${ws}, 'timing', ${owner}, ${orgId})
        ON CONFLICT (id) DO NOTHING`;
      await client`
        INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${owner}, 'owner')
        ON CONFLICT DO NOTHING`;
    }
    for (const [run, ws, u] of [
      [runA, wsId, userId],
      [runB, wsId, userId],
      [otherRun, otherWs, otherId],
    ] as const)
      await client`
        INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${run}, ${ws}, ${u}, 'timing run')
        ON CONFLICT (id) DO NOTHING`;

    // The analyst's answered standard turns, newest first: 40 s (chat B), 60 s, 50 s (chat A).
    await answer(runA, summary(50_000, { depth: "standard" }), 30);
    await answer(runA, summary(60_000, { depth: "standard" }), 20);
    await answer(runB, summary(40_000, { depth: "standard" }), 10);
    // Never counted: another depth, a stopped turn, a rewound one, one saved before the depth was kept, a question.
    await answer(runA, summary(300_000, { depth: "deep" }), 15);
    await answer(runA, summary(1_000, { depth: "standard", stopped: true }), 5);
    await answer(runB, summary(2_000, { depth: "standard" }), 4, { hidden: true });
    await answer(runB, summary(3_000), 3);
    await answer(runB, [{ type: "text", text: "a question" }], 2, { role: "user" });
    // Another analyst's turn: row security and the user filter keep it out.
    await answer(otherRun, summary(9_000, { depth: "standard" }), 1);
  });

  afterAll(async () => {
    await client`DELETE FROM moe_messages WHERE run_id IN (${runA}, ${runB}, ${otherRun})`;
    await client`DELETE FROM moe_runs WHERE id IN (${runA}, ${runB}, ${otherRun})`;
    await client`DELETE FROM workspace_members WHERE workspace_id IN (${wsId}, ${otherWs})`;
    await client`DELETE FROM workspaces WHERE id IN (${wsId}, ${otherWs})`;
    await client`DELETE FROM users WHERE id IN (${userId}, ${otherId})`;
    await client`DELETE FROM orgs WHERE id = ${orgId}`;
    await client.end();
    await runtime.end();
  });

  const read = (depth: string, limit?: number, as = userId) =>
    withRLS(rdb, { userId: as, orgId }, (tx) => recentTurnTimes(tx, as, depth, limit));

  it("reads the analyst's own answered turns of the depth, newest first", async () => {
    expect(await read("standard")).toEqual([40_000, 60_000, 50_000]);
    expect(await read("deep")).toEqual([300_000]);
  });

  it("stops at the limit", async () => {
    expect(await read("standard", 2)).toEqual([40_000, 60_000]);
  });

  it("another analyst sees only their own turns", async () => {
    expect(await read("standard", undefined, otherId)).toEqual([9_000]);
  });

  it("a depth with no turns gives none", async () => {
    expect(await read("quick")).toEqual([]);
  });
});
