/**
 * Wave 1: every slide carries one of the 12 slide types, through the job runner, with a fake planner and writer: no
 * database, no paid call. A plan naming every type the planner may name is made into a deck, stored, read back and
 * changed by asking (a slide rewritten, a slide added), and every type is kept; the cover and the Sources pages are
 * code's, a slide added or copied by hand too. A chart kind the plan names reaches the writer, and a page that draws
 * another kind is logged, never changed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SLIDE_TYPES,
  fileJobSchema,
  fileOfferSchema,
  readSimpleDeck,
  slideTypeOf,
  type FileJob,
  type SimpleDeck,
  type SimpleDeckPlan,
  type SlideType,
} from "@simplesurface/shared";
import { createOffer, readJob, startJob, type FileServices } from "../../lib/file-jobs.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { PLANNED_TYPES, planSystem } from "../../simpleslides/plan.js";
import { applySlideOp, readKit } from "../../simpleslides/deck.js";
import type { CallResult } from "../../moe-next/llm.js";
import type { AgentResult } from "../types.js";
import { fakeServices, outlineOfRows, THREAD, USER, WS } from "./helpers.js";

const DECK = "00000000-0000-4000-8000-0000000000e1";

const switchOn = () => {
  const on: [string, unknown][] = [
    ["setting:slides.simpleslides", 1],
    ["setting:slides.edit.casual", 0],
    ["setting:slides.edit.serious", 0],
  ];
  const snap: Snapshot = {
    version: 99,
    values: new Map<string, unknown>(on),
    hashes: new Map(on.map(([k, v]) => [k, String(v)])),
  };
  setSnapshot(snap);
};

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

type Msg = { role: string; content: unknown };
type Opts = { model: string; messages: Msg[] };

function callOf(data: unknown): CallResult {
  return {
    message: { role: "assistant", content: JSON.stringify(data) },
    finish: "stop",
    host: "openai",
    model: "gpt-6.1-sol",
    ms: 1,
    inTok: 1000,
    cachedTok: 0,
    outTok: 500,
    thinkTok: 0,
    usd: 0.01,
  } as CallResult;
}

const isPlan = (o: Opts) => o.messages[0]?.content === planSystem();

/** Each planned row's example, by its type (an example that shows it; any would pass). */
const EXAMPLE_OF: Record<SlideType, string> = {
  cover: "example-cover-split",
  section: "example-section-divider",
  summary: "example-bluf",
  statement: "example-statement",
  hero: "example-hero-number",
  key_figures: "example-kpi-band",
  chart: "example-chart-reading-note",
  comparison_table: "example-scorecard-chips",
  two_column: "example-two-column",
  process: "example-process-rail",
  pillars: "example-cards-accent",
  sources: "example-sources-method",
};

/**
 * The planner names every type it may, in order, one a row (a plan of one row, for a slide added by asking, names
 * "hero"); the chart row names a column chart. The writer places the first figure its facts show, and draws no chart.
 */
