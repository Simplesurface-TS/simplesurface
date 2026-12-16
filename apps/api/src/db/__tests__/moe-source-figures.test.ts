// moe_source_figures (migration 0120) and the sources upsert: a round trip under RLS, a fuller read replacing a
// shorter one and never the other way, and a ledger from an older extractor left for the body to rebuild.
// DB-backed: skipped without DATABASE_URL (the runtime role); the migrator URL seeds the fixtures.
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
  EXTRACTOR_VERSION,
  sourceFiguresOf,
  type SourceFigures,
} from "@simplesurface/shared/figures";
import type { Database } from "../index.js";
import * as schema from "../schema.js";
import {
  hasCurrentFigures,
  ledgerFromBody,
  loadFigures,
  saveFigures,
} from "../moe-source-figures.js";
import { upsertMoeSources } from "../moe-sources.js";
import { PartialSaveError } from "../partial-save.js";
import { pgErrorCode } from "../pg-error.js";
import { loadSessionSources } from "../../routes/moe/update-store.js";
import { cloneWorkspaceFromSource } from "../../lib/workspace-template-clone.js";
import { deckSourcesOn } from "../../routes/moe/files.js";
import { readPdf } from "../../moe-next/readers/pdf.js";
import { LONG_REPORT_FILE, makeLongReport } from "../../evals/bench/fixtures/make-long-report.js";

const RUNTIME_URL = process.env.DATABASE_URL;
const MIGRATOR_URL = process.env.MIGRATIONS_DATABASE_URL || RUNTIME_URL;
const RUN =
  typeof RUNTIME_URL === "string" && RUNTIME_URL.length > 0 && process.env.SKIP_DB_TESTS !== "1";

