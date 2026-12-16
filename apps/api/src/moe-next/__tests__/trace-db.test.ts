// dbTraceStore against the real table (migration 0119). DB-backed: skipped without DATABASE_URL.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import * as schema from "../../db/schema.js";
import { dbTraceStore, startTurnRecord } from "../trace.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("dbTraceStore (migration 0119)", () => {
  const orgId = "00000000-0000-0000-bbbb-0000000000a1";
  const userId = "00000000-0000-0000-bbbb-0000000000a2";
  const wsId = "00000000-0000-0000-bbbb-0000000000a3";
  const runId = "00000000-0000-0000-bbbb-0000000000a4";
  const roundId = "00000000-0000-0000-bbbb-0000000000a5";

  let client: ReturnType<typeof postgres>;
  let db: Database;

  beforeAll(async () => {
    client = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(client, { schema }) as unknown as Database;
    await client`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_bbbb_a1', 'Org trace')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await client`
      INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, 'trace@rls.test', 'Trace', 'clerk_u_bbbb_a2')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await client`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'bench trace', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await client`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${runId}, ${wsId}, ${userId}, 'trace run')
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await client`DELETE FROM moe_runs WHERE id = ${runId}`;
    await client`DELETE FROM workspaces WHERE id = ${wsId}`;
    await client`DELETE FROM users WHERE id = ${userId}`;
    await client`DELETE FROM orgs WHERE id = ${orgId}`;
    await client.end();
  });

  it("writes a whole record and reads it back in seq order, with SQL NULLs for absent input and output", async () => {
    const rec = startTurnRecord({
      runId,
      roundId,
      workspaceId: wsId,
      store: dbTraceStore(db),
      env: { MOE_TRACE: "1" },
    });
    const gate = rec.step("gate", "gate", { mode: "chat" });
    gate.end({ model: "m" });
    rec.done("model", "research", {
      ms: 1200,
      model: "DeepSeek",
      host: "fireworks",
      tokens: { input: 10, output: 2 },
      usd: 0.0123456789,
    });
    rec.done("note", "bare");
    await rec.finish({ ok: true });

    const rows = await db
      .select()
      .from(schema.moeRunSteps)
      .where(eq(schema.moeRunSteps.runId, runId))
      .orderBy(schema.moeRunSteps.seq);
    expect(rows.map((r) => [r.seq, r.kind])).toEqual([
      [1, "gate"],
      [2, "model"],
      [3, "note"],
      [4, "done"],
    ]);
    expect(rows[0]!.input).toEqual({ mode: "chat" });
    expect(rows[1]!.usd).toBe("0.012346");
    expect(rows[1]!.tokens).toEqual({ input: 10, output: 2 });
    expect(rows[2]!.input).toBeNull();
    expect(rows[2]!.output).toBeNull();
    expect(rows[3]!.output).toEqual({ ok: true });
  });

  it("a retried flush of the same rows adds nothing", async () => {
    const store = dbTraceStore(db);
    const at = new Date();
    const row = {
      runId,
      roundId,
      workspaceId: wsId,
      seq: 50,
      parentSeq: null,
      kind: "note" as const,
      label: "once",
      startedAt: at,
      endedAt: at,
      ms: 0,
      model: null,
      host: null,
      tokens: null,
      usd: 0,
      input: null,
      output: null,
    };
    await store.insert([row]);
    await store.insert([row]);
    const rows = await db
      .select()
      .from(schema.moeRunSteps)
      .where(eq(schema.moeRunSteps.label, "once"));
    expect(rows).toHaveLength(1);
  });
});
