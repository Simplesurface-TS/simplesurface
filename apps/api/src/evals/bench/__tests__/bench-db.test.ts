// The bench's reads and retention against the real tables (migration 0119). DB-backed: skipped without DATABASE_URL.
import "dotenv/config";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Database } from "../../../db/index.js";
import * as schema from "../../../db/schema.js";
import { putFile } from "../../../lib/file-store.js";
import { dbTraceStore, startTurnRecord } from "../../../moe-next/trace.js";
import { writeDocx } from "../../../moe-next/writers/docx.js";
import { reapOldSteps } from "../../../lib/moe-trace-reap.js";
import { grade } from "../grade.js";
import { loadGradeInput } from "../load.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("bench load + retention (migration 0119)", () => {
  const id = (n: number) => `00000000-0000-0000-bbbb-0000000001${String(n).padStart(2, "0")}`;
  const orgId = id(1);
  const userId = id(2);
  const wsId = id(3);
  const runId = id(4);
  const roundId = id(5);
  const offerId = id(6);
  const docId = id(7);
  const otherRound = id(8);
  const docxOfferId = id(9);
  const docxJobId = id(10);
  const docxDocId = id(11);
  const lateOfferId = id(12);
  const lateJobId = id(13);
  const storeDir = mkdtempSync(path.join(tmpdir(), "bench-db-store-"));
  const priorStore = process.env.LOCAL_FILE_STORE_DIR;

  let client: ReturnType<typeof postgres>;
  let db: Database;

  beforeAll(async () => {
    // The made Word file lives in a local file store of its own.
    process.env.LOCAL_FILE_STORE_DIR = storeDir;
    client = postgres(MIGRATOR_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(client, { schema }) as unknown as Database;
    await client`
      INSERT INTO orgs (id, clerk_org_id, name) VALUES (${orgId}, 'clerk_bbbb_b1', 'Org load')
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await client`
      INSERT INTO users (id, email, name, clerk_user_id)
      VALUES (${userId}, 'load@rls.test', 'Load', 'clerk_u_bbbb_b2')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await client`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES (${wsId}, 'bench load', ${userId}, ${orgId})
      ON CONFLICT (id) DO NOTHING`;
    await client`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES (${runId}, ${wsId}, ${userId}, 'load run')
      ON CONFLICT (id) DO NOTHING`;

    // The report: a simple.doc with one figure marked to check.
    await client`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes)
      VALUES (${docId}, ${wsId}, 'Coffee report', 'simpledoc', 'application/x-simpledoc', 0)
      ON CONFLICT (id) DO NOTHING`;
    const content = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Coffee report" }],
        },
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "1. Market" }] },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Market INR 5,000 crore (to check: source says 4,000)." },
          ],
        },
        {
          type: "table",
          attrs: { tid: "t1" },
          content: ["Type | Share", "Instant [1] | 40%"].map((row) => ({
            type: "tableRow",
            content: row.split(" | ").map((cell) => ({
              type: "tableCell",
              content: [{ type: "paragraph", content: [{ type: "text", text: cell }] }],
            })),
          })),
        },
      ],
    };
    await client`
      INSERT INTO simple_docs (document_id, yjs_state, content_json)
      VALUES (${docId}, decode('00', 'hex'), ${JSON.stringify(content)}::jsonb)
      ON CONFLICT (document_id) DO NOTHING`;

    // The conversation: a question (seq 1), the answer of the turn (seq 3, with a cite and an offer), and the
    // thread's file state naming the report (seq 2: written mid-turn, between the question and the answer).
    const answer = [
      { type: "text", text: "The coffee market is large [S1]." },
      { type: "cite", toolUseId: "cite-1", sourceIds: ["s1"], claim: "large" },
      { type: "file_offer", offerId },
      { type: "file_offer", offerId: docxOfferId },
    ];
    await client`
      INSERT INTO moe_messages (run_id, role, segments, sequence_num)
      VALUES (${runId}, 'user', ${JSON.stringify([{ type: "text", text: "How big?" }])}::jsonb, 1)`;
    await client`
      INSERT INTO moe_messages (run_id, role, segments, tool_calls, sequence_num)
      VALUES (${runId}, 'assistant', '[]'::jsonb,
        ${JSON.stringify([
          {
            tool_use_id: `moe_file_state:${runId}`,
            name: "moe_file_state",
            status: "completed",
            output: { documentId: docId },
          },
        ])}::jsonb, 2)`;
    await client`
      INSERT INTO moe_messages (run_id, role, segments, sequence_num, round_id)
      VALUES (${runId}, 'assistant', ${JSON.stringify(answer)}::jsonb, 3, ${roundId})`;
    // After the answer: the filing of "this" answer (it belongs to the turn), a job card shown twice (a duplicate
    // the card-count check must see), then the next question and its own filing (not this turn's).
    const filing = (filingId: string, what: string) => ({
      tool_use_id: filingId,
      name: "moe_file",
      status: "completed",
      input: {},
      output: {
        id: filingId,
        threadId: runId,
        documentId: docId,
        documentTitle: "Coffee report",
        createdReport: false,
        versionId: null,
        entries: [
          {
            changeId: "c1",
            where: "1 · Market",
            sid: null,
            kind: "added_to_part",
            what,
            holds: "a table and 2 paragraphs",
          },
        ],
        question: null,
        offPlan: null,
        next: [],
        notFiled: null,
        undone: false,
        costUsd: 0,
        createdAt: "2026-10-16T10:00:00.000Z",
      },
    });
    await client`
      INSERT INTO moe_messages (run_id, role, segments, tool_calls, sequence_num)
      VALUES (${runId}, 'assistant', '[]'::jsonb, ${JSON.stringify([filing("filing-this-turn", "market size")])}::jsonb, 4)`;
    for (const n of [5, 6])
      await client`
        INSERT INTO moe_messages (run_id, role, segments, sequence_num)
        VALUES (${runId}, 'assistant', ${JSON.stringify([{ type: "file_job", jobId: docxJobId }])}::jsonb, ${n})`;
    await client`
      INSERT INTO moe_messages (run_id, role, segments, sequence_num)
      VALUES (${runId}, 'user', ${JSON.stringify([{ type: "text", text: "and next?" }])}::jsonb, 7)`;
    await client`
      INSERT INTO moe_messages (run_id, role, segments, tool_calls, sequence_num)
      VALUES (${runId}, 'assistant', '[]'::jsonb, ${JSON.stringify([filing("filing-next-turn", "next turn")])}::jsonb, 8)`;
    await client`
      INSERT INTO moe_sources (workspace_id, session_id, source_id, url, title)
      VALUES (${wsId}, ${runId}, 's1', 'https://example.com/coffee', 'Coffee')`;
    const offerDetail = {
      documentTitle: "Coffee report",
      units: "about 8 slides",
      questions: [{ id: "slides", label: "How many slides", options: ["8", "40"], picked: "40" }],
      signOff: { capUsd: 6.5, estimateUsd: 4.1, slides: 40 },
    };
    await client`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, detail)
      VALUES (${offerId}, 'offer', ${wsId}, ${userId}, ${runId}, 'pptx', 'open', ${JSON.stringify(offerDetail)}::jsonb)`;
    // An offer shown on an earlier turn and a job started from it on this one (the runner's "startOffer: latest"):
    // in no message of this turn, found only by the job id the grade request names.
    await client`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, estimate_usd)
      VALUES (${lateOfferId}, 'offer', ${wsId}, ${userId}, ${runId}, 'pptx', 'started', 1)`;
    await client`
      INSERT INTO file_jobs (id, kind, offer_id, workspace_id, user_id, thread_id, format, status, estimate_usd, detail)
      VALUES (${lateJobId}, 'job', ${lateOfferId}, ${wsId}, ${userId}, ${runId}, 'pptx', 'done', 1,
        ${JSON.stringify({ signedCapUsd: 6.5, resultLine: "11 slides made of 12 asked." })}::jsonb)`;

    // A Word file made from the report: its offer, its done job, and the file in the store.
    const word = await writeDocx({
      title: "Coffee report",
      markdown: "# Coffee report\n\n## 1. Market\n\nMarket INR 5,000 crore.\n",
    });
    if (!word.ok) throw new Error(word.reason);
    await putFile("bench-db/coffee-report.docx", Buffer.from(word.bytes), word.mimeType);
    await client`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, storage_path)
      VALUES (${docxDocId}, ${wsId}, 'Coffee report.docx', 'docx', ${word.mimeType}, ${word.bytes.length}, 'bench-db/coffee-report.docx')
      ON CONFLICT (id) DO NOTHING`;
    await client`
      INSERT INTO file_jobs (id, kind, workspace_id, user_id, thread_id, format, status, document_id)
      VALUES (${docxOfferId}, 'offer', ${wsId}, ${userId}, ${runId}, 'docx', 'started', ${docId})`;
    await client`
      INSERT INTO file_jobs (id, kind, offer_id, workspace_id, user_id, thread_id, format, status, document_id,
        spent_usd, charged_usd, result_document_id, finished_at, detail)
      VALUES (${docxJobId}, 'job', ${docxOfferId}, ${wsId}, ${userId}, ${runId}, 'docx', 'done', ${docId},
        0.25, 0.30, ${docxDocId}, now(), ${JSON.stringify({
          flags: ["1 citation has no entry in Sources: [3]."],
          resultLine: "Made. Every figure links to its source.",
        })}::jsonb)`;

    // Usage: two rows of this turn (question seq 1), and a row of turn 10 that a loose prefix would catch.
    for (const [key, cost] of [
      [`${runId}:turn-1:1:llm.research`, "0.010000"],
      [`${runId}:turn-1:2:exa.search`, "0.007000"],
      [`${runId}:turn-10:1:llm.research`, "5.000000"],
    ] as const) {
      await client`
        INSERT INTO metered_usage_events
          (idempotency_key, provider, operation, provider_cost_usd, margin_pct, credit_value_usd, moe_run_id)
        VALUES (${key}, 'test', 'x', ${cost}, 0, 0, ${runId})`;
    }

    // The record of the turn, written the way the orchestrator writes it.
    const rec = startTurnRecord({
      runId,
      roundId,
      workspaceId: wsId,
      store: dbTraceStore(db),
      env: { MOE_TRACE: "1" },
    });
    rec.done("gate", "gate", { input: { ask: "How big?" } });
    rec.done("model", "research", { usd: 0.01, model: "m", host: "h", ms: 500 });
    rec.done("calc", "Calculated", { output: { expr: "1+1", result: "2" } });
    rec.done("report", "put_in_report", { output: { filed: 1 } });
    rec.done("check", "Checked 2 claims", { output: { count: 2 } });
    rec.done("write", "answer", {
      output: {
        text: "The coffee market is large [S1.2].",
        cited: [
          {
            claim: "The coffee market is large.",
            cites: [{ id: "F1.2", page: 124, text: "Page 124: Segment revenue 4,210 million" }],
          },
        ],
      },
    });
    await rec.finish({ ok: true, stopReason: "end_turn" });
    // Another turn of the same run must not leak in.
    const other = startTurnRecord({
      runId,
      roundId: otherRound,
      workspaceId: wsId,
      store: dbTraceStore(db),
      env: { MOE_TRACE: "1" },
    });
    other.done("note", "other turn");
    await other.finish();
  });

  afterAll(async () => {
    await client`DELETE FROM metered_usage_events WHERE moe_run_id = ${runId}`;
    await client`DELETE FROM file_jobs WHERE thread_id = ${runId}`;
    await client`DELETE FROM documents WHERE id = ${docxDocId}`;
    if (priorStore === undefined) delete process.env.LOCAL_FILE_STORE_DIR;
    else process.env.LOCAL_FILE_STORE_DIR = priorStore;
    rmSync(storeDir, { recursive: true, force: true });
    await client`DELETE FROM moe_sources WHERE session_id = ${runId}`;
    await client`DELETE FROM moe_runs WHERE id = ${runId}`;
    await client`DELETE FROM documents WHERE id = ${docId}`;
    await client`DELETE FROM workspaces WHERE id = ${wsId}`;
    await client`DELETE FROM users WHERE id = ${userId}`;
    await client`DELETE FROM orgs WHERE id = ${orgId}`;
    await client.end();
  });

  it("reads one turn: its steps, answer, cites, sources, files, metered cost and the report", async () => {
    const { input, workspaceId } = await loadGradeInput(db, { runId, roundId });
    expect(workspaceId).toBe(wsId);
    expect(input.steps.map((s) => s.kind)).toEqual([
      "gate",
      "model",
      "calc",
      "report",
      "check",
      "write",
      "done",
    ]);
    expect(input.steps[1]).toMatchObject({ usd: 0.01, model: "m" });
    expect(input.answer?.text).toBe("The coffee market is large [S1].");
    expect(input.citedSourceIds).toEqual(["s1"]);
    expect(input.sources).toEqual([
      { sourceId: "s1", url: "https://example.com/coffee", title: "Coffee" },
    ]);
    // The offers this turn showed, and the Word job started from one of them (its card is a message of its own).
    expect(input.files.map((f) => [f.kind, f.format, f.jobStatus])).toEqual([
      ["offer", "pptx", null],
      ["offer", "docx", null],
      ["job", "docx", "done"],
    ]);
    const job = input.files.find((f) => f.kind === "job")!;
    expect(job).toMatchObject({
      id: docxJobId,
      offerId: docxOfferId,
      spentUsd: 0.25,
      chargedUsd: 0.3,
      resultDocumentId: docxDocId,
      detail: { flags: ["1 citation has no entry in Sources: [3]."] },
      docxHeadings: ["1. Market"],
      slides: null,
      planVerdict: null,
      readNote: null,
    });
    expect(job.docxText).toContain("Market INR 5,000 crore.");
    expect(job.finishedAt).not.toBeNull();
    expect([...input.offersOnTurn].sort()).toEqual([docxOfferId, offerId].sort());
    expect(input.fileJobCardCounts).toEqual({ [docxJobId]: 2 });
    // The filing after the answer is this turn's; the one after the next question is not.
    expect(input.filings).toEqual([
      {
        entries: [
          {
            kind: "added_to_part",
            where: "1 · Market",
            what: "market size",
            holds: "a table and 2 paragraphs",
          },
        ],
        notFiled: null,
      },
    ]);
    expect(input.report?.parts.map((p) => p.title)).toEqual(["1. Market"]);
    // The report's tables by id, each data row's text (the header row left out).
    expect(input.report?.tables).toEqual([{ tid: "t1", rows: ["Instant [1] | 40%"] }]);
    // The batch of 19 Oct: jobs on the whole thread, the thread's answers, the cited passages with their pages, and
    // the offer's questions and sign-off cap, the job's card line.
    expect(input.threadJobs).toBe(2);
    expect(input.threadText).toContain("The coffee market is large [S1].");
    expect(input.citations).toEqual([
      {
        claim: "The coffee market is large.",
        cites: [{ id: "F1.2", page: 124, text: "Page 124: Segment revenue 4,210 million" }],
      },
    ]);
    const pptxOffer = input.files.find((f) => f.kind === "offer" && f.format === "pptx")!;
    expect(pptxOffer.questions).toEqual([{ id: "slides", label: "How many slides", picked: "40" }]);
    expect(pptxOffer.signOffCapUsd).toBe(6.5);
    expect(pptxOffer.offerText).toContain("about 8 slides");
    expect(job.cardLine).toBe("Made. Every figure links to its source.");
    // C0 (decks): the thread's offers and finished deck jobs, as the rows store them. The turn's answer (seq 3) shows
    // the pptx and Word offers, with no answer written before it; the earlier-turn offer is shown by no message.
    const cards = new Map(input.thread!.cards.map((c) => [c.id, c]));
    expect([...cards.keys()].sort()).toEqual([docxOfferId, lateOfferId, offerId].sort());
    expect(cards.get(offerId)).toMatchObject({
      status: "open",
      outline: null,
      edit: null,
      signOffCapUsd: 6.5,
      answersBefore: 0,
    });
    expect(cards.get(docxOfferId)).toMatchObject({ status: "started", answersBefore: 0 });
    expect(cards.get(lateOfferId)).toMatchObject({ status: "started", answersBefore: null });
    // Only the pptx job done on the thread; the Word job is not a deck. Its answer (seq 3) is the chat's one answer.
    expect(input.thread!.decks.map((d) => [d.id, d.made])).toEqual([[lateJobId, null]]);
    expect(input.thread!.workspaceDecks).toEqual([]);
    expect(input.thread!.answers).toBe(1);
    expect(input.report?.map.sections.map((s) => s.title)).toEqual(["Coffee report", "1. Market"]);
    // Turn 1's rows only: turn-10's row is another turn, not a prefix match.
    expect(input.usd).toBeCloseTo(0.017, 6);
    expect(input.report?.markdown).toContain("(to check: source says 4,000)");
    expect(input.done).toEqual({ ok: true });
    expect(input.ms).toBeGreaterThanOrEqual(0);
  });

  it("adds the job the request names, and its offer, from an earlier turn of the thread", async () => {
    const without = await loadGradeInput(db, { runId, roundId });
    expect(without.input.files.some((f) => f.id === lateJobId)).toBe(false);
    const { input } = await loadGradeInput(db, {
      runId,
      roundId,
      jobId: lateJobId,
      signOff: { capUsd: 6.5 },
    });
    const late = input.files.find((f) => f.id === lateJobId)!;
    expect(late).toMatchObject({ kind: "job", format: "pptx", signedCapUsd: 6.5 });
    expect(late.cardLine).toBe("11 slides made of 12 asked.");
    expect(input.files.some((f) => f.id === lateOfferId && f.kind === "offer")).toBe(true);
    expect(input.signOff).toEqual({ capUsd: 6.5 });
    // A job id of another thread is ignored, not read.
    const stray = await loadGradeInput(db, { runId, roundId, jobId: id(98) });
    expect(stray.input.files.some((f) => f.id === id(98))).toBe(false);
  });

  it("grades the loaded turn", async () => {
    const { input } = await loadGradeInput(db, { runId, roundId });
    const result = grade(input, [
      { type: "answered" },
      { type: "citations_min", n: 1 },
      { type: "filed" },
      { type: "file_made", format: "pptx" },
      { type: "checked_claims" },
      { type: "steps_include", kind: "calc" },
      { type: "usd_max", usd: 0.02 },
      { type: "figures_clean" },
      { type: "file_done", format: "docx" },
      { type: "file_usd_max", usd: 0.6 },
      { type: "docx_no_placeholders" },
      { type: "docx_parts_in_order" },
      { type: "parts_count", n: 1 },
      { type: "parts_order" },
      { type: "parts_filled" },
      { type: "no_duplicate_text" },
      { type: "one_card_per_job" },
      { type: "no_offer" },
    ]);
    // The Word job's card was shown twice and the turn offered files: those two fail, and the figure marked to check.
    expect(result.checks.filter((c) => !c.pass).map((c) => c.type)).toEqual([
      "figures_clean",
      "one_card_per_job",
      "no_offer",
    ]);
    expect(result.usd).toBeCloseTo(0.017, 6);
  });

  it("leaves a rolled-back message out of what the chat shows, and keeps the turn's filings (stage-2 minor 8)", async () => {
    const cards = await client<{ id: string }[]>`
      SELECT id FROM moe_messages
      WHERE run_id = ${runId} AND segments::text LIKE ${`%${docxJobId}%`}
      ORDER BY sequence_num DESC`;
    expect(cards.length).toBe(2);
    const hiddenId = cards[0]!.id;
    await client`UPDATE moe_messages SET hidden_at = now() WHERE id = ${hiddenId}`;
    try {
      const { input } = await loadGradeInput(db, { runId, roundId });
      expect(input.fileJobCardCounts).toEqual({ [docxJobId]: 1 });
      expect(input.filings).toHaveLength(1);
    } finally {
      await client`UPDATE moe_messages SET hidden_at = NULL WHERE id = ${hiddenId}`;
    }
  });

  it("a turn with no record loads empty, with no done row", async () => {
    const { input, workspaceId } = await loadGradeInput(db, { runId, roundId: id(99) });
    expect(workspaceId).toBeNull();
    expect(input.steps).toEqual([]);
    expect(input.done).toBeNull();
    expect(input.answer).toBeNull();
    expect(input.usd).toBeNull();
  });

  it("the reaper deletes only rows older than 90 days, every time it is called", async () => {
    const oldRound = id(50);
    await client`
      INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at, created_at)
      VALUES
        (${runId}, ${oldRound}, ${wsId}, 1, 'note', 'old', now(), now() - interval '91 days'),
        (${runId}, ${oldRound}, ${wsId}, 2, 'note', 'edge', now(), now() - interval '89 days'),
        (${runId}, ${oldRound}, ${wsId}, 3, 'note', 'new', now(), now())`;
    const now = Date.now();
    const removed = await reapOldSteps(db, now);
    expect(removed).toBeGreaterThanOrEqual(1);
    const left = await client`
      SELECT label FROM moe_run_steps WHERE round_id = ${oldRound} ORDER BY seq`;
    expect(left.map((r) => r.label)).toEqual(["edge", "new"]);
    // No hourly guard: the daily schedule decides, so a second call a minute later still reaps.
    await client`
      INSERT INTO moe_run_steps (run_id, round_id, workspace_id, seq, kind, label, started_at, created_at)
      VALUES (${runId}, ${oldRound}, ${wsId}, 4, 'note', 'old2', now(), now() - interval '100 days')`;
    expect(await reapOldSteps(db, now + 60_000)).toBeGreaterThanOrEqual(1);
    expect(
      (await client`SELECT count(*)::int AS n FROM moe_run_steps WHERE label = 'old2'`)[0]!.n
    ).toBe(0);
  });
});