function models() {
  const calls: Opts[] = [];
  const chatJSON = async (opts: Opts) => {
    calls.push(opts);
    if (isPlan(opts)) {
      const user = String(opts.messages[1]?.content ?? "");
      const n = Number(/THE OUTLINE \((\d+) rows/.exec(user)?.[1] ?? 0);
      const plan = {
        cover: "",
        rows: Array.from({ length: n }, (_, i) => {
          const type: SlideType = n === 1 ? "hero" : PLANNED_TYPES[i % PLANNED_TYPES.length]!;
          return {
            row: i + 1,
            job: `Job ${i + 1}`,
            claim: `Claim ${i + 1}`,
            refs: [],
            example: EXAMPLE_OF[type],
            exhibit: "The point",
            type,
            chart: type === "chart" ? "column" : "none",
          };
        }),
      };
      return { data: plan, calls: [callOf(plan)] };
    }
    const user = String(opts.messages.find((m) => m.role === "user")?.content ?? "");
    const ref = /\[([A-Za-z]\d+:n\d+)\]/.exec(user)?.[1];
    const data = {
      label: "Market",
      title: "The market is growing",
      html: `${ref ? `<p>Private label grew {${ref}}.</p>` : "<p>Private label leads the growth.</p>"}<div style="height:340px"></div>`,
      charts: [],
      facts: [],
    };
    return { data, calls: [callOf(data)] };
  };
  return { model: { chatJSON: chatJSON as never }, calls };
}

async function settled(svc: FileServices, jobId: string): Promise<FileJob> {
  await vi.waitFor(
    async () => expect((await svc.store.getJob(jobId))!.status).not.toBe("running"),
    { timeout: 30_000, interval: 10 }
  );
  return fileJobSchema.parse(await readJob(svc, jobId));
}

const deckOfBytes = (b: Buffer): SimpleDeck => readSimpleDeck(JSON.parse(b.toString("utf8")))!;
const typesOf = (deck: SimpleDeck) => deck.slides.map((s) => slideTypeOf(deck, s));

describe("Wave 1: slide types through make, store, read and change", () => {
  it("a plan naming every type round-trips with every type kept; the cover and Sources are code's", async () => {
    switchOn();
    const m = models();
    const warned: { fields: Record<string, unknown>; msg: string }[] = [];
    const log = {
      info: () => {},
      error: () => {},
      warn: (fields: unknown, msg?: string) => {
        if (typeof fields === "object" && fields && msg)
          warned.push({ fields: fields as never, msg });
      },
    };
    const made: AgentResult[] = [];
    const { svc } = fakeServices({
      model: m.model,
      log: log as never,
      addDocument: async (_job, r) => {
        made.push(r);
        return DECK;
      },
    });
    const outline = outlineOfRows(PLANNED_TYPES.length);
    const offer = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides of the market answers" },
      hints: { outline },
    });
    const job = await startJob(svc, (offer as { offerId: string }).offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect((await settled(svc, (job as FileJob).id)).status).toBe("done");

    // Stored and read back: the cover, a page of each planned type in order, then the Sources page(s).
    const deck = deckOfBytes(made[0]!.bytes);
    const types = typesOf(deck);
    expect(types[0]).toBe("cover");
    expect(types.slice(1, 1 + PLANNED_TYPES.length)).toEqual([...PLANNED_TYPES]);
    expect(types.slice(1 + PLANNED_TYPES.length).every((t) => t === "sources")).toBe(true);
    expect(new Set(types)).toEqual(new Set(SLIDE_TYPES));
    // The chart row keeps its kind; the writer was told it, and drew none: the page went to its one fix round with the
    // miss as a finding (fix-charter-charts A), drew none again, so code logged the miss and the outcome records it.
    const rows = (deck.plan as SimpleDeckPlan).rows;
    const chartPage = deck.slides[1 + PLANNED_TYPES.indexOf("chart")]!;
    expect(rows[chartPage.id]).toMatchObject({ type: "chart", chart: "column" });
    expect(Object.values(rows).filter((r) => r.chart)).toHaveLength(1);
    const pageCalls = m.calls.filter((c) => !isPlan(c));
    const told = pageCalls.filter((c) =>
      JSON.stringify(c.messages).includes("ITS CHART: the plan draws")
    );
    expect(told).toHaveLength(2);
    // As the messages hold it, JSON-escaped.
    const missLine = JSON.stringify(
      'The plan draws this slide\'s exhibit as a chart of type "column"; the page draws no chart: draw it as a chart of type "column"'
    ).slice(1, -1);
    expect(JSON.stringify(told[0]!.messages)).not.toContain(missLine);
    expect(JSON.stringify(told[1]!.messages)).toContain(missLine);
    // No other page was sent to a fix round for it.
    expect(pageCalls.filter((c) => JSON.stringify(c.messages).includes(missLine))).toHaveLength(1);
    const pages = (made[0]!.outcome as { pages: { page: number; chartMiss?: unknown }[] }).pages;
    expect(pages.filter((p) => p.chartMiss)).toEqual([
      expect.objectContaining({
        page: 2 + PLANNED_TYPES.indexOf("chart"),
        chartMiss: { planned: "column", drawn: [] },
      }),
    ]);
    expect(warned.filter((w) => w.msg === "simpleslides.page.chart_kind_mismatch")).toEqual([
      {
        fields: expect.objectContaining({
          page: 2 + PLANNED_TYPES.indexOf("chart"),
          planned: "column",
          drawn: [],
        }),
        msg: "simpleslides.page.chart_kind_mismatch",
      },
    ]);

    // Changed by asking: slide 2 rewritten, a slide added after 3. Every stored type is kept; the new slide's is the
    // planner's.
    let current = made[0]!.bytes;
    const kits = new Map([[made[0]!.kit!.sha, made[0]!.kit!.bytes]]);
    const saved: AgentResult[] = [];
    const c = models();
    const t = fakeServices({
      model: c.model,
      readDocument: async () => current,
      readVersions: async () => [],
      fileOf: async () => ({ title: "German coffee pods", format: "simpleslides" }),
      heldBy: async () => null,
      editRunning: async () => false,
      readKit: async (_ws, _id, d) => {
        const b = d.kit ? kits.get(d.kit.sha) : null;
        return b ? readKit(b, d.kit!.sha) : null;
      },
      putFile: async (path, bytes) => {
        const k = /kit-([0-9a-f]{64})\.json$/.exec(path);
        if (k) kits.set(k[1]!, bytes);
      },
      checkOut: async () => ({ ok: true, took: true, release: async () => {} }),
      replaceDocument: async (_job, _id, r) => {
        saved.push(r);
        current = r.bytes;
        return { earlier: 1 };
      },
    });
    const changeOffer = fileOfferSchema.parse(
      await createOffer(t.svc, {
        threadId: THREAD,
        workspaceId: WS,
        userId: USER,
        documentId: null,
        format: "pptx",
        request: { what: "change the deck" },
        hints: {
          edit: {
            fileId: DECK,
            changes: [
              { slide: 2, change: "Shorter" },
              {
                kind: "add",
                slide: 3,
                change: "The top players",
                headline: "Three brands sell most pods",
                from: { answers: [1] },
              },
            ],
          } as never,
        },
      })
    );
    const changing = await startJob(t.svc, changeOffer.offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect((await settled(t.svc, (changing as FileJob).id)).status).toBe("done");
    const after = deckOfBytes(saved[0]!.bytes);
    const kept = typesOf(after);
    expect(kept).toEqual([...types.slice(0, 3), "hero", ...types.slice(3)]);

    // By hand: a blank slide is code's type; a copy keeps its slide's.
    const blank = applySlideOp(after, {
      op: "add",
      slide: after.slides[1]!.id,
      title: "T",
      body: "B",
    });
    if (!("deck" in blank)) throw new Error("add refused");
    expect(slideTypeOf(blank.deck, { id: blank.slide })).toBe("statement");
    const copy = applySlideOp(after, { op: "duplicate", slide: chartPage.id });
    if (!("deck" in copy)) throw new Error("duplicate refused");
    expect((copy.deck.plan as SimpleDeckPlan).rows[copy.slide]).toMatchObject({
      type: "chart",
      chart: "column",
    });
  }, 60_000);
});
