/**
 * fix-1408-followup: the review of #1408 (outbox/review-1408.md), its probes P1–P7 made tests, and the PPTX foot.
 *   S1. The line a chart taken out sends is the fix round's input only: never on the page kept (its findings, raw,
 *       which step D's look reads, or the outcome's failures). A failed round says what happened.
 *   S2 (fix-1411). A change that took a chart out gets one conditional round line, whatever the ask: re-lay the page if
 *       the change asked for that, put the chart back if not. The writer has the ask and decides; code never refuses
 *       its reply (keepFirst only). The outcome carries `chartOut` for the log (simpleslides.page.chart_taken_out),
 *       where asksChartOut's guess is only the `asked` tag (change.ts).
 *   S3. The HTML-only PPTX source box is as wide as the width footOf measures the line for, so a line code holds to two
 *       lines holds to two in the PPTX too.
 *   N4. The exhibits taken out are counted from the first reply that parsed.
 * Fake models, no paid call.
 */
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { SimpleDeck } from "@simplesurface/shared";
import "../../moe-content/all-sites.js";
import type { CallResult } from "../../moe-next/llm.js";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { Tally } from "../../slide-maker/make.js";
import { checkPlan, type PlanInputRow } from "../plan.js";
import { asksChartOut, writePage, type DeckContext, type Row } from "../make.js";
import type { Envelope } from "../assemble.js";
import { footFor, footOf } from "../assemble.js";
import { rebuildDeck, withKitLook } from "../deck.js";
import { deckPptx, type DeckPptxOptions } from "../export-pptx.js";
import { FOOT_LINES, footSourceWidthOf, houseCss, houseFace } from "../frame.js";
import { FOOT_SLACK, Measurer } from "../fit.js";
import { batteryWritten, KIT } from "./fixtures/deck-v2.js";

/* ── The writePage cases (the review's relay probe) ─────────────────────── */

const FACTS: Facts = readFacts({
  title: "UK rapid charging",
  sources: [
    {
      id: "A1",
      title: "Charge Point Census 2025",
      text: "Public charge points numbered 53,700 in 2023 and 73,300 in 2024. The network grew 37% in 2024.",
    },
    {
      id: "A2",
      title: "Rapid Charging Economics Review",
      text: "Average utilisation of rapid chargers was 11% in 2023 and 14% in 2024. A rapid site breaks even at about 12% utilisation.",
    },
  ],
  citations: [],
} as never);
const refsOf = (source: string) =>
  [...FACTS.figures.values()].filter((f) => f.sourceId === source).map((f) => f.key);
const A1 = refsOf("A1");
const A2 = refsOf("A2");
const ROWS: PlanInputRow[] = [
  { title: "The network grew fast in 2024", sources: ["A1"] },
  { title: "Utilisation passed break-even", sources: ["A2"] },
];
const rows: Row[] = ROWS.map((r) => ({
  title: r.title,
  settled: r.title,
  sources: [...r.sources],
}));
const plan = checkPlan(
  {
    cover: "Utilisation passed break-even in 2024.",
    rows: [
      {
        row: 1,
        job: "Show growth",
        claim: "The network grew",
        refs: [A1[0]],
        example: "example-kpi-band",
        exhibit: "Tiles",
      },
      {
        row: 2,
        job: "Show returns",
        claim: "Utilisation passed break-even",
        refs: [A2[0]],
        example: "example-hero-exhibit",
        exhibit: "Hero and chart",
        type: "chart",
        chart: "line",
      },
    ],
  },
  ROWS,
  FACTS
).plan;

