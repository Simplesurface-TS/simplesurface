// PR1 (fork primitive) — DB-backed behaviour tests for lib/fork-run.ts.
//
// Mirrors the Sprint 7.x / moe-runs-rls harness: `migrator` (BYPASSRLS) seeds
// cross-tenant fixtures, `runtime` + withRLS exercises the real policy path.
// No Docker locally ⇒ these validate in CI's db-tests job.
//
// The load-bearing test is "a forked run's first retrieved source gets a
// fresh ordinal" (brief §2.3). Everything else guards the copy-set shape.
import "dotenv/config";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import type { Database } from "../../db/index.js";
import { withRLS } from "../../db/with-rls.js";
import { getMaxSourceOrdinal } from "../../db/moe-sources.js";
import { forkRun, promoteMainThread, MAX_SIDE_THREADS_PER_PARENT } from "../fork-run.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("forkRun", () => {
  const orgId = "00000000-0000-0000-0000-00000000fc01";
  const userAId = "00000000-0000-0000-0000-00000000fc02";
  const userBId = "00000000-0000-0000-0000-00000000fc03";
  const wsId = "00000000-0000-0000-0000-00000000fc04";
  const parentRunId = "00000000-0000-0000-0000-00000000fc05";
  const haikuAgentId = "00000000-0000-0000-0000-00000000fc06";
  const gptAgentId = "00000000-0000-0000-0000-00000000fc07";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let db: Database;

  const ctxA = { userId: userAId, orgId };

  /** Track fork rows created per-test so afterEach can reap them. */
  const createdRunIds: string[] = [];

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    db = drizzle(runtime) as unknown as Database;

    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name)
      VALUES (${orgId}, 'clerk_fc01', 'Fork Org')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userAId}, 'fc-a@fork.test', 'Fork A', 'clerk_fc_a'),
        (${userBId}, 'fc-b@fork.test', 'Fork B', 'clerk_fc_b')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id)
      VALUES (${wsId}, 'Fork WS', ${userAId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    // Both users are members of the workspace — so the "user B cannot fork
    // user A's run" test proves fork's owner-scoping is STRICTER than the
    // workspace-wide moe_runs RLS view.
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsId}, ${userAId}, 'owner'),
        (${wsId}, ${userBId}, 'editor')
      ON CONFLICT DO NOTHING`;
    // Two published agents owned by user A: one Anthropic, one OpenAI — for
    // the "agent governs the model" and cross-provider-via-agent cases.
    await migrator`
      INSERT INTO agents (id, owner_user_id, name, model, status, enabled) VALUES
        (${haikuAgentId}, ${userAId}, 'Simone', 'claude-haiku-4-5', 'published', true),
        (${gptAgentId}, ${userAId}, 'GPT helper', 'gpt-4o', 'published', true)
      ON CONFLICT (id) DO NOTHING`;
  });

  /** moe_sources / moe_citations are FK-less — a moe_runs delete does NOT
   * cascade them, so every test tears them down by session_id explicitly. */
  async function purgeProvenance(runIds: string[]) {
    if (runIds.length === 0) return;
    await migrator`DELETE FROM moe_sources WHERE session_id = ANY(${runIds})`;
    await migrator`DELETE FROM moe_source_figures WHERE session_id = ANY(${runIds})`;
    await migrator`DELETE FROM moe_citations WHERE session_id = ANY(${runIds})`;
  }

  beforeEach(async () => {
    // Fresh parent run: 5 messages (seq 1..5), sources s1..s5, one citation
    // per source against a chat artifact, one connector consent, model pinned.
    await migrator`DELETE FROM moe_runs WHERE id = ${parentRunId}`;
    await purgeProvenance([parentRunId]);
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title, model_id, status,
        total_input_tokens, total_output_tokens, total_cache_creation_tokens,
        total_credits_billed, fallback_used, stop_reason)
      VALUES (${parentRunId}, ${wsId}, ${userAId}, 'Parent conversation',
        'claude-sonnet-5', 'completed', 4321, 8765, 111, 42, true, 'end_turn')`;
    for (let seq = 1; seq <= 5; seq++) {
      const role = seq % 2 === 1 ? "user" : "assistant";
      const segments =
        role === "assistant"
          ? JSON.stringify([
              { type: "text", text: `answer ${seq}` },
              { type: "cite", toolUseId: `cite-${seq}`, sourceIds: [`s${seq}`] },
            ])
          : JSON.stringify([{ type: "text", text: `question ${seq}` }]);
      await migrator`
        INSERT INTO moe_messages (run_id, role, segments, sequence_num)
        VALUES (${parentRunId}, ${role}, ${segments}::jsonb, ${seq})`;
    }
    for (let n = 1; n <= 5; n++) {
      await migrator`
        INSERT INTO moe_sources (workspace_id, session_id, source_id, url, title, excerpt)
        VALUES (${wsId}, ${parentRunId}, ${`s${n}`}, ${`https://example.test/doc-${n}`},
          ${`Doc ${n}`}, ${`excerpt ${n}`})`;
      await migrator`
        INSERT INTO moe_citations (workspace_id, session_id, source_id, artifact_type, artifact_id)
        VALUES (${wsId}, ${parentRunId}, ${`s${n}`}, 'chat', ${`cite-${n}`})`;
    }
    // Source s2 has a figure ledger.
    await migrator`
      INSERT INTO moe_source_figures (workspace_id, session_id, source_id, extractor, state, chars, head, figures)
      VALUES (${wsId}, ${parentRunId}, 's2', 1, 'full', 40, '{"title":"Doc 2"}'::jsonb,
        '[{"id":"s2@7","value":5000000,"sourceId":"s2"}]'::jsonb)`;
    await migrator`
      INSERT INTO moe_connector_consents (run_id, connector_id, user_id)
      VALUES (${parentRunId}, '00000000-0000-0000-0000-00000000fcaa', ${userAId})`;
  });

  afterEach(async () => {
    const ids = [...createdRunIds.splice(0), parentRunId];
    for (const id of ids) {
      await migrator`DELETE FROM moe_runs WHERE id = ${id}`;
    }
    await purgeProvenance(ids);
    await migrator`DELETE FROM moe_connector_consents WHERE user_id IN (${userAId}, ${userBId})`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM agents WHERE id IN (${haikuAgentId}, ${gptAgentId})`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id IN (${userAId}, ${userBId})`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
    await runtime.end();
  });

  async function fork(input: Parameters<typeof forkRun>[2], ctx = ctxA) {
    const res = await forkRun(db, ctx, input);
    if (res.ok) createdRunIds.push(res.runId);
    return res;
  }

  // ── The point of the PR (brief §2.3) ─────────────────────────────────
  it("a forked run's first retrieved source gets a fresh ordinal, and copied cites still resolve", async () => {
    const res = await fork({ parentRunId, workspaceId: wsId, atSequenceNum: 5 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // The existing seeding (MOE_SESSION_STABLE_IDS) reads this on the fork's
    // first turn. It must start ABOVE the highest copied ordinal.
    const seed = await getMaxSourceOrdinal(db, {
      userId: userAId,
      orgId,
      workspaceId: wsId,
      sessionId: res.runId,
    });
    expect(seed).toBe(5);

    // Simulate the fork's first retrieved source landing at seed+1 via the
    // same idempotent on-conflict path web_search uses.
    const nextId = `s${seed + 1}`;
    await withRLS(db, ctxA, (tx) =>
      tx.execute(sql`
        INSERT INTO moe_sources (workspace_id, session_id, source_id, url, title, excerpt)
        VALUES (${wsId}, ${res.runId}, ${nextId}, 'https://example.test/fork-new', 'Fork new', '')
        ON CONFLICT (session_id, source_id) DO NOTHING`)
    );
    expect(nextId).toBe("s6");

    // s3 resolves to the SAME url under both run ids — the copied history is
    // not silently re-pointed.
    const rows = (await migrator`
      SELECT session_id, url FROM moe_sources
      WHERE source_id = 's3' AND session_id IN (${parentRunId}, ${res.runId})`) as unknown as Array<{
      session_id: string;
      url: string;
    }>;
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.url))).toEqual(new Set(["https://example.test/doc-3"]));
  });

  it("copies each source's figure ledger, source_id preserved (wave 1 batch 1, C4)", async () => {
    const res = await fork({ parentRunId, workspaceId: wsId, atSequenceNum: 5 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const rows = (await migrator`
      SELECT source_id, extractor, state, chars, head, figures FROM moe_source_figures
      WHERE session_id = ${res.runId}`) as unknown as Array<{
      source_id: string;
      extractor: number;
      state: string;
      chars: number;
      head: { title: string };
      figures: { id: string }[];
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source_id: "s2", extractor: 1, state: "full", chars: 40 });
    expect(rows[0]!.head.title).toBe("Doc 2");
    expect(rows[0]!.figures[0]!.id).toBe("s2@7");
    await purgeProvenance([res.runId]);
  });

  it("fork at sequence N copies exactly N messages, preserving sequence_num", async () => {
    const res = await fork({ parentRunId, workspaceId: wsId, atSequenceNum: 3 });
    expect(res.ok && res.copiedMessageCount).toBe(3);
    if (!res.ok) return;
    const rows = (await migrator`
      SELECT sequence_num FROM moe_messages WHERE run_id = ${res.runId} ORDER BY sequence_num`) as unknown as Array<{
      sequence_num: number;
    }>;
    expect(rows.map((r) => r.sequence_num)).toEqual([1, 2, 3]);
  });

  it("a fork at N past the last message clamps to the real max", async () => {
    const res = await fork({ parentRunId, workspaceId: wsId, atSequenceNum: 9999 });
    expect(res.ok && res.forkedAtSequence).toBe(5);
    expect(res.ok && res.copiedMessageCount).toBe(5);
  });

  it("the forked run's token + credit accumulators are all zero and status is completed", async () => {
    const res = await fork({ parentRunId, workspaceId: wsId, atSequenceNum: 5 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const [row] = (await migrator`
      SELECT status, total_input_tokens, total_output_tokens, total_cache_creation_tokens,
        total_credits_billed, fallback_used, stop_reason, error_message, last_persisted_frame_id,
        template_source_run_id, forked_from_run_id, forked_at_sequence
      FROM moe_runs WHERE id = ${res.runId}`) as unknown as Array<Record<string, unknown>>;
    expect(row).toMatchObject({
      status: "completed",
      total_input_tokens: 0,
      total_output_tokens: 0,
      total_cache_creation_tokens: 0,
      total_credits_billed: 0,
      fallback_used: false,
      stop_reason: null,
      error_message: null,
      last_persisted_frame_id: null,
      template_source_run_id: null,
      forked_from_run_id: parentRunId,
      forked_at_sequence: 5,
    });
  });

  it("connector consents are NOT carried to the fork", async () => {
    const res = await fork({ parentRunId, workspaceId: wsId, atSequenceNum: 5 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const rows = (await migrator`
      SELECT count(*)::int AS n FROM moe_connector_consents WHERE run_id = ${res.runId}`) as unknown as Array<{
      n: number;
    }>;
    expect(rows[0].n).toBe(0);
  });

  it("deleting the parent run leaves the fork intact and readable", async () => {
    const res = await fork({ parentRunId, workspaceId: wsId, atSequenceNum: 5 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    await migrator`DELETE FROM moe_runs WHERE id = ${parentRunId}`;
    const msgs = await withRLS(db, ctxA, (tx) =>
      tx.execute(sql`SELECT count(*)::int AS n FROM moe_messages WHERE run_id = ${res.runId}`)
    );
    expect((msgs as unknown as Array<{ n: number }>)[0].n).toBe(5);
    const srcs = (await migrator`
      SELECT count(*)::int AS n FROM moe_sources WHERE session_id = ${res.runId}`) as unknown as Array<{
      n: number;
    }>;
    expect(srcs[0].n).toBe(5);
  });

  it("user B cannot fork user A's run even as a workspace co-member (404 shape)", async () => {
    const res = await forkRun(
      db,
      { userId: userBId, orgId },
      { parentRunId, workspaceId: wsId, atSequenceNum: 5 }
    );
    expect(res).toEqual({ ok: false, reason: "parent_not_found" });
  });

  it("an agent switch produces a run with the target agent + model, history intact", async () => {
    const targetAgent = "00000000-0000-0000-0000-00000000fcbb";
    const res = await fork({
      parentRunId,
      workspaceId: wsId,
      atSequenceNum: 5,
      agentId: targetAgent,
      modelId: "claude-haiku-4-5",
      promoteToMain: true,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.promoted).toBe(true);
    const [row] = (await migrator`
      SELECT agent_id, model_id, forked_from_run_id FROM moe_runs WHERE id = ${res.runId}`) as unknown as Array<{
      agent_id: string | null;
      model_id: string | null;
      forked_from_run_id: string | null;
    }>;
    expect(row.agent_id).toBe(targetAgent);
    expect(row.model_id).toBe("claude-haiku-4-5");
    // Promoted → it is now canonical; the former parent points at it.
    expect(row.forked_from_run_id).toBeNull();
    const [parent] = (await migrator`
      SELECT forked_from_run_id, forked_at_sequence FROM moe_runs WHERE id = ${parentRunId}`) as unknown as Array<{
      forked_from_run_id: string | null;
      forked_at_sequence: number | null;
    }>;
    expect(parent.forked_from_run_id).toBe(res.runId);
    expect(parent.forked_at_sequence).toBe(5);
    const msgs = (await migrator`
      SELECT count(*)::int AS n FROM moe_messages WHERE run_id = ${res.runId}`) as unknown as Array<{
      n: number;
    }>;
    expect(msgs[0].n).toBe(5);
  });

  it("a cross-provider assistant switch is rejected server-side", async () => {
    const res = await forkRun(db, ctxA, {
      parentRunId,
      workspaceId: wsId,
      atSequenceNum: 5,
      modelId: "gpt-4o",
      promoteToMain: true,
    });
    expect(res).toEqual({ ok: false, reason: "cross_provider_switch" });
  });

  it("switching to an agent with no explicit modelId adopts the agent's own model", async () => {
    const res = await fork({
      parentRunId,
      workspaceId: wsId,
      atSequenceNum: 5,
      agentId: haikuAgentId,
      promoteToMain: true,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const [row] = (await migrator`
      SELECT agent_id, model_id FROM moe_runs WHERE id = ${res.runId}`) as unknown as Array<{
      agent_id: string;
      model_id: string;
    }>;
    expect(row.agent_id).toBe(haikuAgentId);
    expect(row.model_id).toBe("claude-haiku-4-5");
  });

  it("switching to an agent whose model is a different provider is rejected server-side", async () => {
    const res = await forkRun(db, ctxA, {
      parentRunId,
      workspaceId: wsId,
      atSequenceNum: 5,
      agentId: gptAgentId,
      promoteToMain: true,
    });
    expect(res).toEqual({ ok: false, reason: "cross_provider_switch" });
  });

  it("promotion round-trips: pointers end where they started, nothing orphaned", async () => {
    const res = await fork({ parentRunId, workspaceId: wsId, atSequenceNum: 4 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const forkId = res.runId;

    // Promote the fork → main.
    const p1 = await promoteMainThread(db, ctxA, { runId: forkId, workspaceId: wsId });
    expect(p1).toMatchObject({ ok: true, demotedRunId: parentRunId });
    let [f] =
      (await migrator`SELECT forked_from_run_id, forked_at_sequence FROM moe_runs WHERE id = ${forkId}`) as unknown as Array<{
        forked_from_run_id: string | null;
        forked_at_sequence: number | null;
      }>;
    let [pRow] =
      (await migrator`SELECT forked_from_run_id, forked_at_sequence FROM moe_runs WHERE id = ${parentRunId}`) as unknown as Array<{
        forked_from_run_id: string | null;
        forked_at_sequence: number | null;
      }>;
    expect(f.forked_from_run_id).toBeNull();
    expect(pRow.forked_from_run_id).toBe(forkId);
    expect(pRow.forked_at_sequence).toBe(4);

    // Promote the original back.
    const p2 = await promoteMainThread(db, ctxA, { runId: parentRunId, workspaceId: wsId });
    expect(p2).toMatchObject({ ok: true, demotedRunId: forkId });
    [f] =
      (await migrator`SELECT forked_from_run_id, forked_at_sequence FROM moe_runs WHERE id = ${forkId}`) as unknown as Array<{
        forked_from_run_id: string | null;
        forked_at_sequence: number | null;
      }>;
    [pRow] =
      (await migrator`SELECT forked_from_run_id, forked_at_sequence FROM moe_runs WHERE id = ${parentRunId}`) as unknown as Array<{
        forked_from_run_id: string | null;
        forked_at_sequence: number | null;
      }>;
    expect(pRow.forked_from_run_id).toBeNull();
    expect(pRow.forked_at_sequence).toBeNull();
    expect(f.forked_from_run_id).toBe(parentRunId);
    expect(f.forked_at_sequence).toBe(4);
  });

  it("promote is idempotent on a run that is already a main thread", async () => {
    const res = await promoteMainThread(db, ctxA, { runId: parentRunId, workspaceId: wsId });
    expect(res).toMatchObject({ ok: true, alreadyMain: true, demotedRunId: null });
  });

  it(`the ${MAX_SIDE_THREADS_PER_PARENT + 1}th side thread of one parent is refused`, async () => {
    for (let i = 0; i < MAX_SIDE_THREADS_PER_PARENT; i++) {
      const r = await fork({ parentRunId, workspaceId: wsId, atSequenceNum: 3 });
      expect(r.ok).toBe(true);
    }
    const over = await forkRun(db, ctxA, { parentRunId, workspaceId: wsId, atSequenceNum: 3 });
    expect(over).toEqual({ ok: false, reason: "side_thread_cap" });
  });
});
