// The file jobs' money and restart rules against the real tables (fix round, items A3, C3, C4). DB-backed: skipped
// without DATABASE_URL.
import "dotenv/config";
import { DEFAULT_LOOK } from "../../simpleslides/bench/looks.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../../db/index.js";
import * as schema from "../../db/schema.js";
import { dbFileServices, staleFileJobCharge } from "../../routes/moe/files.js";
import { deckEditServices } from "../../routes/moe/deck-edit-services.js";
import {
  dbFileJobStore,
  failStaleFileJobs,
  saveCard,
  type FileJobRecord,
  type FileServices,
} from "../file-jobs.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("file jobs on Postgres (A3, C3, C4)", () => {
  const id = (n: number) => `00000000-0000-0000-cccc-0000000002${String(n).padStart(2, "0")}`;
  const orgId = id(1);
  const userId = id(2);
  const wsId = id(3);
  const runId = id(4);
  const job = (n: number) => id(10 + n);
  const teamUserId = id(5);
  const accountId = id(6);
  /** A user of no workspace here: RLS shows them no card. */
  const outsiderId = id(7);
  let client: ReturnType<typeof postgres>;
  let db: Database;
  /** The runtime role, RLS on (S6's card saves): what the API itself connects as. */
  let runtime: ReturnType<typeof postgres>;
  let rdb: Database;

  beforeAll(async () => {
    client = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(client, { schema }) as unknown as Database;
    runtime = postgres(RUNTIME_URL!, { max: 4, idle_timeout: 5 });
    rdb = drizzle(runtime, { schema }) as unknown as Database;
    await client`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES (${orgId}, 'clerk_cccc_b2', 'Org jobs', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await client`
      INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, 'jobs@rls.test', 'Jobs', 'clerk_u_cccc_b2')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await client`
      INSERT INTO users (id, email, name, clerk_user_id, role)
      VALUES (${teamUserId}, 'team@rls.test', 'Team', 'clerk_u_cccc_b2t', 'admin')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await client`
      INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${outsiderId}, 'outsider@rls.test', 'Outsider', 'clerk_u_cccc_b2o')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await client`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'jobs', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await client`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${wsId}, ${userId}, 'owner')
      ON CONFLICT DO NOTHING`;
    await client`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${runId}, ${wsId}, ${userId}, 'jobs run')
      ON CONFLICT (id) DO NOTHING`;
    // The analyst's own balance: a job a restart cut off is charged from it (the one billing rule).
    await client`
      INSERT INTO credit_accounts (id, owner_type, owner_id, plan, balance_credits, lifetime_granted_credits)
      VALUES (${accountId}, 'user', ${userId}, 'trial', 100, 100)
      ON CONFLICT (id) DO NOTHING`;
    // Three running jobs: two with a fresh beat, one whose beat is five minutes old (a restart cut it off, it spent 4¢).
    const put = (n: number, beat: string, spent: string) => client`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, spent_usd, heartbeat_at, detail)
      VALUES (${job(n)}, 'job', ${wsId}, ${userId}, ${runId}, 'pptx', 'running', ${spent},
              now() - ${beat}::interval, '{"steps":[],"capUsd":1,"title":"Deck"}'::jsonb)
      ON CONFLICT (id) DO NOTHING`;
    await put(1, "0 seconds", "0.01");
    await put(2, "5 seconds", "0.02");
    await put(3, "5 minutes", "0.04");
  });

  afterAll(async () => {
    await client`DELETE FROM metered_usage_events WHERE idempotency_key LIKE ${"file-job:" + id(10).slice(0, 24) + "%"}`;
    await client`DELETE FROM file_jobs WHERE workspace_id = ${wsId}`;
    await client`DELETE FROM credit_ledger WHERE account_id = ${accountId}`;
    await client`DELETE FROM credit_accounts WHERE id = ${accountId}`;
    await client`DELETE FROM moe_runs WHERE id = ${runId}`;
    await client`DELETE FROM workspace_members WHERE workspace_id = ${wsId}`;
    await client`DELETE FROM workspaces WHERE id = ${wsId}`;
    await client`DELETE FROM users WHERE id IN (${userId}, ${teamUserId}, ${outsiderId})`;
    await client`DELETE FROM orgs WHERE id = ${orgId}`;
    await client.end();
    await runtime.end();
  });

  it("C4b: a newer card replaces the chat's earlier open ones, never a newer one, and records which replaced it", async () => {
    const store = dbFileJobStore(db, { userId, orgId });
    const offer = (n: number, format: "pptx" | "xlsx" = "pptx") =>
      store.insertOffer({
        id: id(30 + n),
        kind: "offer",
        workspaceId: wsId,
        userId,
        threadId: runId,
        documentId: null,
        format,
        status: "open",
        estimateUsd: 0.1,
        quoteUsd: 0.12,
        detail: {
          documentTitle: `Deck ${n}`,
          units: "3 slides",
          questions: [],
          partsWithMaterial: 0,
          partsTotal: 0,
          alternatives: [],
          blocked: null,
          balanceUsd: null,
          jobId: null,
        },
      });
    // A workbook card first: deck cards never replace it (a chat may ask for two files).
    await offer(0, "xlsx");
    await offer(1);
    await offer(2);
    await offer(3);
    expect((await store.openOffers(runId, "pptx")).map((o) => o.id)).toEqual([
      id(33),
      id(32),
      id(31),
    ]);
    // The middle card's replace runs late (a racing call): it touches only the card made before it.
    await store.replaceOpenOffers(runId, id(32), "pptx");
    await store.replaceOpenOffers(runId, id(33), "pptx");
    const rows =
      await client`SELECT id, status, detail->>'replacedBy' AS by FROM file_jobs WHERE id IN (${id(31)}, ${id(32)}, ${id(33)}) ORDER BY id`;
    expect(rows.map((r) => [r.status, r.by])).toEqual([
      ["replaced", id(32)],
      ["replaced", id(33)],
      ["open", null],
    ]);
    expect((await store.openOffers(runId, "pptx")).map((o) => o.id)).toEqual([id(33)]);
    expect((await store.openOffers(runId, "xlsx")).map((o) => o.id)).toEqual([id(30)]);
  });

  it("walk 26 Nov: a deck asked apart leaves the cards in `keep` open; the rest are replaced as before", async () => {
    const store = dbFileJobStore(db, { userId, orgId });
    const offer = (n: number) =>
      store.insertOffer({
        id: id(60 + n),
        kind: "offer",
        workspaceId: wsId,
        userId,
        threadId: runId,
        documentId: null,
        format: "pptx",
        status: "open",
        estimateUsd: 0.1,
        quoteUsd: 0.12,
        detail: {
          documentTitle: `Deck ${n}`,
          units: "3 slides",
          questions: [],
          partsWithMaterial: 0,
          partsTotal: 0,
          alternatives: [],
          blocked: null,
          balanceUsd: null,
          jobId: null,
        },
      });
    // Clear what the test before left open in this chat.
    for (const o of await store.openOffers(runId, "pptx"))
      await store.updateOffer(o.id, { status: "declined" });
    await offer(1);
    await offer(2);
    await offer(3);
    await store.replaceOpenOffers(runId, id(63), "pptx", [id(61)]);
    expect((await store.openOffers(runId, "pptx")).map((o) => o.id)).toEqual([id(63), id(61)]);
    const [kept] = await client`SELECT status FROM file_jobs WHERE id = ${id(62)}`;
    expect(kept!.status).toBe("replaced");
  });

  it("S6: a card edit is saved on its version under a row lock; a stale or racing one is refused; an outsider can't touch it", async () => {
    // As the API runs it: the runtime role under RLS, the analyst a member of the chat's workspace.
    const store = dbFileJobStore(rdb, { userId, orgId });
    const svc = {
      store,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    } as never as FileServices;
    const card = id(40);
    const row = (n: number) => ({
      id: `r${n}`,
      title: `Point ${n}`,
      from: { answers: [1] },
      fromLabel: "From: answer 1",
    });
    await store.insertOffer({
      id: card,
      kind: "offer",
      workspaceId: wsId,
      userId,
      threadId: runId,
      documentId: null,
      format: "pptx",
      status: "open",
      estimateUsd: 0.1,
      quoteUsd: 0.12,
      detail: {
        documentTitle: "Pods",
        title: "Pods",
        units: "4 slides",
        questions: [],
        partsWithMaterial: 0,
        partsTotal: 0,
        alternatives: [],
        blocked: null,
        balanceUsd: null,
        jobId: null,
        outline: [row(1), row(2), row(3)],
        hints: { thesis: "Moe's one sentence" },
      },
    });
    const first = await saveCard(svc, card, {
      cardVersion: 0,
      outline: [
        { id: "r3", title: "" },
        { id: "r1", title: "Point one, retitled" },
      ],
      thesis: "The analyst's sentence",
    });
    expect(first).toMatchObject({ cardVersion: 1, thesis: "The analyst's sentence" });
    expect((first as { outline: { id: string }[] }).outline.map((r) => r.id)).toEqual(["r3", "r1"]);
    // Moe's rows stay as he made them; the edits sit beside them.
    const [saved] = await client`
      SELECT detail->'kept'->>'v' AS v, jsonb_array_length(detail->'outline') AS rows FROM file_jobs WHERE id = ${card}`;
    expect(saved).toMatchObject({ v: "1", rows: 3 });

    // Two saves racing on version 1 (two tabs, two people): one lands, the other is refused, never both.
    const raced = await Promise.all([
      saveCard(svc, card, { cardVersion: 1, outline: [{ id: "r1", title: "" }] }),
      saveCard(svc, card, { cardVersion: 1, outline: [{ id: "r2", title: "" }] }),
    ]);
    expect(raced.filter((r) => (r as { error?: string })?.error === "card_changed")).toHaveLength(
      1
    );
    expect(raced.filter((r) => (r as { cardVersion?: number })?.cardVersion === 2)).toHaveLength(1);
    // A save on a version long gone changes nothing.
    expect(await saveCard(svc, card, { cardVersion: 0, outline: [] })).toMatchObject({
      status: 409,
      error: "card_changed",
    });
    const [after] =
      await client`SELECT detail->'kept'->>'v' AS v FROM file_jobs WHERE id = ${card}`;
    expect(after!.v).toBe("2");

    // The end of a turn re-flagging Moe's rows (keepTurnCardFlags writes `outline`) leaves the analyst's edits whole.
    await store.updateOffer(card, {
      detail: { outline: [row(1), { ...row(2), flag: "Nothing to draw on yet." }, row(3)] },
    });
    const [kept] = await client`SELECT detail->'kept'->>'v' AS v FROM file_jobs WHERE id = ${card}`;
    expect(kept!.v).toBe("2");

    // RLS: someone outside the chat's workspace neither reads nor changes its card.
    const outsider = dbFileJobStore(rdb, { userId: outsiderId, orgId: null });
    expect(await outsider.getOffer(card)).toBeNull();
    const outSvc = { ...svc, store: outsider } as FileServices;
    expect(await saveCard(outSvc, card, { cardVersion: 2, outline: [] })).toBeNull();
    const [still] =
      await client`SELECT detail->'kept'->>'v' AS v FROM file_jobs WHERE id = ${card}`;
    expect(still!.v).toBe("2");

    // A card no longer open (started, replaced, put away) can't change.
    await store.updateOffer(card, { status: "declined" });
    expect(await saveCard(svc, card, { cardVersion: 2, outline: [] })).toMatchObject({
      error: "card_closed",
    });
  });

  it("Looks (S4): a look picked on the card is saved beside the analyst's other edits; the workspace's default is a column", async () => {
    const store = dbFileJobStore(rdb, { userId, orgId });
    const svc = {
      store,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    } as never as FileServices;
    const card = id(41);
    await store.insertOffer({
      id: card,
      kind: "offer",
      workspaceId: wsId,
      userId,
      threadId: runId,
      documentId: null,
      format: "pptx",
      status: "open",
      estimateUsd: 0.1,
      quoteUsd: 0.12,
      detail: {
        documentTitle: "Pods",
        title: "Pods",
        look: DEFAULT_LOOK,
        units: "2 slides",
        questions: [],
        partsWithMaterial: 0,
        partsTotal: 0,
        alternatives: [],
        blocked: null,
        balanceUsd: null,
        jobId: null,
        outline: [
          { id: "r1", title: "Point 1", from: { answers: [1] }, fromLabel: "From: answer 1" },
        ],
      },
    });
    // A look the Bench does not offer is not kept; an offered one is.
    await saveCard(svc, card, { cardVersion: 0, outline: [{ id: "r1", title: "" }], look: "gone" });
    const [none] =
      await client`SELECT detail->'kept'->>'look' AS look FROM file_jobs WHERE id = ${card}`;
    expect(none!.look).toBeNull();
    await saveCard(svc, card, {
      cardVersion: 1,
      outline: [{ id: "r1", title: "" }],
      look: DEFAULT_LOOK,
    });
    const [kept] =
      await client`SELECT detail->'kept'->>'look' AS look FROM file_jobs WHERE id = ${card}`;
    expect(kept!.look).toBe(DEFAULT_LOOK);
    // The workspace's default: nullable, none until set (migration 0148, no backfill).
    const [ws] = await client`SELECT default_look FROM workspaces WHERE id = ${wsId}`;
    expect(ws!.default_look).toBeNull();
    await client`UPDATE workspaces SET default_look = ${DEFAULT_LOOK} WHERE id = ${wsId}`;
    const [set] = await client`SELECT default_look FROM workspaces WHERE id = ${wsId}`;
    expect(set!.default_look).toBe(DEFAULT_LOOK);
    await client`UPDATE workspaces SET default_look = NULL WHERE id = ${wsId}`;
  });

  it("F1 timer: the recent jobs of a kind that finished made with their step times, newest first, the analyst's only", async () => {
    const deck = JSON.stringify({ deck: "simpleslides", outline: JSON.stringify([{}, {}, {}]) });
    const done = (n: number, ago: string, answers: string, stages: boolean) => client`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, finished_at, detail)
      VALUES (${job(n)}, 'job', ${wsId}, ${userId}, ${runId}, 'pptx', 'done', now() - ${ago}::interval,
              jsonb_build_object('steps', '[]'::jsonb, 'title', 'Deck', 'answers', ${answers}::jsonb,
                                 'stages', CASE WHEN ${stages} THEN '["2026-11-18T10:00:00.000Z"]'::jsonb END))
      ON CONFLICT (id) DO NOTHING`;
    await done(5, "3 minutes", deck, true);
    await done(6, "1 minute", deck, true);
    await done(7, "2 minutes", deck, false); // finished before the timer: no step times
    await done(8, "1 minute", JSON.stringify({ deck: "simpleslides", edit: "{}" }), true);
    await done(9, "1 minute", "{}", true); // a .pptx deck, not an HTML one
    const store = dbFileJobStore(rdb, { userId, orgId });
    const decks = await store.recentDone({ format: "pptx", deck: true, edit: false }, 20);
    expect(decks.map((d) => d.size)).toEqual([4, 4]);
    expect(decks[0]!.finishedAt.getTime()).toBeGreaterThan(decks[1]!.finishedAt.getTime());
    expect(decks[0]!.stages).toEqual(["2026-11-18T10:00:00.000Z"]);
    expect(await store.recentDone({ format: "pptx", deck: true, edit: false }, 1)).toHaveLength(1);
    expect(await store.recentDone({ format: "pptx", deck: true, edit: true }, 20)).toHaveLength(1);
    expect(await store.recentDone({ format: "pptx", deck: false, edit: false }, 20)).toHaveLength(
      1
    );
    expect(await store.recentDone({ format: "docx", deck: false, edit: false }, 20)).toEqual([]);
    // review-1415 m2: a deck's pace reads its own workspace's jobs alone (its cache key).
    const kind = { format: "pptx", deck: true, edit: false } as const;
    expect(await store.recentDone(kind, 20, wsId)).toHaveLength(2);
    expect(await store.recentDone(kind, 20, "00000000-0000-4000-8000-0000000000ff")).toEqual([]);
    // Another user's workspaces only: row security shows them none of these.
    const outsider = dbFileJobStore(rdb, { userId: outsiderId, orgId: null });
    expect(await outsider.recentDone({ format: "pptx", deck: true, edit: false }, 20)).toEqual([]);
  });

  it("counts only the jobs still beating: a job a restart cut off is not running any more (C3)", async () => {
    const store = dbFileJobStore(db, { userId, orgId });
    expect(await store.countRunning(userId)).toBe(2);
    expect(await store.countRunning("00000000-0000-0000-cccc-000000000999")).toBe(0);
  });

  it("the boot sweep fails the stale job with the plain line and charges what it metered up to its last beat (the one billing rule)", async () => {
    const fastify = {
      db,
      log: { info: () => {}, warn: () => {}, error: () => {} },
      ensureUserBillingAccount: async () => {},
    };
    const failed = await failStaleFileJobs(
      db,
      undefined,
      undefined,
      staleFileJobCharge(fastify as never)
    );
    expect(failed).toBe(1);
    const [row] =
      await client`SELECT status, charged_usd, detail FROM file_jobs WHERE id = ${job(3)}`;
    expect(row!.status).toBe("failed");
    expect((row!.detail as { endedNote: string }).endedNote).toBe(
      "It was interrupted by a restart. Start it again."
    );
    const [ev] = await client`
      SELECT provider_cost_usd, customer_cost_usd, billable, settled_ledger_id, tool, operation, workspace_id
      FROM metered_usage_events WHERE idempotency_key = ${"file-job:" + job(3)}`;
    expect(Number(ev!.provider_cost_usd)).toBeCloseTo(0.04, 6);
    expect(ev!.billable).toBe(true);
    expect(Number(ev!.customer_cost_usd)).toBeGreaterThan(0.04);
    expect(ev!.settled_ledger_id).not.toBeNull();
    expect(ev!.tool).toBe("make_file");
    expect(ev!.workspace_id).toBe(wsId);
    // The card says what it charged: the row carries the same amount as the ledger line.
    expect(Number(row!.charged_usd)).toBeCloseTo(Number(ev!.customer_cost_usd), 6);
    // The fresh jobs were left alone, and a second sweep finds nothing.
    const [fresh] = await client`SELECT status FROM file_jobs WHERE id = ${job(1)}`;
    expect(fresh!.status).toBe("running");
    expect(await failStaleFileJobs(db)).toBe(0);
  });

  it("a job ended twice (two instances) is charged once, and both ends say the same amount", async () => {
    const fastify = {
      db,
      log: { info: () => {}, warn: () => {}, error: () => {} },
      ensureUserBillingAccount: async () => {},
    };
    const svc = dbFileServices(fastify as never, { userId, orgId });
    const record = {
      id: job(2),
      userId,
      workspaceId: wsId,
      threadId: runId,
      documentId: null,
      format: "pptx",
      tier: "casual",
      detail: { title: "Deck", capUsd: 1 },
    } as unknown as FileJobRecord;
    const first = await svc.settle(record, 0.02, null, 0.02);
    const second = await svc.settle(record, 0.02, null, 0.02);
    expect(first.chargedUsd).toBeGreaterThan(0.02);
    expect(first.charged).toBe(true);
    // What it cost at our prices is what was charged, on a metered account.
    expect(first.costUsd).toBeCloseTo(first.chargedUsd, 6);
    expect(second.chargedUsd).toBeCloseTo(first.chargedUsd, 6);
    const rows = await client`
      SELECT billable FROM metered_usage_events WHERE idempotency_key = ${"file-job:" + job(2)}`;
    expect(rows).toHaveLength(1);
    const ledger = await client`
      SELECT id FROM credit_ledger WHERE account_id = ${accountId} AND action = 'make_file'`;
    // One line for the stale job above and one for this job: never a second line for the same job.
    expect(ledger).toHaveLength(2);
  });

  it("a team account's file spend is filed as internal, never as a missing account (decision 2)", async () => {
    const fastify = {
      db,
      log: { info: () => {}, warn: () => {}, error: () => {} },
      ensureUserBillingAccount: async () => {},
    };
    const svc = dbFileServices(fastify as never, { userId: teamUserId, orgId });
    const team = {
      id: job(7),
      userId: teamUserId,
      workspaceId: wsId,
      threadId: runId,
      documentId: null,
      format: "pptx",
      tier: "casual",
      detail: { title: "Deck" },
    } as unknown as FileJobRecord;
    const made = await svc.settle(team, 0.05, { units: "8 slides" } as never, 0.05);
    expect(made.chargedUsd).toBe(0);
    // Not charged, but the card still says what it cost at our prices ("6¢ · not charged").
    expect(made.charged).toBe(false);
    expect(made.costUsd).toBeGreaterThan(0.05);
    // A team account's stopped or failed job: the same internal row, nothing charged, its cost said.
    const ended = await svc.settle({ ...team, id: job(8) } as FileJobRecord, 0.03, null, 0.03);
    expect(ended).toMatchObject({ chargedUsd: 0, charged: false });
    expect(ended.costUsd).toBeGreaterThan(0.03);
    const rows = await client`
      SELECT idempotency_key, free_reason, billable, provider_cost_usd, account_id FROM metered_usage_events
      WHERE idempotency_key IN (${"file-job:" + job(7)}, ${"file-job:" + job(8)}) ORDER BY idempotency_key`;
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.free_reason).toBe("internal");
      expect(r.billable).toBe(false);
      expect(r.account_id).toBeNull();
    }
    expect(Number(rows[0]!.provider_cost_usd)).toBeCloseTo(0.05, 6);
    expect(Number(rows[1]!.provider_cost_usd)).toBeCloseTo(0.03, 6);
  });

  it("deck latency PR 2: the boot sweep ends a stale job that saved its deck early as done with that deck, charged as cut off", async () => {
    const deckId = "00000000-0000-0000-cccc-0000000002d1";
    const earlyJob = "00000000-0000-0000-cccc-0000000002e1";
    await client`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, storage_path, file_id, version)
      VALUES (${deckId}, ${wsId}, 'Deck', 'simpleslides', 'application/vnd.simplesurface.slides+json', 10, 0, ${userId},
              ${`workspaces/${wsId}/1-Deck.json`}, '00000000-0000-0000-cccc-0000000002d2', 1)
      ON CONFLICT (id) DO NOTHING`;
    const early = {
      documentId: deckId,
      version: 1,
      sha: "x",
      slides: {},
      fileName: "Deck",
      units: "5 slides",
    };
    await client`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, spent_usd, heartbeat_at, detail)
      VALUES (${earlyJob}, 'job', ${wsId}, ${userId}, ${runId}, 'pptx', 'running', '0.03', now(),
              ${JSON.stringify({ steps: [], capUsd: 1, title: "Deck", early })}::jsonb)
      ON CONFLICT (id) DO NOTHING`;
    const fastify = {
      db,
      adminDb: db,
      log: { info: () => {}, warn: () => {}, error: () => {} },
      ensureUserBillingAccount: async () => {},
    };
    // While it polishes, a change to its deck doesn't start (any member's: read across the workspace).
    const edits = deckEditServices(fastify as never, { userId, orgId: null } as never);
    expect(await edits.polishing(wsId, deckId)).toBe(true);
    expect(await edits.polishing(wsId, "00000000-0000-0000-cccc-0000000002d9")).toBe(false);
    // Its beat goes stale (the instance died): it is not polishing any more, and the sweep ends it.
    await client`UPDATE file_jobs SET heartbeat_at = now() - '5 minutes'::interval WHERE id = ${earlyJob}`;
    expect(await edits.polishing(wsId, deckId)).toBe(false);
    expect(
      await failStaleFileJobs(db, undefined, undefined, staleFileJobCharge(fastify as never))
    ).toBe(1);
    const [row] =
      await client`SELECT status, result_document_id, detail FROM file_jobs WHERE id = ${earlyJob}`;
    expect(row!.status).toBe("done");
    expect(row!.result_document_id).toBe(deckId);
    expect((row!.detail as { endedNote?: string }).endedNote).toBeUndefined();
    // What the card says of a made file, as the runner's own end writes it.
    expect(row!.detail).toMatchObject({ cutOff: true, fileName: "Deck", units: "5 slides" });
    expect(await edits.polishing(wsId, deckId)).toBe(false);
    const [ev] = await client`
      SELECT provider_cost_usd FROM metered_usage_events WHERE idempotency_key = ${"file-job:" + earlyJob}`;
    expect(Number(ev!.provider_cost_usd)).toBeCloseTo(0.03, 6);
  });
});
