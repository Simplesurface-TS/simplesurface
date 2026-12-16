// H6: the live turn box against the real table: written at seq 0 for any chat (a live user's included), skipped by the
// turn lists and step reads, reaped with the record, read by Check a run (what Moe knew, what it did, the claim
// mismatch), listed for the turn picker, and made into a draft eval case. DB-backed (real Fastify, real adminDb),
// skipped without DATABASE_URL like moe-bench.test.ts.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq } from "drizzle-orm";
import type {
  BenchBoxTurnsResponse,
  BenchEvalDraftResponse,
  BenchRunListItem,
  BenchSet,
  BenchTurnBoxResponse,
  LedgerEntry,
  TurnBox,
} from "@simplesurface/shared";
import type { Database } from "../../../db/index.js";
import * as schema from "../../../db/schema.js";
import { reapOldSteps } from "../../../lib/moe-trace-reap.js";
import { dbTraceStore } from "../../../moe-next/trace.js";
import { turnBoxRow, writeTurnBox } from "../../../moe-next/turn-box.js";
import { ledgerCallRecord } from "../../../moe-next/history-did.js";
import { turnRounds } from "../../../evals/bench/records.js";
import adminMoeBenchRoutes from "../moe-bench.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("the live turn box (H6, CI Postgres only)", () => {
  // Fixture ids namespaced 'bbbb-…06xx' so they never collide with other suites'.
  const id = (n: number) => `00000000-0000-0000-bbbb-0000000006${String(n).padStart(2, "0")}`;
  const adminId = id(1);
  const orgId = id(2);
  const clientWs = id(3);
  const clientRun = id(4);
  const firstRound = id(5);
  const secondRound = id(6);
  const oldRound = id(7);

  let migrator: ReturnType<typeof postgres>;
  let adminDb: Database;
  let fastify: FastifyInstance;

  const refused: LedgerEntry = {
    seq: 1,
    tool: "place_on_canvas",
    outcome: "refused",
    what: 'table "Peers"',
    kind: "table",
    ids: {},
    landed: false,
    pass: "first",
  };

  const box = (ask: string, blocks: Record<string, unknown>[] = []): TurnBox => ({
    v: 1,
    content: { version: 12, draft: false },
    ask,
    knew: {
      texts: [
        {
          id: "briefing",
          key: "prompt:briefing.BLOCKS",
          text: "FILES\n- Q3 plan.docx",
          fills: [
            {
              start: 8,
              end: 20,
              name: "files",
              key: "prompt:briefing.BLOCKS",
              source: "inventory.files[0].name",
              exact: false,
            },
          ],
        },
      ],
      situation: {
        self: { agent: "moe", tier: "casual", model: "m", depth: "quick" },
        workspace: { id: clientWs, chatAnswers: 1 },
        screen: {
          canvasOpen: false,
          docPanelOpen: false,
          activeDocumentId: null,
          openTabs: 0,
          selection: { canvasBlocks: [], passages: 0 },
        },
        inventory: {
          files: [{ documentId: id(30), name: "Q3 plan.docx", format: "docx", readByMoe: false }],
          simpledoc: null,
          filesMade: [],
          openOffers: [],
          canvas: { blocks, board: "" },
          images: [
            { id: "img-0000aaaa", alt: "A lighthouse", onCanvas: false, turn: 1 },
            { id: "img-0000bbbb", alt: "A harbour", onCanvas: false, turn: 1 },
          ],
        },
        reach: { offered: ["search", "place_on_canvas"], absent: [] },
        history: {
          turnsKept: 1,
          earlier: [{ turn: 1, ask: "Draw two pictures", ended: "answered", did: [] }],
        },
        turn: { pass: "first" },
        limits: null,
      },
    },
    did: { ended: "answered", entries: [refused], receipt: [] },
  });

  const write = (roundId: string, b: TurnBox, startedAt = Date.now()) =>
    writeTurnBox(
      dbTraceStore(adminDb),
      turnBoxRow({
        runId: clientRun,
        roundId,
        workspaceId: clientWs,
        startedAt,
        endedAt: startedAt + 2_000,
        box: b,
      })
    );

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    adminDb = drizzle(migrator, { schema }) as unknown as Database;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id, role, is_admin)
      VALUES (${adminId}, 'admin-bb06@rls.test', 'Admin BB6', ${"clerk_" + adminId}, 'admin', true)
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_bbbb_f1', 'Org turn box')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    // A user's own workspace, not a bench one: the box is kept for every turn.
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${clientWs}, 'Client notes', ${adminId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${clientRun}, ${clientWs}, ${adminId}, 'client run')
      ON CONFLICT (id) DO NOTHING`;
    await write(firstRound, box("Draw two pictures"), Date.now() - 60_000);
    await write(secondRound, box("Put both pictures on the canvas", [{ id: "b1", type: "note" }]));
    await migrator`
      INSERT INTO moe_messages (run_id, role, segments, sequence_num, round_id) VALUES
        (${clientRun}, 'user', ${JSON.stringify([{ type: "text", text: "Put both pictures on the canvas" }])}::jsonb, 3, null)`;
    await migrator`
      INSERT INTO moe_messages (run_id, role, segments, tool_calls, sequence_num, round_id) VALUES
        (${clientRun}, 'assistant',
         ${JSON.stringify([{ type: "text", text: "Done. I've placed both pictures on the canvas." }])}::jsonb,
         ${JSON.stringify([ledgerCallRecord(secondRound, { ended: "answered", entries: [refused] })])}::jsonb,
         4, ${secondRound})`;

    fastify = Fastify({ logger: false });
    fastify.decorate("adminDb", adminDb as unknown as FastifyInstance["adminDb"]);
    fastify.decorate("authenticate", async (request: { authUser?: unknown }) => {
      request.authUser = {
        id: adminId,
        clerkUserId: `clerk_${adminId}`,
        email: "admin-bb06@rls.test",
        displayName: "Admin BB6",
        activeOrgId: null,
        activeClerkOrgId: null,
      };
    });
    // The live-named service: the box read still opens a user's chat.
    await fastify.register(adminMoeBenchRoutes, { env: { K_SERVICE: "blitz-v3-api-staging" } });
  });

  afterAll(async () => {
    await migrator`DELETE FROM moe_content_drafts WHERE user_id = ${adminId}`;
    await migrator`DELETE FROM moe_run_steps WHERE run_id = ${clientRun}`;
    await migrator`DELETE FROM moe_messages WHERE run_id = ${clientRun}`;
    await migrator`DELETE FROM moe_runs WHERE id = ${clientRun}`;
    await migrator`DELETE FROM workspaces WHERE id = ${clientWs}`;
    await migrator`DELETE FROM admin_audit_log WHERE actor_user_id = ${adminId}`;
    await migrator`DELETE FROM users WHERE id = ${adminId}`;
    await migrator`DELETE FROM orgs WHERE id = ${orgId}`;
    await fastify?.close();
    await migrator?.end();
  });

  it("is one row at seq 0 per turn, of a user's chat too, and no turn list or step read serves it", async () => {
    const rows = await adminDb
      .select({ seq: schema.moeRunSteps.seq, kind: schema.moeRunSteps.kind })
      .from(schema.moeRunSteps)
      .where(eq(schema.moeRunSteps.runId, clientRun));
    expect(rows).toEqual([
      { seq: 0, kind: "note" },
      { seq: 0, kind: "note" },
    ]);
    expect(await turnRounds(adminDb, clientRun)).toEqual([]);
    // Asked for by its round, the box-only turn is still no listed turn.
    const list = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/runs?limit=200&round=${secondRound}`,
    });
    expect(list.statusCode).toBe(200);
    const runs = (list.json() as { runs: BenchRunListItem[] }).runs;
    expect(runs).toEqual([]);
    const steps = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/runs/${clientRun}/steps?roundId=${secondRound}`,
    });
    expect(steps.statusCode).toBe(404);
  });

  it("serves what Moe knew and did for any turn, with the ledger as saved on the answer and the mismatch", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/runs/${clientRun}/turns/${secondRound}/box`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as BenchTurnBoxResponse;
    expect(body.box?.content.version).toBe(12);
    expect(body.box?.knew?.texts[0]?.fills[0]?.source).toBe("inventory.files[0].name");
    expect(body.did.entries.map((e) => e.outcome)).toEqual(["refused"]);
    expect(body.did.mismatches).toEqual([
      { seq: 1, kind: "claims_done", quote: "I've placed both pictures on the canvas." },
    ]);
    // An earlier turn of the chat, picked by its round: its box, no answer saved.
    const first = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/runs/${clientRun}/turns/${firstRound}/box`,
    });
    expect((first.json() as BenchTurnBoxResponse).box?.ask).toBe("Draw two pictures");
    const none = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/runs/${clientRun}/turns/${id(40)}/box`,
    });
    expect(none.statusCode).toBe(404);
  });

  it("lists the chat's boxed turns, oldest first, for the turn picker", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: `/admin/moe/bench/chats/${clientRun}/boxes`,
    });
    const body = res.json() as BenchBoxTurnsResponse;
    expect(body.turns.map((t) => [t.roundId, t.ask, t.ended])).toEqual([
      [firstRound, "Draw two pictures", "answered"],
      [secondRound, "Put both pictures on the canvas", "answered"],
    ]);
  });

  it("makes the turn a case in the caller's draft of the golden conversations, seeded from the box", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: `/admin/moe/bench/runs/${clientRun}/turns/${secondRound}/eval-draft`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as BenchEvalDraftResponse;
    expect(body).toEqual({
      key: "rule:evalset.golden-conversations",
      setId: "golden-conversations",
      caseId: `turn-${secondRound.slice(0, 8)}`,
    });
    const [draft] = await adminDb
      .select({ value: schema.moeContentDrafts.value })
      .from(schema.moeContentDrafts)
      .where(
        and(eq(schema.moeContentDrafts.userId, adminId), eq(schema.moeContentDrafts.key, body.key))
      );
    const set = draft!.value as BenchSet;
    const made = set.cases.at(-1)!;
    expect(made.id).toBe(body.caseId);
    expect(made.turns[0]!.ask).toBe("Put both pictures on the canvas");
    expect(made.seed).toMatchObject({
      canvas: { open: false, blocks: [{ id: "b1", type: "note" }] },
      screen: { docPanelOpen: false },
      from: { runId: clientRun, roundId: secondRound, contentVersion: 12 },
    });
    expect(made.seed?.images).toHaveLength(2);
    expect(made.seed?.history?.[0]?.ask).toBe("Draw two pictures");
    // A second one from the same turn gets its own id, on top of the draft.
    const again = await fastify.inject({
      method: "POST",
      url: `/admin/moe/bench/runs/${clientRun}/turns/${secondRound}/eval-draft`,
    });
    expect((again.json() as BenchEvalDraftResponse).caseId).toBe(
      `turn-${secondRound.slice(0, 8)}-2`
    );
  });

  it("is reaped with the record after 90 days", async () => {
    await write(oldRound, box("old"));
    await migrator`
      UPDATE moe_run_steps SET created_at = now() - interval '91 days'
      WHERE run_id = ${clientRun} AND round_id = ${oldRound}`;
    await reapOldSteps(adminDb);
    const left = await adminDb
      .select({ roundId: schema.moeRunSteps.roundId })
      .from(schema.moeRunSteps)
      .where(eq(schema.moeRunSteps.runId, clientRun));
    expect(left.map((r) => r.roundId).sort()).toEqual([firstRound, secondRound].sort());
  });
});