const words: Envelope = {
  label: "Returns",
  title: "Utilisation passed break-even",
  html: `<p>Utilisation rose to {${A2[1]}} in 2024, past the {${A2[2]}} a rapid site needs to break even.</p>`,
};
const withChart: Envelope = {
  label: "Returns",
  title: "Utilisation passed break-even",
  html: `<p>Utilisation rose to {${A2[1]}} in 2024.</p><div data-chart="c1" style="height:280px"></div>`,
  charts: [
    {
      id: "c1",
      type: "line",
      title: "Average utilisation of rapid chargers, %",
      series: [
        {
          name: "Utilisation",
          points: [
            { label: "2023", value: { ref: A2[0] } },
            { label: "2024", value: { ref: A2[1] } },
          ],
        },
      ],
    },
  ],
};

/** A fake host: answers each call with the next of `replies` (or the last), and records the call. */
function host(replies: unknown[]) {
  const asked: { messages: { role: string; content: unknown }[] }[] = [];
  const chatJSON = async (o: (typeof asked)[number]) => {
    asked.push(o);
    const data = replies[Math.min(asked.length - 1, replies.length - 1)];
    const call = {
      message: {
        role: "assistant",
        content: typeof data === "string" ? data : JSON.stringify(data),
      },
      usd: 0.01,
    } as CallResult;
    return { data, calls: [call] };
  };
  return { asked, model: { chatJSON: chatJSON as never } };
}

const ctxOf = (h: ReturnType<typeof host>, asked?: ReadonlySet<number>): DeckContext => ({
  tally: new Tally({ model: h.model, signal: new AbortController().signal }),
  facts: FACTS,
  reader: null,
  rows,
  plan,
  palette: paletteOf("classic"),
  signal: new AbortController().signal,
  write: { model: "gpt-6.1-sol", effort: "high" },
  fix: { model: "gpt-6.1-sol", effort: "high" },
  ...(asked ? { asked } : {}),
});
const roundOf = (h: ReturnType<typeof host>) => String(h.asked[1]?.messages.at(-1)?.content ?? "");

/** The one round line, both of its branches (fix-1411). */
const RELAY =
  /This change took 1 of the page's charts out\. If the change asked for that, re-lay the page so the parts that stay fill its box/;
const KEEP = /If the change did not ask for that, put each chart back as it was/;
const TAKEN = /took 1 of the page's charts out/;
const OUT = { env: withChart, ask: "Take the chart out" };
const UNASKED = { env: withChart, ask: "Shorten the words" };

/** Every place a finding can sit on the page as kept (S1: the re-lay line is in none of them). */
const carried = (made: Awaited<ReturnType<typeof writePage>>) => [
  ...made.slide.failures.map((f) => f.text),
  ...(made.raw?.failures ?? []).map((f) => f.text),
  ...made.outcome.failures,
];

describe("asksChartOut: the log's `asked` tag, a guess at whether the ask is to take a chart out", () => {
  it.each([
    "Take the chart out",
    "take out the chart",
    "Remove the chart",
    "Drop the table and keep the words",
    "Delete both charts",
    "Get rid of the graph",
    "Lose the exhibit on the right",
    "No need for the graph. Remove the chart",
    "The chart can go",
    "Replace the chart with three bullets",
    "Make it words only",
    "No charts on this slide",
    "Say it without the chart",
    "Make it a bullet list",
    "Turn it into three bullets",
    "Hide the chart",
    "Take the chart off the slide",
    "Remove the visualisation",
    "Remove the charts but keep the table",
  ])("asks: %s", (ask) => expect(asksChartOut(ask)).toBe(true));

  it.each([
    "Shorten the words",
    "Make it words-light",
    "Show it as a line chart",
    "Keep the chart, shorten the words",
    "Retitle the chart",
    "Add a table of the 2024 figures",
    "Drop the last bullet",
    "Cut the second paragraph. The chart stays",
    "Use no jargon",
    "Don't remove the chart, shorten the words",
    "Do not drop the chart",
    "Cut the caption under the chart",
    "Remove the chart title",
    "Make the words shorter",
    "",
  ])("does not ask: %s", (ask) => expect(asksChartOut(ask)).toBe(false));
});

