/**
 * The filing record's parts row (the Moe bench's Document tab, shared bench-docs.ts), through the real filing route and
 * the real record gate (moe-next/scoped-record.ts scopedRecords), on the live-named service:
 *   - a plain user's filing (no bench marker) reads the report exactly as often as with recording off, makes no read for
 *     the gate and writes no row;
 *   - a spoofed marker from a workspace that is not a bench one costs the gate its one name read, and records nothing;
 *   - a bench filing writes `filing.parts` (the sids it touched, before and after) and reads the report no more often;
 *   - a filing inside a traced turn (put_in_report's path) names the turn, and the eval grader reads it back as the
 *     arm's document (moe-content/evals.ts armDocument).
 * Real database (CI Postgres); fake model and simple.doc bridge.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import { FILING_PARTS_LABEL, type FilingParts, type FilingSnapshot } from "@simplesurface/shared";
import { createHarness, type Harness } from "../../../test-utils/inject-sse.js";
import { registerFileRoutes } from "../file.js";
import { ThreadQueue } from "../../../moe-next/filing/queue.js";
import { model, yReport } from "../../../moe-next/filing/__tests__/helpers.js";
import { dbTraceStore, memoryTraceStore, startTurnRecord } from "../../../moe-next/trace.js";
import { attachCalls } from "../../../moe-next/call-capture.js";
import { NO_RECORDS, scopedRecords, type RecordStarter } from "../../../moe-next/scoped-record.js";
import { LIVE_SERVICE_NAME } from "../../../evals/bench/flag.js";
import { armDocument } from "../../../moe-content/evals.js";
import type { Database } from "../../../db/index.js";
import * as schema from "../../../db/schema.js";

const RUN =
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.length > 0 &&
  process.env.SKIP_DB_TESTS !== "1";

const LIVE = { MOE_TRACE: "1", K_SERVICE: LIVE_SERVICE_NAME };

describe.runIf(RUN)("the filing record's parts row", () => {
  const n = (k: number) => `00000000-0000-0000-0000-0000000006${k.toString(16).padStart(2, "0")}`;
  const orgId = n(0xd1);
  const userId = n(0xd2);
  const clerkOrgId = "clerk_6d1";
  const clerkUserId = "clerk_u_6d2";
  const benchWs = n(0xd3);
  /** The bench workspace's owner: a platform admin (a bench name alone records nothing; review of PR #915). */
  const benchOwner = n(0xd8);
  const userWs = n(0xd7);
  const accountId = n(0xd6);
  const runs = {
    baseline: n(0xe1),
    plain: n(0xe2),
    spoofed: n(0xe3),
    bench: n(0xe4),
    turn: n(0xe5),
    foreign: n(0xe6),
  };
  const headers = { "x-test-user-id": userId, "x-test-clerk-org-id": clerkOrgId };

  let harness: Harness;
  let adminDb: Database;
  const memory = memoryTraceStore();
  let current: RecordStarter = NO_RECORDS;
  let report = yReport("", userWs);
  let loads = 0;
  let gateSelects = 0;
  const queue = new ThreadQueue();
  const call = model({
    planner: {
      changes: [
        {
          kind: "add_section",
          afterSid: null,
          title: "Market size",
          level: 2,
          label: "Add Market size",
          what: "the 2025 size",
          uses: ["A1"],
        },
      ],
      next: ["Who sells most?"],
    },
    writer: () => ({ markdown: "The global EV market reached $18.2B in 2025 [1].", conflicts: [] }),
  });

  /** The admin handle the gate reads through, counting its reads (the real gate, instrumented). */
  const counted = (db: Database): Database =>
    new Proxy(db, {
      get(target, prop, recv) {
        if (prop === "select") gateSelects++;
        return Reflect.get(target, prop, recv) as unknown;
      },
    });

  beforeAll(async () => {
    harness = await createHarness({
      useRealDb: true,
      fixtures: { userId, clerkUserId, orgId, clerkOrgId, workspaceId: userWs },
      routes: (fastify) =>
        registerFileRoutes(fastify, {
          call,
          docPort: () => ({
            ...report.port,
            load: (id: string) => {
              loads++;
              return report.port.load(id);
            },
          }),
          skipApiKeyCheck: true,
          queue,
          // The starter each case uses; every one is the real scopedRecords (or none at all).
          records: { on: (g) => current.on(g), start: (h, g) => current.start(h, g) },
        }),
    });
    const m = harness.migratorClient!;
    adminDb = drizzle(m, { schema }) as unknown as Database;
    await m`INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, ${clerkOrgId}, 'Org 6D')
            ON CONFLICT (clerk_org_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id) VALUES (${userId}, 'u6d2@rls.test', 'U 6D2', ${clerkUserId})
            ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO users (id, email, name, clerk_user_id, role, is_admin)
            VALUES (${benchOwner}, 'a6d8@rls.test', 'A 6D8', 'clerk_u_6d8', 'admin', true)
            ON CONFLICT (clerk_user_id) DO NOTHING`;
    await m`INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
              (${userWs}, 'Client notes 6D', ${userId}, ${orgId}),
              (${benchWs}, 'bench WS 6D', ${benchOwner}, ${orgId})
            ON CONFLICT (id) DO NOTHING`;
    for (const ws of [userWs, benchWs])
      await m`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${userId}, 'owner')
              ON CONFLICT DO NOTHING`;
    await m`INSERT INTO credit_accounts (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
            VALUES (${accountId}, 'user', ${userId}, 'trial', 10000, 10000) ON CONFLICT (id) DO NOTHING`;
    for (const [key, runId] of Object.entries(runs)) {
      const ws = key === "bench" || key === "turn" ? benchWs : userWs;
      await m`INSERT INTO moe_runs (id, workspace_id, user_id, title, status)
              VALUES (${runId}, ${ws}, ${userId}, 'EV', 'completed')`;
      await m`INSERT INTO moe_messages (run_id, role, segments, sequence_num) VALUES
        (${runId}, 'user', ${JSON.stringify([{ type: "text", text: "How big is the EV market in 2025?" }])}::jsonb, 1),
        (${runId}, 'assistant', ${JSON.stringify([
          { type: "text", text: "The global EV market reached $18.2B in 2025" },
          { type: "cite", toolUseId: "t1", sourceIds: ["s1"] },
          { type: "text", text: "." },
        ])}::jsonb, 2)`;
      await m`INSERT INTO moe_sources (workspace_id, session_id, source_id, url, title)
              VALUES (${ws}, ${runId}, 's1', 'https://www.iea.org/reports/global-ev-outlook-2025', 'IEA Outlook 2025')`;
    }
  });

  afterAll(async () => {
    if (!harness) return;
    const m = harness.migratorClient!;
    const ids = Object.values(runs);
    await m`DELETE FROM metered_usage_events WHERE moe_run_id = ANY(${ids}::uuid[])`;
    await m`DELETE FROM moe_run_steps WHERE run_id = ANY(${ids}::uuid[])`;
    await m`DELETE FROM moe_sources WHERE workspace_id IN (${userWs}, ${benchWs})`;
    await m`DELETE FROM moe_runs WHERE workspace_id IN (${userWs}, ${benchWs})`;
    await m`DELETE FROM documents WHERE workspace_id IN (${userWs}, ${benchWs})`;
    await m`DELETE FROM workspace_members WHERE workspace_id IN (${userWs}, ${benchWs})`;
    await m`DELETE FROM workspaces WHERE id IN (${userWs}, ${benchWs})`;
    await m`DELETE FROM credit_ledger WHERE spent_by_user_id = ${userId}`;
    await m`DELETE FROM credit_accounts WHERE owner_type = 'user' AND owner_id = ${userId}`;
    await m`DELETE FROM users WHERE id IN (${userId}, ${benchOwner})`;
    await m`DELETE FROM orgs WHERE id = ${orgId}`;
    await harness.close();
  });

  /** One Add to report on a fresh report; returns the filing and the report reads it made. */
  const file = async (threadId: string, ws: string, bench?: boolean) => {
    report = yReport("", ws);
    loads = 0;
    gateSelects = 0;
    const res = await harness.fastify.inject({
      method: "POST",
      url: "/moe/file",
      headers,
      payload: {
        threadId,
        openDocumentId: null,
        forceMessageId: "latest",
        ...(bench ? { bench: true } : {}),
      },
    });
    expect(res.statusCode).toBe(201);
    const filing = res.json() as { id: string; documentId: string; entries: unknown[] };
    expect(filing.entries.length).toBeGreaterThan(0);
    return { filing, loads, gateSelects };
  };

  const rowsOf = (runId: string) => memory.rows.filter((r) => r.runId === runId);
  const flushed = () => new Promise((r) => setTimeout(r, 400));

  let baseline = 0;

  it("a filing that names a report from another workspace is refused: nothing adopted, filed or called", async () => {
    current = NO_RECORDS;
    // A report the user can open, but in their bench workspace, named from a chat in their other workspace.
    report = yReport("", benchWs);
    const calls = call.calls.length;
    const res = await harness.fastify.inject({
      method: "POST",
      url: "/moe/file",
      headers,
      payload: { threadId: runs.foreign, openDocumentId: n(0xf9), forceMessageId: "latest" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "other_workspace" });
    expect(call.calls.length).toBe(calls);
    expect(report.md()).not.toContain("$18.2B");
    const state = await harness.fastify.inject({
      method: "GET",
      url: `/moe/file/thread/${runs.foreign}`,
      headers,
    });
    expect(state.json()).toMatchObject({ documentId: null });
    const m = harness.migratorClient!;
    const stored = await m`
      SELECT 1 FROM moe_messages WHERE run_id = ${runs.foreign} AND tool_calls->0->>'name' = 'moe_file'`;
    expect(stored).toHaveLength(0);
  });

  it("baseline: with recording off, a filing reads the report a fixed number of times", async () => {
    current = NO_RECORDS;
    const r = await file(runs.baseline, userWs);
    baseline = r.loads;
    // The read before the filing, and the nudge's read after it.
    expect(baseline).toBe(2);
  });

  it("live service, a plain user's filing: no gate read, no extra report read, no row", async () => {
    current = scopedRecords(counted(adminDb), { store: memory, env: LIVE });
    const r = await file(runs.plain, userWs);
    await flushed();
    expect(r.gateSelects).toBe(0);
    expect(r.loads).toBe(baseline);
    expect(rowsOf(runs.plain)).toEqual([]);
  });

  it("live service, a spoofed bench marker from a plain workspace: the gate's one name read, nothing recorded", async () => {
    current = scopedRecords(counted(adminDb), { store: memory, env: LIVE });
    const r = await file(runs.spoofed, userWs, true);
    await flushed();
    expect(r.gateSelects).toBe(1);
    expect(r.loads).toBe(baseline);
    expect(rowsOf(runs.spoofed)).toEqual([]);
  });

  it("live service, a bench filing: the parts row, before and after, with no extra report read", async () => {
    current = scopedRecords(adminDb, { store: memory, env: LIVE });
    const { filing, loads: reads } = await file(runs.bench, benchWs, true);
    await flushed();
    // The after read is shared with the nudge's.
    expect(reads).toBe(baseline);
    const row = rowsOf(runs.bench).find((r) => r.label === FILING_PARTS_LABEL);
    expect(row, "no filing.parts row").toBeDefined();
    const out = row!.output as { parts: FilingParts; toolResult: FilingSnapshot };
    expect(out.parts.documentId).toBe(filing.documentId);
    expect(out.parts.added).toHaveLength(1);
    expect(out.parts.blocks).toBe(report.marked(filing.id));
    const snap = out.toolResult.parts.find((p) => p.sid === out.parts.added[0])!;
    expect(snap).toMatchObject({ change: "added", before: null, title: "Market size" });
    expect(snap.after).toContain("$18.2B");
  });

  it("a filing inside a traced turn names the turn, and the eval grader reads it back as the arm's document", async () => {
    const env = { MOE_TRACE: "1" };
    const store = dbTraceStore(adminDb);
    current = scopedRecords(adminDb, { store, env });
    const roundId = n(0xf1);
    // The turn's record, as the orchestrator opens it: its context is what put_in_report's filing runs inside.
    const turn = startTurnRecord({
      runId: runs.turn,
      roundId,
      workspaceId: benchWs,
      store,
      env,
      decided: true,
    });
    attachCalls(turn, roundId);
    const { filing } = await file(runs.turn, benchWs);
    await turn.finish({ ok: true });
    let doc = null;
    for (let i = 0; i < 40 && !doc; i++) {
      await new Promise((r) => setTimeout(r, 100));
      doc = await armDocument(adminDb, runs.turn, roundId);
    }
    expect(doc).toMatchObject({
      documentId: filing.documentId,
      filingIds: [filing.id],
      parts: [{ change: "added", title: "Market size", number: "1" }],
    });
    expect(doc!.parts[0]!.markdown).toContain("$18.2B");
  });
});
