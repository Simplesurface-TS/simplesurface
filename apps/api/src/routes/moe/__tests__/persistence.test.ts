// Sprint 8 — persistence layer tests against a real Postgres.
//
// Mirrors the Sprint 7.x pattern: seed fixtures via the elevated
// migrator URL (BYPASSRLS), then exercise the persistence module
// under the least-privilege runtime URL to prove RLS doesn't
// block legitimate callers. DB-backed tests are skipped when
// DATABASE_URL is absent.
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
  appendMessage,
  upsertAssistantTurnMessage,
  applyCitationLabels,
  finalizeRun,
  loadRunMessages,
  startOrContinueRun,
  touchRunActivity,
} from "../persistence.js";
import type { Database } from "../../../db/index.js";
import { STALE_RUN_REAP_MINUTES } from "../../../lib/stale-run-reaper.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
// Sprint 12.5c: SKIP_DB_TESTS=1 opt-out for local devs whose .env
// points at a Postgres they aren't running. CI behaviour unchanged.
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("moe run persistence — single-turn path", () => {
  /** The turn that owns each run these cases start (moe_runs.round_id, migration 0127). */
  const ROUND = randomUUID();
  const orgId = "00000000-0000-0000-0000-0000000008a1";
  const userId = "00000000-0000-0000-0000-0000000008a2";
  const wsId = "00000000-0000-0000-0000-0000000008a3";

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_8a1', 'Org 8A')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userId}, 'u8a2@rls.test', 'U 8A2', 'clerk_u_8a2')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id)
        VALUES (${wsId}, 'WS 8A', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role)
        VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM moe_runs WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsId}`;
    await migrator`DELETE FROM users WHERE id = ${userId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await migrator.end();
    await runtime.end();
  });

  it("startOrContinueRun inserts a fresh run when sessionId is absent", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const result = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "First run" }
    );
    expect(result.isContinuation).toBe(false);
    expect(result.priorMessageCount).toBe(0);
    expect(typeof result.runId).toBe("string");

    const row = (await migrator`
      SELECT id, title, status, workspace_id, user_id
      FROM moe_runs WHERE id = ${result.runId}
    `) as unknown as Array<{
      id: string;
      title: string;
      status: string;
      workspace_id: string;
      user_id: string;
    }>;
    expect(row).toHaveLength(1);
    expect(row[0].title).toBe("First run");
    expect(row[0].status).toBe("running");
    expect(row[0].workspace_id).toBe(wsId);
    expect(row[0].user_id).toBe(userId);
  });

  it("appendMessage assigns sequence_num 1, 2, 3 in order and bumps last_message_at", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "Seq test" }
    );
    const m1 = await appendMessage(
      db,
      { userId, orgId },
      {
        runId,
        role: "user",
        segments: [{ type: "text", text: "hi" }],
      }
    );
    const m2 = await appendMessage(
      db,
      { userId, orgId },
      {
        runId,
        role: "assistant",
        segments: [{ type: "text", text: "hello" }],
      }
    );
    const m3 = await appendMessage(
      db,
      { userId, orgId },
      {
        runId,
        role: "user",
        segments: [{ type: "text", text: "more?" }],
      }
    );
    expect([m1.sequenceNum, m2.sequenceNum, m3.sequenceNum]).toEqual([1, 2, 3]);

    // last_message_at should be set (no-op assert on exact time, but
    // it MUST be >= the started_at since both bumps happened after).
    const [{ last_gt_started }] = (await migrator`
      SELECT last_message_at >= started_at AS last_gt_started
      FROM moe_runs WHERE id = ${runId}
    `) as unknown as Array<{ last_gt_started: boolean }>;
    expect(last_gt_started).toBe(true);
  });

  it("loadRunMessages returns messages in sequence_num order with segments preserved", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "Load test" }
    );
    await appendMessage(
      db,
      { userId, orgId },
      {
        runId,
        role: "user",
        segments: [{ type: "text", text: "find EV data" }],
      }
    );
    await appendMessage(
      db,
      { userId, orgId },
      {
        runId,
        role: "assistant",
        segments: [
          { type: "text", text: "Found it: " },
          { type: "cite", toolUseId: "tu-1", sourceIds: ["s1"], claim: "18%" },
          { type: "text", text: " in 2024." },
        ],
        toolCalls: [
          {
            tool_use_id: "tu-1",
            name: "cite",
            status: "completed",
            latency_ms: 12,
          },
        ],
      }
    );

    const loaded = await loadRunMessages(db, { userId, orgId }, runId);
    expect(loaded).toHaveLength(2);
    expect(loaded[0].role).toBe("user");
    expect(loaded[1].role).toBe("assistant");
    expect(loaded[1].segments).toHaveLength(3);
    expect(loaded[1].segments[1]).toMatchObject({
      type: "cite",
      sourceIds: ["s1"],
    });
    expect(loaded[1].toolCalls).toHaveLength(1);
    expect(loaded[1].toolCalls[0].name).toBe("cite");
  });

  it("applyCitationLabels patches the grounding label onto persisted cite segments (survives reload)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "Label persist test" }
    );
    await appendMessage(
      db,
      { userId, orgId },
      {
        runId,
        role: "assistant",
        segments: [
          { type: "text", text: "EV sales grew 23%" },
          { type: "cite", toolUseId: "tu-a", sourceIds: ["s1"], claim: "grew 23%" },
          { type: "cite", toolUseId: "tu-b", sourceIds: ["s2"], claim: "from memory" },
        ],
      }
    );

    await applyCitationLabels(db, { userId, orgId }, runId, [
      { toolUseId: "tu-a", label: "grounded" },
      { toolUseId: "tu-b", label: "inferred" },
    ]);

    // Re-load as the session-detail route + reload hydration would: the
    // persisted cite segments now carry their grounding label.
    const loaded = await loadRunMessages(db, { userId, orgId }, runId);
    const segs = loaded[0].segments;
    expect(segs[1]).toMatchObject({ type: "cite", toolUseId: "tu-a", label: "grounded" });
    expect(segs[2]).toMatchObject({ type: "cite", toolUseId: "tu-b", label: "inferred" });
    // The text segment is untouched.
    expect(segs[0]).toEqual({ type: "text", text: "EV sales grew 23%" });
  });

  it("startOrContinueRun with an existing sessionId returns isContinuation=true + priorMessageCount", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const first = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "Continuation target" }
    );
    await appendMessage(
      db,
      { userId, orgId },
      {
        runId: first.runId,
        role: "user",
        segments: [{ type: "text", text: "q1" }],
      }
    );
    await appendMessage(
      db,
      { userId, orgId },
      {
        runId: first.runId,
        role: "assistant",
        segments: [{ type: "text", text: "a1" }],
      }
    );
    // The first turn ends before the next one starts (a chat still answering takes no new turn).
    await finalizeRun(
      db,
      { userId, orgId },
      {
        runId: first.runId,
        roundId: ROUND,
        status: "completed",
        stopReason: "end_turn",
        fallbackUsed: false,
        addInputTokens: 0,
        addOutputTokens: 0,
        addCacheCreationTokens: 0,
        addCreditsBilled: 0,
      }
    );

    const second = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, sessionId: first.runId, title: "ignored title" }
    );
    expect(second.runId).toBe(first.runId);
    expect(second.isContinuation).toBe(true);
    expect(second.priorMessageCount).toBe(2);
  });

  it("startOrContinueRun refuses any new turn while the chat is still answering (A-1)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const first = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "Still answering" }
    );
    // Not a retry: a plain follow-up sent while the first turn runs.
    const second = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, sessionId: first.runId, title: "ignored" }
    );
    expect(second.busy).toBe(true);
    expect(second.runId).toBe(first.runId);
    const [row] = (await migrator`
      SELECT status FROM moe_runs WHERE id = ${first.runId}
    `) as unknown as Array<{ status: string }>;
    expect(row.status).toBe("running");
  });

  // Review of PR #915, finding 2: a turn that died left its row 'running', and only the reaper (every 10 min, live
  // only) freed it, so the chat refused every message meanwhile. A row silent for the reaper's cutoff is taken over.
  it("startOrContinueRun takes over a 'running' row silent past the reaper's cutoff, and only that", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const dead = randomUUID();
    const first = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: dead, title: "Died mid-turn" }
    );
    const again = (roundId: string) =>
      startOrContinueRun(
        db,
        { userId, orgId },
        { workspaceId: wsId, sessionId: first.runId, roundId, title: "ignored" }
      );
    // Quiet for less than the cutoff: a live turn between rounds. Still refused.
    await migrator`
      UPDATE moe_runs SET last_message_at = now() - make_interval(mins => ${STALE_RUN_REAP_MINUTES - 1})
      WHERE id = ${first.runId}`;
    expect((await again(randomUUID())).busy).toBe(true);

    // Quiet past the cutoff: the turn is dead. The next turn takes the row and owns it.
    await migrator`
      UPDATE moe_runs SET last_message_at = now() - make_interval(mins => ${STALE_RUN_REAP_MINUTES + 1})
      WHERE id = ${first.runId}`;
    const next = randomUUID();
    const taken = await again(next);
    expect(taken.busy).toBeUndefined();
    expect(taken.isContinuation).toBe(true);
    const [row] = (await migrator`
      SELECT status, round_id FROM moe_runs WHERE id = ${first.runId}
    `) as unknown as Array<{ status: string; round_id: string }>;
    expect(row).toEqual({ status: "running", round_id: next });
  });

  it("startOrContinueRun with an unknown sessionId falls through to fresh start (no 500)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const staleSession = "00000000-0000-0000-0000-0000000000ff";
    const result = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, sessionId: staleSession, title: "Stale restart" }
    );
    expect(result.runId).not.toBe(staleSession);
    expect(result.isContinuation).toBe(false);
    expect(result.priorMessageCount).toBe(0);
  });

  it("finalizeRun sets status + ended_at and accumulates token totals", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "Finalize" }
    );

    await finalizeRun(
      db,
      { userId, orgId },
      {
        runId,
        roundId: ROUND,
        status: "completed",
        stopReason: "end_turn",
        fallbackUsed: false,
        addInputTokens: 100,
        addOutputTokens: 50,
        addCacheCreationTokens: 20,
        addCreditsBilled: 170,
      }
    );

    const [row] = (await migrator`
      SELECT status, ended_at, total_input_tokens, total_output_tokens,
             total_cache_creation_tokens, total_credits_billed,
             fallback_used, stop_reason
      FROM moe_runs WHERE id = ${runId}
    `) as unknown as Array<{
      status: string;
      ended_at: Date | null;
      total_input_tokens: number;
      total_output_tokens: number;
      total_cache_creation_tokens: number;
      total_credits_billed: number;
      fallback_used: boolean;
      stop_reason: string;
    }>;
    expect(row.status).toBe("completed");
    expect(row.ended_at).not.toBeNull();
    expect(row.total_input_tokens).toBe(100);
    expect(row.total_output_tokens).toBe(50);
    expect(row.total_cache_creation_tokens).toBe(20);
    expect(row.total_credits_billed).toBe(170);
    expect(row.fallback_used).toBe(false);
    expect(row.stop_reason).toBe("end_turn");
  });

  // A run the analyst stopped must still say so after a reload. The
  // cancel route writes 'cancelled' the moment Stop is pressed; the
  // producer's abort finalize arrives a poll later with nothing of its
  // own to say, and used to overwrite it with null — after which the
  // chat could no longer tell a user stop from a dropped connection and
  // told the analyst they had navigated away.
  it("finalizeRun keeps a stop reason already on the row when it has none", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "Stopped by the analyst" }
    );
    await migrator`UPDATE moe_runs SET stop_reason = 'cancelled' WHERE id = ${runId}`;

    await finalizeRun(
      db,
      { userId, orgId },
      {
        runId,
        roundId: ROUND,
        status: "aborted",
        stopReason: null,
        fallbackUsed: false,
        addInputTokens: 0,
        addOutputTokens: 0,
        addCacheCreationTokens: 0,
        addCreditsBilled: 0,
      }
    );
    const [kept] = (await migrator`
      SELECT status, stop_reason FROM moe_runs WHERE id = ${runId}
    `) as unknown as Array<{ status: string; stop_reason: string | null }>;
    expect(kept.status).toBe("aborted");
    expect(kept.stop_reason).toBe("cancelled");

    // A finalize that DOES have a reason still writes it — preserving
    // must not turn the column read-only.
    await finalizeRun(
      db,
      { userId, orgId },
      {
        runId,
        roundId: ROUND,
        status: "errored",
        stopReason: "persist_failed",
        fallbackUsed: false,
        addInputTokens: 0,
        addOutputTokens: 0,
        addCacheCreationTokens: 0,
        addCreditsBilled: 0,
      }
    );
    const [overwritten] = (await migrator`
      SELECT stop_reason FROM moe_runs WHERE id = ${runId}
    `) as unknown as Array<{ stop_reason: string | null }>;
    expect(overwritten.stop_reason).toBe("persist_failed");
  });

  // B-2 (S5): with Redis down the turn could outlive a Stop; its late 'completed' must not overwrite the cancel.
  it("a late 'completed' finalize never reopens or relabels a row the cancel route closed", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "Stopped, then finished" }
    );
    await migrator`UPDATE moe_runs SET status = 'aborted', stop_reason = 'cancelled' WHERE id = ${runId}`;
    await finalizeRun(
      db,
      { userId, orgId },
      {
        runId,
        roundId: ROUND,
        status: "completed",
        stopReason: "end_turn",
        fallbackUsed: false,
        addInputTokens: 12,
        addOutputTokens: 3,
        addCacheCreationTokens: 0,
        addCreditsBilled: 0,
      }
    );
    const [r] = (await migrator`
      SELECT status, stop_reason, total_input_tokens FROM moe_runs WHERE id = ${runId}
    `) as unknown as Array<{
      status: string;
      stop_reason: string | null;
      total_input_tokens: number;
    }>;
    expect(r.status).toBe("aborted");
    expect(r.stop_reason).toBe("cancelled");
    // The totals still add.
    expect(Number(r.total_input_tokens)).toBe(12);
  });

  // Review of PR #915, finding 1: Stop, then send at once. The stopped turn's late finalize (aborted, errored or
  // completed) must leave the row of the turn that took it: neither abort it nor close it.
  it("a stopped turn's late finalize never touches the row of the turn sent after it", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const first = randomUUID();
    const next = randomUUID();
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: first, title: "Stopped, then sent again" }
    );
    // Stop: the cancel route flips the row for the turn that owns it.
    await migrator`
      UPDATE moe_runs SET status = 'aborted', stop_reason = 'cancelled', ended_at = now()
      WHERE id = ${runId} AND round_id = ${first}`;
    const second = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, sessionId: runId, roundId: next, title: "ignored" }
    );
    expect(second.busy).toBeUndefined();

    const late = (status: "aborted" | "errored" | "completed") =>
      finalizeRun(
        db,
        { userId, orgId },
        {
          runId,
          roundId: first,
          status,
          stopReason: status === "aborted" ? "cancelled" : "end_turn",
          errorMessage: status === "errored" ? "late" : null,
          fallbackUsed: true,
          addInputTokens: 5,
          addOutputTokens: 1,
          addCacheCreationTokens: 0,
          addCreditsBilled: 0,
          lastPersistedFrameId: 999,
        }
      );
    const row = async () =>
      (
        (await migrator`
          SELECT status, round_id, ended_at, stop_reason, error_message, fallback_used,
                 last_persisted_frame_id, total_input_tokens
          FROM moe_runs WHERE id = ${runId}`) as unknown as Array<{
          status: string;
          round_id: string;
          ended_at: Date | null;
          stop_reason: string | null;
          error_message: string | null;
          fallback_used: boolean;
          last_persisted_frame_id: number | null;
          total_input_tokens: number;
        }>
      )[0]!;
    for (const status of ["aborted", "errored", "completed"] as const) {
      await late(status);
      const r = await row();
      expect(r.status).toBe("running");
      expect(r.round_id).toBe(next);
      expect(r.error_message).toBeNull();
      expect(r.fallback_used).toBe(false);
      expect(r.last_persisted_frame_id).not.toBe(999);
    }
    // The stopped turn's spend still lands on the chat.
    expect(Number((await row()).total_input_tokens)).toBe(15);

    // The turn that owns the row closes it as usual.
    await finalizeRun(
      db,
      { userId, orgId },
      {
        runId,
        roundId: next,
        status: "completed",
        stopReason: "end_turn",
        fallbackUsed: false,
        addInputTokens: 0,
        addOutputTokens: 0,
        addCacheCreationTokens: 0,
        addCreditsBilled: 0,
      }
    );
    const done = await row();
    expect(done.status).toBe("completed");
    expect(done.stop_reason).toBe("end_turn");
  });

  // Coordinator's report (22 Oct night), same root cause as finding 1: after a reload, a stopped turn's answer and done
  // line showed under the question sent after the Stop. Its row was inserted after that question.
  it("a stopped turn stores no new row under the next turn's question; its earlier row stays in place", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const ctx = { userId, orgId };
    const stopped = randomUUID();
    const next = randomUUID();
    const { runId } = await startOrContinueRun(db, ctx, {
      workspaceId: wsId,
      roundId: stopped,
      title: "Stopped mid-answer",
    });
    await appendMessage(db, ctx, {
      runId,
      role: "user",
      segments: [{ type: "text", text: "First question" }],
    });
    // The stopped turn had saved one row before the Stop.
    const early = await upsertAssistantTurnMessage(db, ctx, {
      runId,
      existing: null,
      segments: [{ type: "text", text: "Partial" }],
      lastPersistedFrameId: 4,
      roundId: stopped,
    });
    expect(early).not.toBeNull();
    // Stop, then the next question at once.
    await migrator`UPDATE moe_runs SET status = 'aborted' WHERE id = ${runId} AND round_id = ${stopped}`;
    await startOrContinueRun(db, ctx, {
      workspaceId: wsId,
      sessionId: runId,
      roundId: next,
      title: "ignored",
    });
    await appendMessage(db, ctx, {
      runId,
      role: "user",
      segments: [{ type: "text", text: "Queued question" }],
    });

    // The stopped turn's late writes: an update of its own row (kept where it is) and a would-be new row (refused).
    await upsertAssistantTurnMessage(db, ctx, {
      runId,
      existing: early,
      segments: [{ type: "text", text: "Partial, more" }],
      lastPersistedFrameId: 90,
      roundId: stopped,
    });
    const late = await upsertAssistantTurnMessage(db, ctx, {
      runId,
      existing: null,
      segments: [{ type: "text", text: "Late answer with its done line" }],
      lastPersistedFrameId: 99,
      roundId: stopped,
    });
    expect(late).toBeNull();

    const rows = (await migrator`
      SELECT role, segments FROM moe_messages WHERE run_id = ${runId} ORDER BY sequence_num
    `) as unknown as Array<{ role: string; segments: Array<{ text?: string }> }>;
    expect(rows.map((r) => [r.role, r.segments[0]?.text])).toEqual([
      ["user", "First question"],
      ["assistant", "Partial, more"],
      ["user", "Queued question"],
    ]);
    const [run] = (await migrator`
      SELECT last_persisted_frame_id FROM moe_runs WHERE id = ${runId}
    `) as unknown as Array<{ last_persisted_frame_id: number | null }>;
    // The next turn's resume cursor starts empty (its frames number from 1) and the stopped turn does not move it.
    expect(run.last_persisted_frame_id).toBeNull();
  });

  // Defect B (4 Nov 2026): every turn numbers its frames from 1 (one replay stream per turn), so the last turn's seam
  // (its frame 40) would make a reload of the next turn skip that turn's frames 1..40.
  it("a new turn starts the run's resume seam empty, and its own rounds move it", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const ctx = { userId, orgId };
    const first = randomUUID();
    const second = randomUUID();
    const { runId } = await startOrContinueRun(db, ctx, {
      workspaceId: wsId,
      roundId: first,
      title: "Two turns",
    });
    await finalizeRun(db, ctx, {
      runId,
      roundId: first,
      status: "completed",
      stopReason: null,
      fallbackUsed: false,
      addInputTokens: 0,
      addOutputTokens: 0,
      addCacheCreationTokens: 0,
      addCreditsBilled: 0,
      lastPersistedFrameId: 40,
    });
    const seam = async () =>
      (
        (await migrator`
          SELECT last_persisted_frame_id FROM moe_runs WHERE id = ${runId}
        `) as unknown as Array<{ last_persisted_frame_id: number | null }>
      )[0]!.last_persisted_frame_id;
    expect(await seam()).toBe(40);

    await startOrContinueRun(db, ctx, {
      workspaceId: wsId,
      sessionId: runId,
      roundId: second,
      title: "ignored",
    });
    expect(await seam()).toBeNull();

    await upsertAssistantTurnMessage(db, ctx, {
      runId,
      existing: null,
      segments: [{ type: "text", text: "Turn two, round one" }],
      lastPersistedFrameId: 3,
      roundId: second,
    });
    expect(await seam()).toBe(3);
  });

  // B-2 (S8): each research round moves last_message_at, so the reaper only frees a dead turn.
  it("touchRunActivity moves a running row's last_message_at, and leaves a closed one alone", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "Long turn" }
    );
    await migrator`UPDATE moe_runs SET last_message_at = now() - interval '20 minutes' WHERE id = ${runId}`;
    await touchRunActivity(db, { userId, orgId }, runId, ROUND);
    const ageOf = async () =>
      (
        (await migrator`
          SELECT extract(epoch FROM now() - last_message_at)::int AS age FROM moe_runs WHERE id = ${runId}
        `) as unknown as Array<{ age: number }>
      )[0].age;
    expect(await ageOf()).toBeLessThan(60);

    await migrator`
      UPDATE moe_runs SET status = 'completed', last_message_at = now() - interval '20 minutes' WHERE id = ${runId}`;
    await touchRunActivity(db, { userId, orgId }, runId, ROUND);
    expect(await ageOf()).toBeGreaterThan(60 * 19);
  });

  it("finalizeRun is additive across multiple calls (continuation-friendly)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "Additive totals" }
    );
    await finalizeRun(
      db,
      { userId, orgId },
      {
        runId,
        roundId: ROUND,
        status: "completed",
        stopReason: "end_turn",
        fallbackUsed: false,
        addInputTokens: 10,
        addOutputTokens: 5,
        addCacheCreationTokens: 0,
        addCreditsBilled: 15,
      }
    );
    await finalizeRun(
      db,
      { userId, orgId },
      {
        runId,
        roundId: ROUND,
        status: "completed",
        stopReason: "end_turn",
        fallbackUsed: true,
        addInputTokens: 7,
        addOutputTokens: 3,
        addCacheCreationTokens: 1,
        addCreditsBilled: 11,
      }
    );
    const [row] = (await migrator`
      SELECT total_input_tokens, total_output_tokens,
             total_cache_creation_tokens, total_credits_billed, fallback_used
      FROM moe_runs WHERE id = ${runId}
    `) as unknown as Array<{
      total_input_tokens: number;
      total_output_tokens: number;
      total_cache_creation_tokens: number;
      total_credits_billed: number;
      fallback_used: boolean;
    }>;
    expect(row.total_input_tokens).toBe(17);
    expect(row.total_output_tokens).toBe(8);
    expect(row.total_cache_creation_tokens).toBe(1);
    expect(row.total_credits_billed).toBe(26);
    expect(row.fallback_used).toBe(true);
  });

  it("UNIQUE (run_id, sequence_num) blocks a duplicate-sequence insert", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "UNIQUE test" }
    );
    await appendMessage(
      db,
      { userId, orgId },
      {
        runId,
        role: "user",
        segments: [{ type: "text", text: "seq1" }],
      }
    );
    // Manually insert a row with sequence_num = 1 via migrator to
    // force the collision shape (appendMessage would compute 2).
    let thrown: unknown = null;
    try {
      await migrator`
        INSERT INTO moe_messages (run_id, role, segments, sequence_num)
        VALUES (${runId}, 'user', '[]'::jsonb, 1)
      `;
    } catch (err) {
      thrown = err;
    }
    expect(thrown).not.toBeNull();
    // Postgres unique violation SQLSTATE = 23505.
    expect((thrown as { code?: string }).code).toBe("23505");
  });

  it("upsertAssistantTurnMessage inserts once, then updates IN PLACE (one row per turn)", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "single-row turn" }
    );

    // Round 1 — a search round: tool calls, no prose yet. existing=null → insert.
    const r1 = await upsertAssistantTurnMessage(
      db,
      { userId, orgId },
      {
        runId,
        existing: null,
        segments: [],
        toolCalls: [
          { tool_use_id: "tu1", name: "web_search", status: "completed", input: {}, output: {} },
        ],
        lastPersistedFrameId: 5,
      }
    );

    // Round 2 — the synthesis round: accumulated segments + tool calls. existing set → update.
    const r2 = await upsertAssistantTurnMessage(
      db,
      { userId, orgId },
      {
        runId,
        existing: r1,
        segments: [{ type: "text", text: "Here are the top clubs." }],
        toolCalls: [
          { tool_use_id: "tu1", name: "web_search", status: "completed", input: {}, output: {} },
          { tool_use_id: "tu2", name: "cite", status: "completed", input: {}, output: {} },
        ],
        lastPersistedFrameId: 11,
      }
    );

    // Same row id + seq across both rounds.
    expect(r2!.id).toBe(r1!.id);
    expect(r2!.sequenceNum).toBe(r1!.sequenceNum);

    // Exactly ONE assistant row persisted for the turn (not one per round).
    const rows = (await migrator`
      SELECT id, segments, tool_calls FROM moe_messages
      WHERE run_id = ${runId} AND role = 'assistant'
    `) as unknown as Array<{ id: string; segments: unknown[]; tool_calls: unknown[] }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(r1!.id);
    // The row reflects the FINAL accumulated state (round 2), not round 1.
    expect(rows[0].segments).toEqual([{ type: "text", text: "Here are the top clubs." }]);
    expect(rows[0].tool_calls).toHaveLength(2);

    // The cold-resume seam advanced to round 2's frame id.
    const [run] = (await migrator`
      SELECT last_persisted_frame_id FROM moe_runs WHERE id = ${runId}
    `) as unknown as Array<{ last_persisted_frame_id: number }>;
    expect(run.last_persisted_frame_id).toBe(11);
  });

  // Issue #3 — round_id is the explicit identity a cold-resume compares
  // against a resumed stream's frames, replacing the "last message is an
  // assistant" positional guess that used to merge two different rounds'
  // text onto one bubble. Every call within ONE orchestrator invocation
  // shares the same roundId — pin that a later upsert doesn't drift it.
  it("upsertAssistantTurnMessage persists roundId on insert and re-asserts the SAME value on update", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "round-id turn" }
    );

    // `round_id` is a real Postgres `uuid` column — ROUND is minted exactly the way orchestrator.ts mints one
    // (randomUUID()), not a placeholder string; and it is the turn that owns the run row, as in the orchestrator.
    const roundId = ROUND;
    const r1 = await upsertAssistantTurnMessage(
      db,
      { userId, orgId },
      { runId, existing: null, segments: [], toolCalls: [], roundId }
    );
    const r2 = await upsertAssistantTurnMessage(
      db,
      { userId, orgId },
      {
        runId,
        existing: r1,
        segments: [{ type: "text", text: "done" }],
        toolCalls: [],
        roundId,
      }
    );

    const rows = (await migrator`
      SELECT round_id FROM moe_messages WHERE id = ${r2!.id}
    `) as unknown as Array<{ round_id: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].round_id).toBe(roundId);
  });

  it("appendMessage (legacy per-round path) persists roundId on the assistant row, and omits it for a user append", async () => {
    const db = drizzle(runtime) as unknown as Database;
    const { runId } = await startOrContinueRun(
      db,
      { userId, orgId },
      { workspaceId: wsId, roundId: ROUND, title: "legacy round-id turn" }
    );

    const roundId = randomUUID();
    await appendMessage(db, { userId, orgId }, { runId, role: "user", segments: [] });
    const assistantRow = await appendMessage(
      db,
      { userId, orgId },
      { runId, role: "assistant", segments: [], roundId }
    );

    const rows = (await migrator`
      SELECT role, round_id FROM moe_messages WHERE run_id = ${runId} ORDER BY sequence_num
    `) as unknown as Array<{ role: string; round_id: string | null }>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ role: "user", round_id: null });
    expect(rows[1]).toMatchObject({ role: "assistant", round_id: roundId });
    expect(assistantRow.id).toBeTruthy();
  });

  // Sprint 1B (B) — atomic seam bump at finalize (dark: MOE_SEAM_ATOMIC).
  it("finalizeRun advances the seam past the last round, GREATEST-guarded", async () => {
    const prev = process.env.MOE_SEAM_ATOMIC;
    process.env.MOE_SEAM_ATOMIC = "1";
    try {
      const db = drizzle(runtime) as unknown as Database;
      const { runId } = await startOrContinueRun(
        db,
        { userId, orgId },
        { workspaceId: wsId, roundId: ROUND, title: "seam finalize" }
      );
      // A round persisted at frame 11 (the per-round seam).
      const r1 = await upsertAssistantTurnMessage(
        db,
        { userId, orgId },
        {
          runId,
          existing: null,
          segments: [{ type: "text", text: "Answer." }],
          lastPersistedFrameId: 11,
        }
      );
      expect(r1!.id).toBeDefined();

      // Finalize emits the terminal region at frame 14 — the seam must advance
      // to cover it so a resume-after-complete replays nothing.
      await finalizeRun(
        db,
        { userId, orgId },
        {
          runId,
          roundId: ROUND,
          status: "completed",
          stopReason: "end_turn",
          fallbackUsed: false,
          addInputTokens: 0,
          addOutputTokens: 0,
          addCacheCreationTokens: 0,
          addCreditsBilled: 0,
          lastPersistedFrameId: 14,
        }
      );
      const [after] = (await migrator`
        SELECT last_persisted_frame_id FROM moe_runs WHERE id = ${runId}
      `) as unknown as Array<{ last_persisted_frame_id: number }>;
      expect(after.last_persisted_frame_id).toBe(14);

      // GREATEST guard: a smaller/stale id can never rewind the seam.
      await finalizeRun(
        db,
        { userId, orgId },
        {
          runId,
          roundId: ROUND,
          status: "completed",
          stopReason: "end_turn",
          fallbackUsed: false,
          addInputTokens: 0,
          addOutputTokens: 0,
          addCacheCreationTokens: 0,
          addCreditsBilled: 0,
          lastPersistedFrameId: 9,
        }
      );
      const [after2] = (await migrator`
        SELECT last_persisted_frame_id FROM moe_runs WHERE id = ${runId}
      `) as unknown as Array<{ last_persisted_frame_id: number }>;
      expect(after2.last_persisted_frame_id).toBe(14);
    } finally {
      if (prev === undefined) delete process.env.MOE_SEAM_ATOMIC;
      else process.env.MOE_SEAM_ATOMIC = prev;
    }
  });

  // Sprint 1B (B) — segment-level idempotency at the persist boundary.
  it("upsertAssistantTurnMessage collapses an exact adjacent-duplicate block under the flag", async () => {
    const prev = process.env.MOE_SEAM_ATOMIC;
    process.env.MOE_SEAM_ATOMIC = "1";
    try {
      const db = drizzle(runtime) as unknown as Database;
      const { runId } = await startOrContinueRun(
        db,
        { userId, orgId },
        { workspaceId: wsId, roundId: ROUND, title: "seg idempotency" }
      );
      const dupPara = "The market grew 23% year over year.";
      const r = await upsertAssistantTurnMessage(
        db,
        { userId, orgId },
        {
          runId,
          existing: null,
          segments: [
            { type: "text", text: dupPara },
            { type: "text", text: dupPara },
          ],
          lastPersistedFrameId: 3,
        }
      );
      const rows = (await migrator`
        SELECT segments FROM moe_messages WHERE id = ${r!.id}
      `) as unknown as Array<{ segments: unknown[] }>;
      expect(rows[0].segments).toEqual([{ type: "text", text: dupPara }]);
    } finally {
      if (prev === undefined) delete process.env.MOE_SEAM_ATOMIC;
      else process.env.MOE_SEAM_ATOMIC = prev;
    }
  });
});