describe.runIf(RUN)("moe_source_figures + the sources upsert", () => {
  const orgA = "00000000-0000-0000-cccc-0000000000a1";
  const orgB = "00000000-0000-0000-cccc-0000000000a2";
  const userA = "00000000-0000-0000-cccc-0000000000a3";
  const userB = "00000000-0000-0000-cccc-0000000000a4";
  const wsA = "00000000-0000-0000-cccc-0000000000a5";
  const wsB = "00000000-0000-0000-cccc-0000000000a6";
  const runA = "00000000-0000-0000-cccc-0000000000a7";
  const runB = "00000000-0000-0000-cccc-0000000000a8";
  const ctxA = { userId: userA, orgId: orgA };
  const ctxB = { userId: userB, orgId: orgB };

  let migrator: ReturnType<typeof postgres>;
  let runtime: ReturnType<typeof postgres>;
  let db: Database;

  const page =
    "Page 1: Net sales were $193.7 billion in fiscal 2026.\n\nPage 2: Profit was $41.25 billion.";
  const ledger = (over: Partial<SourceFigures> = {}, text = page): SourceFigures => ({
    ...sourceFiguresOf(text, { sourceId: "s1", how: "read", state: "full" }),
    ...over,
  });

  beforeAll(async () => {
    migrator = postgres(MIGRATOR_URL!, { max: 1, idle_timeout: 5 });
    runtime = postgres(RUNTIME_URL!, { max: 2, idle_timeout: 5 });
    db = drizzle(runtime, { schema }) as unknown as Database;
    await migrator`
      INSERT INTO orgs (id, clerk_org_id, name, is_personal) VALUES
        (${orgA}, 'clerk_cccc_a1', 'Org figures A', true), (${orgB}, 'clerk_cccc_a2', 'Org figures B', true)
      ON CONFLICT (clerk_org_id) DO NOTHING`;
    await migrator`
      INSERT INTO users (id, email, name, clerk_user_id) VALUES
        (${userA}, 'figs-a@rls.test', 'Figs A', 'clerk_u_cccc_a3'),
        (${userB}, 'figs-b@rls.test', 'Figs B', 'clerk_u_cccc_a4')
      ON CONFLICT (clerk_user_id) DO NOTHING`;
    await migrator`
      INSERT INTO workspaces (id, name, owner_id, org_id) VALUES
        (${wsA}, 'figures A', ${userA}, ${orgA}), (${wsB}, 'figures B', ${userB}, ${orgB})
      ON CONFLICT (id) DO NOTHING`;
    await migrator`
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES
        (${wsA}, ${userA}, 'owner'), (${wsB}, ${userB}, 'owner')
      ON CONFLICT DO NOTHING`;
    await migrator`
      INSERT INTO moe_runs (id, workspace_id, user_id, title) VALUES
        (${runA}, ${wsA}, ${userA}, 'figures A'), (${runB}, ${wsB}, ${userB}, 'figures B')
      ON CONFLICT (id) DO NOTHING`;
  });

  afterAll(async () => {
    await migrator`DELETE FROM moe_source_figures WHERE session_id IN (${runA}, ${runB})`;
    await migrator`DELETE FROM moe_sources WHERE session_id IN (${runA}, ${runB})`;
    await migrator`DELETE FROM moe_runs WHERE id IN (${runA}, ${runB})`;
    await migrator`DELETE FROM documents WHERE workspace_id IN (${wsA}, ${wsB})`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id IN (${wsA}, ${wsB})`;
    await migrator`DELETE FROM workspaces WHERE id IN (${wsA}, ${wsB})`;
    await migrator`DELETE FROM users WHERE id IN (${userA}, ${userB})`;
    await migrator`DELETE FROM orgs WHERE id IN (${orgA}, ${orgB})`;
    await migrator.end();
    await runtime.end();
  });

  it("round-trips a ledger, without the passage a figure was shown in", async () => {
    const l = ledger();
    l.figures[0] = { ...l.figures[0]!, passage: "S1.1" };
    await saveFigures(db, ctxA, wsA, runA, [l]);
    const got = (await loadFigures(db, ctxA, wsA, runA)).get("s1")!;
    expect(got).toMatchObject({
      sourceId: "s1",
      state: "full",
      chars: page.length,
      extractor: EXTRACTOR_VERSION,
    });
    expect(got.figures.map((f) => f.value)).toEqual([193.7e9, 41.25e9]);
    expect(got.figures[0]).toMatchObject({ page: 1, unit: "$" });
    expect(got.figures[0]!.passage).toBeUndefined();
    expect((await loadFigures(db, ctxA, wsA, runA, ["s9"])).size).toBe(0);
    expect((await loadFigures(db, ctxA, wsA, runA, [])).size).toBe(0);
  });

  it("RLS: another workspace's member reads nothing and writes nothing", async () => {
    expect((await loadFigures(db, ctxB, wsA, runA)).size).toBe(0);
    let code: string | undefined;
    try {
      await saveFigures(db, ctxB, wsA, runA, [ledger({ sourceId: "s2" })]);
    } catch (err) {
      code = pgErrorCode(err);
    }
    expect(code).toBe("42501");
    // B's own workspace works, and A cannot see it.
    await saveFigures(db, ctxB, wsB, runB, [ledger()]);
    expect((await loadFigures(db, ctxB, wsB, runB)).size).toBe(1);
    expect((await loadFigures(db, ctxA, wsB, runB)).size).toBe(0);
  });

  it("a fuller read replaces a shorter one, and a shorter one never replaces a fuller", async () => {
    const longer = `${page}\n\nPage 3: Costs were $0.4 billion.`;
    await saveFigures(db, ctxA, wsA, runA, [ledger({}, longer)]);
    const fuller = (await loadFigures(db, ctxA, wsA, runA)).get("s1")!;
    expect(fuller.figures).toHaveLength(3);
    expect(fuller.chars).toBe(longer.length);
    await saveFigures(db, ctxA, wsA, runA, [ledger({}, "Page 1: Net sales were $193.7 billion.")]);
    expect((await loadFigures(db, ctxA, wsA, runA)).get("s1")!.figures).toHaveLength(3);
    // The same length from a newer extractor replaces: the ledger is rebuilt.
    await saveFigures(db, ctxA, wsA, runA, [
      { ...ledger({}, longer), extractor: EXTRACTOR_VERSION + 1 },
    ]);
    expect((await loadFigures(db, ctxA, wsA, runA)).get("s1")!.extractor).toBe(
      EXTRACTOR_VERSION + 1
    );
  });

  it("leaves out a ledger from an older extractor, so the body rebuilds it", async () => {
    await migrator`
      INSERT INTO moe_source_figures (workspace_id, session_id, source_id, extractor, state, chars, head, figures)
      VALUES (${wsA}, ${runA}, 's5', 0, 'full', 10, '{}'::jsonb, '[]'::jsonb)`;
    const loaded = await loadFigures(db, ctxA, wsA, runA);
    expect(loaded.has("s5")).toBe(false);
    const rebuilt = ledgerFromBody({ sourceId: "s5", bodyText: page, state: "cut" })!;
    expect(rebuilt).toMatchObject({ sourceId: "s5", state: "cut", extractor: EXTRACTOR_VERSION });
    expect(rebuilt.figures).toHaveLength(2);
    expect(ledgerFromBody({ sourceId: "s5", bodyText: "  ", state: "cut" })).toBeNull();
  });

  it("goes with its workspace", async () => {
    await migrator`DELETE FROM moe_runs WHERE id = ${runB}`;
    await migrator`DELETE FROM workspace_members WHERE workspace_id = ${wsB}`;
    await migrator`DELETE FROM workspaces WHERE id = ${wsB}`;
    const rows = await migrator`SELECT 1 FROM moe_source_figures WHERE workspace_id = ${wsB}`;
    expect(rows).toHaveLength(0);
  });

  it("the sources upsert replaces a body only when the new one is fuller", async () => {
    const row = (sourceId: string, bodyText: string | null, readStatus: string | null) => ({
      workspaceId: wsA,
      sessionId: runA,
      sourceId,
      url: `https://a.example/${sourceId}`,
      title: "T",
      excerpt: "first excerpt",
      bodyText,
      readStatus,
    });
    const body = async (sourceId: string) =>
      (
        await migrator`SELECT body_text, read_status, excerpt FROM moe_sources WHERE session_id = ${runA} AND source_id = ${sourceId}`
      )[0]!;
    await upsertMoeSources(db, ctxA, [
      row("u1", "Search result text.", "snippet"),
      row("u2", null, null),
    ]);
    // The page read whole: fuller, so it replaces the snippet and its status; the excerpt stays as first written.
    await upsertMoeSources(db, ctxA, [
      { ...row("u1", `${"A long page. ".repeat(100)}`, "full"), excerpt: "new excerpt" },
      row("u2", "Now there is a body.", "full"),
    ]);
    expect(await body("u1")).toMatchObject({ read_status: "full", excerpt: "first excerpt" });
    expect((await body("u1")).body_text).toHaveLength(1300);
    expect(await body("u2")).toMatchObject({
      body_text: "Now there is a body.",
      read_status: "full",
    });
    // A shorter body, an equal one, or none changes nothing.
    await upsertMoeSources(db, ctxA, [row("u1", "Short.", "snippet"), row("u2", null, null)]);
    await upsertMoeSources(db, ctxA, [row("u2", "Now there is a body.", "cut")]);
    expect(await body("u1")).toMatchObject({ read_status: "full" });
    expect(await body("u2")).toMatchObject({
      body_text: "Now there is a body.",
      read_status: "full",
    });
  });
  const srcRow = (
    sourceId: string,
    bodyText: string | null,
    readStatus: string | null = "full"
  ) => ({
    workspaceId: wsA,
    sessionId: runA,
    sourceId,
    url: `https://a.example/${sourceId}`,
    title: "T",
    excerpt: "",
    bodyText,
    readStatus,
  });

  it("cleans a null byte and a lone surrogate from the page and the ledger, so neither fails the save", async () => {
    // Before: one NUL in one page failed the whole multi-row insert (and jsonb refuses a lone surrogate's escape).
    const bad = "Net sales were $5 billion\u0000 in 2026. \ud835 Costs were $2 billion.";
    await upsertMoeSources(db, ctxA, [srcRow("n1", "Clean page."), srcRow("n2", bad)]);
    const stored =
      await migrator`SELECT source_id, body_text FROM moe_sources WHERE session_id = ${runA} AND source_id IN ('n1','n2') ORDER BY source_id`;
    expect(stored.map((r) => r.body_text)).toEqual([
      "Clean page.",
      "Net sales were $5 billion in 2026.  Costs were $2 billion.",
    ]);
    const l = ledger(
      { sourceId: "n2" },
      "Net sales were $5 billion in 2026. Costs were $2 billion."
    );
    l.head = { ...l.head, title: "Re\u0000port \ud835", shown: ["A shown \u0000 passage \udc00."] };
    l.figures[0] = { ...l.figures[0]!, sentence: "Net sales\u0000 were $5 billion \ud835." };
    await saveFigures(db, ctxA, wsA, runA, [
      ledger({ sourceId: "n1" }, "Sales were $1 billion."),
      l,
    ]);
    const got = (await loadFigures(db, ctxA, wsA, runA, ["n1", "n2"])).get("n2")!;
    expect(got.head.title).toBe("Report ");
    expect(got.head.shown).toEqual(["A shown  passage ."]);
    expect(got.figures[0]!.sentence).toBe("Net sales were $5 billion .");
  });

  it("a row Postgres refuses loses only itself, in the sources and in the ledgers", async () => {
    const ghost = "00000000-0000-0000-cccc-0000000000ff";
    let err: unknown;
    try {
      await upsertMoeSources(db, ctxA, [
        srcRow("p1", "First page."),
        { ...srcRow("p2", "Second page."), workspaceId: ghost },
        srcRow("p3", "Third page."),
      ]);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(PartialSaveError);
    expect((err as PartialSaveError).failed).toEqual(["p2"]);
    expect(pgErrorCode(err)).toBeDefined();
    const kept =
      await migrator`SELECT source_id FROM moe_sources WHERE session_id = ${runA} AND source_id IN ('p1','p2','p3') ORDER BY source_id`;
    expect(kept.map((r) => r.source_id)).toEqual(["p1", "p3"]);

    // A ledger the table refuses (a state outside its check) is the one lost.
    let err2: unknown;
    try {
      await saveFigures(db, ctxA, wsA, runA, [
        ledger({ sourceId: "p1" }, "Sales were $1 billion."),
        { ...ledger({ sourceId: "p2" }), state: "bogus" as never },
        ledger({ sourceId: "p3" }, "Sales were $3 billion."),
      ]);
    } catch (e) {
      err2 = e;
    }
    expect((err2 as PartialSaveError).failed).toEqual(["p2"]);
    expect([...(await loadFigures(db, ctxA, wsA, runA, ["p1", "p2", "p3"])).keys()].sort()).toEqual(
      ["p1", "p3"]
    );
  });

  it("loads the ledgers of the sources named, in their order, the head whatever the extractor, the figures within a budget", async () => {
    await saveFigures(db, ctxA, wsA, runA, [
      { ...ledger({ sourceId: "l1" }), head: { shown: ["First shown."] } },
      { ...ledger({ sourceId: "l2" }), head: { shown: ["Second shown."] } },
      { ...ledger({ sourceId: "l3" }), head: { shown: ["Third shown."] } },
    ]);
    // l2 was made by an older extractor; its head is still good.
    await migrator`UPDATE moe_source_figures SET extractor = 0, figures = '[]'::jsonb WHERE session_id = ${runA} AND source_id = 'l2'`;
    const ids = ["l3", "l2", "l1", "ghost"];
    // Default: only current ledgers, as before; and only the sources asked for.
    const plain = await loadFigures(db, ctxA, wsA, runA, ids);
    expect([...plain.keys()]).toEqual(["l3", "l1"]);
    expect(plain.get("l3")!.figures).toHaveLength(2);
    // With heads: the older one comes too, head only, with its stored extractor.
    const heads = await loadFigures(db, ctxA, wsA, runA, ids, { heads: true });
    expect([...heads.keys()]).toEqual(["l3", "l2", "l1"]);
    expect(heads.get("l2")).toMatchObject({
      extractor: 0,
      figures: [],
      head: { shown: ["Second shown."] },
    });
    expect(hasCurrentFigures(heads.get("l2"))).toBe(false);
    expect(hasCurrentFigures(heads.get("l3"))).toBe(true);
    // A budget of one ledger's figures: the first in order has them, the next is a head marked truncated.
    const [{ bytes }] =
      await migrator`SELECT pg_column_size(figures) AS bytes FROM moe_source_figures WHERE session_id = ${runA} AND source_id = 'l3'`;
    const budget = Number(bytes) + 1;
    const capped = await loadFigures(db, ctxA, wsA, runA, ids, {
      heads: true,
      maxFigureBytes: budget,
    });
    expect(capped.get("l3")!.figures).toHaveLength(2);
    expect(capped.get("l1")).toMatchObject({
      figures: [],
      truncated: true,
      head: { shown: ["First shown."] },
    });
    expect(hasCurrentFigures(capped.get("l1"))).toBe(false);
    expect([
      ...(await loadFigures(db, ctxA, wsA, runA, ids, { maxFigureBytes: budget })).keys(),
    ]).toEqual(["l3"]);
  });

  it("the thread's sources: the pages and ledgers of the sources asked for, only the start of the rest", async () => {
    const bigPage = `Net sales were $5 billion in 2026. ${"Filler about the year. ".repeat(400)}`;
    await upsertMoeSources(db, ctxA, [
      srcRow("t1", bigPage),
      srcRow("t2", bigPage),
      srcRow("t3", "Short page."),
    ]);
    await saveFigures(db, ctxA, wsA, runA, [
      ledger({ sourceId: "t1" }, bigPage),
      ledger({ sourceId: "t2" }, bigPage),
    ]);
    const thread = { id: runA, workspaceId: wsA };
    const some = await loadSessionSources(db, ctxA, thread, { sourceIds: new Set(["t1", "t3"]) });
    const row = (id: string) => some.find((r) => r.sourceId === id)!;
    expect(row("t1").bodyText).toBe(bigPage);
    expect(row("t1").figures!.figures.length).toBeGreaterThan(0);
    expect(row("t3").bodyText).toBe("Short page.");
    // Not asked for: the start of the page, said to be a cut, and no ledger.
    expect(row("t2").bodyText!.length).toBeLessThan(bigPage.length);
    expect(row("t2").readStatus).toBe("cut");
    expect(row("t2").figures).toBeUndefined();
    // Asked for by its page, as a simpledoc's Sources write it (deckSourcesOn): read whole, with its ledger.
    const byPage = await loadSessionSources(db, ctxA, thread, {
      sourceIds: new Set(["t1"]),
      urls: ["https://www.a.example/t2/"],
    });
    const t2 = byPage.find((r) => r.sourceId === "t2")!;
    expect(t2.bodyText).toBe(bigPage);
    expect(t2.figures).toBeDefined();
    expect(byPage.find((r) => r.sourceId === "t3")!.figures).toBeUndefined();
    // Asked for none: no page is read whole and no ledger loaded.
    const none = await loadSessionSources(db, ctxA, thread, { sourceIds: new Set() });
    expect(none.every((r) => r.figures === undefined)).toBe(true);
    // No opts: every source whole, as before.
    const all = await loadSessionSources(db, ctxA, thread);
    expect(all.find((r) => r.sourceId === "t2")!.bodyText).toBe(bigPage);
    expect(all.find((r) => r.sourceId === "t2")!.figures).toBeDefined();
  });

  it("a deck's rows naming a file: the stored text of the file Moe read comes whole, on the offer's read (S3)", async () => {
    // The 169-page fixture, stored as a turn stores a file it read in full (harness-turn.ts: every page).
    const reading = await readPdf({
      name: LONG_REPORT_FILE,
      mimeType: "application/pdf",
      bytes: await makeLongReport(),
    });
    if (!reading.ok) throw new Error(reading.reason);
    const body = reading.passages.join("\n\n");
    const docId = "00000000-0000-0000-cccc-0000000001a9";
    await migrator`
      INSERT INTO documents (id, workspace_id, title, format, mime_type, size_bytes, position, uploaded_by, storage_path)
      VALUES (${docId}, ${wsA}, ${LONG_REPORT_FILE}, 'pdf', 'application/pdf', 1000, 0, ${userA},
              ${`workspaces/${wsA}/${LONG_REPORT_FILE}`})
      ON CONFLICT (id) DO NOTHING`;
    await upsertMoeSources(db, ctxA, [
      { ...srcRow("f1", body), url: `document://${docId}`, title: LONG_REPORT_FILE },
    ]);
    await saveFigures(db, ctxA, wsA, runA, [ledger({ sourceId: "f1" }, body)]);
    const q = { threadId: runA, documentId: null, offeredAt: null };
    await deckSourcesOn(db, ctxA, q);
    const time = async (files?: string[]) => {
      const t0 = performance.now();
      const read = await deckSourcesOn(db, ctxA, files ? { ...q, files } : q);
      return { read, ms: performance.now() - t0 };
    };
    const without = await time();
    const named = await time(["long-report-169"]);
    // Rows that name no file read as before: no file list, the file's source light.
    expect(without.read.files).toBeUndefined();
    expect(
      without.read.sessionSources.find((r) => r.sourceId === "f1")!.bodyText!.length
    ).toBeLessThan(body.length);
    // Rows that name it: the workspace's files listed, and its stored text whole with its ledger.
    expect(named.read.files).toContainEqual({ documentId: docId, name: LONG_REPORT_FILE });
    const f1 = named.read.sessionSources.find((r) => r.sourceId === "f1")!;
    expect(f1.bodyText).toBe(body);
    expect(f1.figures).toBeDefined();
    console.log(
      `offer read: ${without.ms.toFixed(1)} ms with no file named, ${named.ms.toFixed(1)} ms naming the 169-page file (${body.length} chars)`
    );
  });

  it("a template or duplicate clone carries the ledgers with the source bodies", async () => {
    await upsertMoeSources(db, ctxA, [srcRow("c1", "Net sales were $5 billion.")]);
    await saveFigures(db, ctxA, wsA, runA, [
      { ...ledger({ sourceId: "c1" }, "Net sales were $5 billion."), head: { shown: ["Shown."] } },
    ]);
    // The clone runs on the migrator's connection, as the admin and template paths do.
    const cloned = await cloneWorkspaceFromSource(
      drizzle(migrator, { schema }) as unknown as Database,
      { sourceWorkspaceId: wsA, userId: userA, orgId: orgA, name: "figures A copy" }
    );
    expect(cloned).not.toBeNull();
    const copyId = cloned!.workspace.id;
    try {
      const rows = await migrator`
        SELECT f.source_id, f.head, f.extractor, s.body_text
        FROM moe_source_figures f
        JOIN moe_sources s ON s.session_id = f.session_id AND s.source_id = f.source_id
        WHERE f.workspace_id = ${copyId} AND f.source_id = 'c1'`;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        extractor: EXTRACTOR_VERSION,
        body_text: "Net sales were $5 billion.",
      });
      expect((rows[0]!.head as { shown: string[] }).shown).toEqual(["Shown."]);
    } finally {
      await migrator`DELETE FROM moe_runs WHERE workspace_id = ${copyId}`;
      await migrator`DELETE FROM workspace_members WHERE workspace_id = ${copyId}`;
      await migrator`DELETE FROM workspaces WHERE id = ${copyId}`;
    }
  });
});