describe("writePage, a chart taken out by a change (the review's P1–P7, fix-1411)", () => {
  it("P1: a round that puts the chart back stands, asked or not: the writer read the ask, code refuses nothing (S1)", async () => {
    const h = host([words, withChart]);
    const made = await writePage(ctxOf(h), 1, [null, null], OUT);
    expect(h.asked).toHaveLength(2);
    expect(roundOf(h)).toMatch(RELAY);
    expect(roundOf(h)).toMatch(KEEP);
    expect(made.env?.html).toContain('data-chart="c1"');
    expect(carried(made).some((t) => TAKEN.test(t))).toBe(false);
    expect(made.outcome.how).toBe("fixed");
    expect(made.outcome.chartOut).toEqual({ n: 1, round: "kept" });
  });

  it("P2: a round that gives no JSON keeps the first reply; no page carries the line, and it says the round failed", async () => {
    const h = host([words, "not json at all"]);
    const made = await writePage(ctxOf(h), 1, [null, null], OUT);
    expect(h.asked).toHaveLength(2);
    expect(carried(made).some((t) => TAKEN.test(t))).toBe(false);
    expect(made.outcome.how).toBe("ok");
    expect(made.outcome.chartOut).toEqual({ n: 1, round: "failed" });
  });

  it("P3: a round that re-lays: one round only, the re-laid page kept, no line left anywhere", async () => {
    const h = host([words, words]);
    const made = await writePage(ctxOf(h), 1, [null, null], OUT);
    expect(h.asked).toHaveLength(2);
    expect(made.outcome.how).toBe("fixed");
    expect(made.env?.html).not.toContain("data-chart");
    expect(carried(made).some((t) => TAKEN.test(t))).toBe(false);
    expect(made.outcome.chartOut).toEqual({ n: 1, round: "relaid" });
  });

  it("P4: a chart turned into a table is no exhibit taken out: no round", async () => {
    const tbl = {
      ...words,
      html: `${words.html}<table class="ss-table"><tr><th>Year</th></tr><tr><td>2024</td></tr></table>`,
    };
    const h = host([tbl]);
    const made = await writePage(ctxOf(h), 1, [null, null], { env: withChart, ask: "As a table" });
    expect(h.asked).toHaveLength(1);
    expect(made.outcome.chartOut).toBeUndefined();
  });

  it("P5: a new page (no start) that draws no chart gets the chart-kind round, never the chart-out line", async () => {
    const h = host([words, words]);
    const made = await writePage(ctxOf(h), 1, [null, null]);
    expect(h.asked).toHaveLength(2);
    expect(roundOf(h)).toMatch(/chart of type "line"/);
    expect(roundOf(h)).not.toMatch(TAKEN);
    expect(made.outcome.chartOut).toBeUndefined();
  });

  it("P6: the chart-out line plus a figure failure: one round carrying both", async () => {
    const bad = { ...words, html: "<p>Utilisation rose to 99% in 2024.</p>" };
    const h = host([bad, words]);
    const made = await writePage(ctxOf(h), 1, [null, null], OUT);
    expect(h.asked).toHaveLength(2);
    const lines = roundOf(h).split("\n- ").slice(1);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.some((l) => RELAY.test(l))).toBe(true);
    // The figure failure was fixed and is reported; the chart-out line is not a finding of the page.
    expect(made.outcome.how).toBe("fixed");
    expect(made.outcome.failures.length).toBeGreaterThan(0);
    expect(made.outcome.failures.some((t) => TAKEN.test(t))).toBe(false);
  });

  it("P7: an unasked drop ('Shorten the words') gets the same one line; the reply that puts the chart back is the page; no chart-kind line", async () => {
    const h = host([words, withChart]);
    const made = await writePage(ctxOf(h, new Set([1])), 1, [null, null], UNASKED);
    expect(h.asked).toHaveLength(2);
    expect(roundOf(h)).toMatch(RELAY);
    expect(roundOf(h)).toMatch(KEEP);
    expect(roundOf(h)).not.toMatch(/chart of type "line"/);
    expect(made.env?.html).toContain('data-chart="c1"');
    expect(made.outcome.how).toBe("fixed");
    expect(made.outcome.chartMiss).toBeUndefined();
    expect(made.outcome.chartOut).toEqual({ n: 1, round: "kept" });
    expect(carried(made).some((t) => TAKEN.test(t))).toBe(false);
  });

  it("the round line is the same whatever the ask: code never reads the analyst's words to choose it", async () => {
    const lineFor = async (ask: string) => {
      const h = host([words, words]);
      await writePage(ctxOf(h), 1, [null, null], { env: withChart, ask });
      return roundOf(h);
    };
    const asks = [
      "Take the chart out",
      "Shorten the words",
      "Just the numbers",
      "Simpler, one point",
    ];
    const lines = await Promise.all(asks.map(lineFor));
    expect(new Set(lines).size).toBe(1);
    expect(lines[0]).toMatch(RELAY);
    expect(lines[0]).toMatch(KEEP);
  });

  it("an ask the matcher does not know ('Just the numbers') whose writer re-lays: the re-lay stands, never undone", async () => {
    const h = host([words, words]);
    const made = await writePage(ctxOf(h), 1, [null, null], {
      env: withChart,
      ask: "Just the numbers",
    });
    expect(h.asked).toHaveLength(2);
    expect(made.env?.html).not.toContain("data-chart");
    expect(made.outcome.how).toBe("fixed");
    expect(made.outcome.chartOut).toEqual({ n: 1, round: "relaid" });
  });

  it("a change that keeps its chart sends no round and carries no chartOut", async () => {
    const h = host([withChart]);
    const made = await writePage(ctxOf(h), 1, [null, null], UNASKED);
    expect(h.asked).toHaveLength(1);
    expect(made.outcome).toMatchObject({ how: "ok", failures: [] });
    expect(made.outcome.chartOut).toBeUndefined();
  });

  it("N4: a first reply that fails and a round reply that drops the chart: counted from the reply that parsed", async () => {
    const h = host(["not json at all", words]);
    const made = await writePage(ctxOf(h), 1, [null, null], OUT);
    expect(h.asked).toHaveLength(2);
    // The round asked for JSON only; no round is left for the chart line, and the outcome says so.
    expect(roundOf(h)).not.toMatch(TAKEN);
    expect(made.env?.html).not.toContain("data-chart");
    expect(made.outcome.chartOut).toEqual({ n: 1, round: "none" });
  });
});

