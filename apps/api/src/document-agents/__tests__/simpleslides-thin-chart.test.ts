/**
 * fix-chart-density-2, through the job runner with a fake planner and writer (no database, no paid call): the planner
 * reads, under each outline row, what its facts hold that code could chart (item 1), and a page whose chart is thin is
 * logged as simpleslides.page.thin_chart and drawn as written (item 4: a hint, never a round or a removal).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileJobSchema, readSimpleDeck, type FileJob } from "@simplesurface/shared";
import { createOffer, readJob, startJob, type FileServices } from "../../lib/file-jobs.js";
import { EMPTY_SNAPSHOT, setSnapshot, type Snapshot } from "../../moe-content/store.js";
import { planSystem } from "../../simpleslides/plan.js";
import type { CallResult } from "../../moe-next/llm.js";
import type { AgentResult } from "../types.js";
import { DECK_SOURCES, chatOf, fakeServices, outlineOfRows, THREAD, USER, WS } from "./helpers.js";

const DECK = "00000000-0000-4000-8000-0000000000f2";

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

type Msg = { role: string; content: unknown };
type Opts = { model: string; messages: Msg[] };

const callOf = (data: unknown): CallResult =>
  ({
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
  }) as CallResult;

const isPlan = (o: Opts) => o.messages[0]?.content === planSystem();

/**
 * The research answers: the market as a cited table of four years (one code can chart), and the two prices from two
 * publications (a start and an end of nothing: two figures).
 */
/** The pages read: the market page gives every year the table states. */
const SOURCES = [
  {
    ...DECK_SOURCES[0]!,
    bodyText:
      "The German coffee pod market was EUR 1.6 bn in 2022, 1.7 bn in 2023, 1.8 bn in 2024 and 1.9 bn in 2025.",
  },
  DECK_SOURCES[1]!,
];

const CHAT = chatOf([
  {
    q: "How big is the German coffee pod market?",
    // Each cell cites its source, as research writes a cited table.
    a: [
      {
        type: "text",
        text: "## The market\n\nThe German coffee pod market grew each year.\n\n| Year | Market (EUR bn) |\n| --- | --- |",
      },
      ...(
        [
          ["2022", "1.6"],
          ["2023", "1.7"],
          ["2024", "1.8"],
          ["2025", "1.9"],
        ] as const
      ).flatMap(([year, value]) => [
        { type: "text" as const, text: `\n| ${year} | ${value}` },
        { type: "cite" as const, sourceIds: ["s1"] },
        { type: "text" as const, text: " |" },
      ]),
    ],
  },
  {
    q: "What do pods cost?",
    a: [
      { type: "text", text: "## Prices\n\nDiscounters sell private-label pods at €2.49 for ten" },
      { type: "cite", sourceIds: ["s1"] },
      { type: "text", text: ", against €4.20 for the leading brand" },
      { type: "cite", sourceIds: ["s2"] },
      { type: "text", text: "." },
    ],
  },
]);

/**
 * The planner plans a statement page a row; the writer draws the Pricing row's two prices (€2.49 [1], €4.20 [2]: two
 * figures from two publications) as two ranked bars, and every other row in words.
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
        rows: Array.from({ length: n }, (_, i) => ({
          row: i + 1,
          job: `Job ${i + 1}`,
          claim: `Claim ${i + 1}`,
          refs: [],
          example: "example-statement",
          exhibit: "The point",
          type: "statement",
          chart: "none",
        })),
      };
      return { data: plan, calls: [callOf(plan)] };
    }
    const user = String(opts.messages.find((m) => m.role === "user")?.content ?? "");
    const facts = user.slice(user.indexOf("ITS FACTS"));
    const price = (written: string) =>
      new RegExp(`${written.replace(/[.€]/g, "\\$&")} \\[([A-Za-z]\\d+:n\\d+)\\]`).exec(facts)?.[1];
    const [low, high] = [price("€2.49"), price("€4.20")];
    const data =
      low && high
        ? {
            label: "Pricing",
            title: "Private label sells well below the leading brand",
            html: `<p>Discounters undercut the brand by {ratio ${high} ${low}}.</p><div data-chart="c1" style="height:300px"></div>`,
            charts: [
              {
                id: "c1",
                w: 600,
                h: 300,
                type: "bar_ranked",
                title: "Price of ten pods",
                items: [
                  { label: "Leading brand", value: { ref: high } },
                  { label: "Private label", value: { ref: low } },
                ],
              },
            ],
            facts: [],
          }
        : {
            label: "Market",
            title: "The market is growing",
            html: "<p>Private label leads the growth.</p>",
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

describe("fix-chart-density-2 through make", () => {
  it("the planner reads what a row holds; a two-bar chart of two publications is drawn, and logged thin", async () => {
    const on: [string, unknown][] = [
      ["setting:slides.simpleslides", 1],
      ["setting:slides.edit.casual", 0],
      ["setting:slides.edit.serious", 0],
    ];
    setSnapshot({
      version: 99,
      values: new Map<string, unknown>(on),
      hashes: new Map(on.map(([k, v]) => [k, String(v)])),
    } as Snapshot);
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
      deckSources: async () => ({ messages: CHAT, sessionSources: SOURCES, report: null }),
      addDocument: async (_job, r) => {
        made.push(r);
        return DECK;
      },
    });
    const offer = await createOffer(svc, {
      threadId: THREAD,
      workspaceId: WS,
      userId: USER,
      documentId: null,
      format: "pptx",
      request: { what: "slides of the market answers" },
      hints: { outline: outlineOfRows(2) },
    });
    const job = await startJob(svc, (offer as { offerId: string }).offerId, {
      userId: USER,
      answers: {},
      onlyPartsWithMaterial: false,
    });
    expect((await settled(svc, (job as FileJob).id)).status).toBe("done");

    // Item 1: the market row's table of four years is one code can chart; the planner reads it as a fact.
    const plan = m.calls.find(isPlan)!;
    const user = String(plan.messages[1]!.content);
    expect(user).toContain(
      "\n1. Point 1 of the deck, as a sentence (draws on A1)\n   its facts hold a table code can chart: 4 values of Market (EUR bn), 2022–2025\n2."
    );

    // Item 4: the Pricing page draws its two bars as written, and the log says it is thin (two values, two publications).
    const deck = readSimpleDeck(JSON.parse(made[0]!.bytes.toString("utf8")))!;
    expect(JSON.stringify(deck.slides[2])).toContain("Price of ten pods");
    const thin = warned.filter((w) => w.msg === "simpleslides.page.thin_chart");
    expect(thin).toEqual([
      {
        fields: expect.objectContaining({
          page: 3,
          chart: "c1",
          kind: "bar_ranked",
          points: 2,
          mixed: true,
          planned: null,
        }),
        msg: "simpleslides.page.thin_chart",
      },
    ]);
  });
});