/* ── S3: the HTML-only PPTX foot box and the width footOf measures for ── */

const nul = async () => null;
const htmlOnly = {
  layout: nul as unknown as DeckPptxOptions["layout"],
  render: nul as unknown as DeckPptxOptions["render"],
  measure: nul as unknown as DeckPptxOptions["measure"],
};
/** EMU per px: the PPTX is 13.333 in for 1280 px (96 px an inch). */
const EMU_PX = 914400 / 96;
const textOf = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

/** The width (px) of the PPTX text box that holds a slide's source line. */
function sourceBoxW(xml: string, source: string): number | null {
  const head = source.slice(0, 24);
  for (const sp of xml.match(/<p:sp>[\s\S]*?<\/p:sp>/g) ?? []) {
    const text = [...sp.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => textOf(m[1]!)).join("");
    if (!text.startsWith(head)) continue;
    const cx = /<a:ext cx="(\d+)"/.exec(sp)?.[1];
    return cx ? Number(cx) / EMU_PX : null;
  }
  return null;
}

async function footBoxes(look: string): Promise<{ deck: SimpleDeck; boxes: (number | null)[] }> {
  const kit = { ...KIT, look };
  const { deck } = rebuildDeck(batteryWritten(), kit);
  const parts = unzipSync(new Uint8Array(await deckPptx(deck, { ...htmlOnly, kit })));
  const boxes = deck.slides.map((s, i) => {
    const src = /<div class="ss-source">([^<]*)<\/div>/.exec(s.html)?.[1];
    if (!src || i === 0) return null;
    return sourceBoxW(strFromU8(parts[`ppt/slides/slide${i + 1}.xml`]!), textOf(src));
  });
  return { deck, boxes };
}

const words_ =
  "Battery Energy Storage Systems Market Review Challenges Opportunities Frequency Control Grid Balancing Great Britain National Energy System Operator Capacity Auction Results Delivery Year Department for Energy Security and Net Zero Ofgem Statistical Release WWW MMM 2025 Q4".split(
    " "
  );
function nameOf(seed: number, len: number): string {
  let s = "";
  let x = seed;
  while (s.length < len) {
    x = (x * 1103515245 + 12345) % 2147483648;
    s += (s ? " " : "") + words_[x % words_.length];
  }
  return s;
}

describe("the HTML-only PPTX source box is the width the foot is measured for (S3)", () => {
  it("Charter's rail pages: the box is footSourceWidthOf(rail), 756 px (was 730)", async () => {
    const { deck, boxes } = await footBoxes("charter");
    const rail = footSourceWidthOf({ frame: "rail", side: "left" });
    const railPages = deck.slides.flatMap((s, i) =>
      i > 0 && /ss-form-rail/.test(s.html) && boxes[i] != null ? [i] : []
    );
    expect(railPages.length).toBeGreaterThan(0);
    for (const i of railPages) expect(boxes[i]).toBeCloseTo(rail, 0);
  });

  it("Classic's pages: the box is the house frame's FOOT_SOURCE_W, 1068 px (was 1042)", async () => {
    const { boxes } = await footBoxes("classic");
    const house = footSourceWidthOf();
    const drawn = boxes.filter((b): b is number => b != null);
    expect(drawn.length).toBeGreaterThan(0);
    for (const b of drawn) expect(b).toBeCloseTo(house, 0);
  });

  // fix-1412 N6: about 6.2 s alone; under load (a byte check beside it) it ran past the 10 s default.
  it("the review's sweep: every line footOf or footFor gives for a rail page, measured at the full PPTX box width, holds to two lines", async () => {
    // footOf measures FOOT_SLACK px narrower than the width it is given; this re-measures each line it chose at the
    // PPTX box's own width (read from the export), with no slack, so it checks the box against the measure rather than
    // footOf against itself. The same sweep laid in Chromium at 756 px is in outbox/fix-1408-followup.md.
    const charter = { ...KIT, look: "charter" };
    const { deck, boxes } = await footBoxes("charter");
    const at = deck.slides.findIndex((s, i) => i > 0 && /ss-form-rail/.test(s.html) && boxes[i]);
    const box = boxes[at]!;
    const rail = { width: footSourceWidthOf({ frame: "rail", side: "left" }), lines: FOOT_LINES };
    expect(box).toBeCloseTo(rail.width, 0);
    let over = 0;
    let n = 0;
    withKitLook(charter, () => {
      const m = new Measurer(houseCss(paletteOf("charter")), houseFace());
      for (let seed = 1; seed <= 60; seed++)
        for (const len of [30, 60, 90, 120, 160, 220, 300])
          for (const calcs of [true, false]) {
            const name = nameOf(seed, len);
            const ref = { key: "k", name, date: "2025-03-01" } as never;
            for (const f of [
              footOf([name], calcs, rail),
              footOf([name, nameOf(seed + 99, len)], calcs, rail),
              footFor([ref], calcs, new Map([["k", 1]]), rail),
            ]) {
              n++;
              if (m.footLines(f.line, box + FOOT_SLACK) > FOOT_LINES) over++;
            }
          }
    });
    expect(n).toBe(2520);
    expect(over).toBe(0);
  }, 20_000);
});
