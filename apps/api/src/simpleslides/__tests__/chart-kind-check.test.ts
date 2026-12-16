/**
 * fix-charter-charts (A): a page that places no chart of the kind its plan row names has a "check" finding the writer
 * reads, so it goes to its one fix round; the miss is in the page's outcome, and step D's fixer is checked the same way.
 * A page changed by asking follows the ask and is never held to the kind. Fake models, no paid call.
 */
import { describe, expect, it } from "vitest";
import type { CallResult } from "../../moe-next/llm.js";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { Tally } from "../../slide-maker/make.js";
import { checkPlan, type PlanInputRow } from "../plan.js";
import { fixPage, writePage, type DeckContext, type Row } from "../make.js";
import { assemblePage, type Envelope } from "../assemble.js";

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

const MISS =
  'The plan draws this slide\'s exhibit as a chart of type "line"; the page draws no chart: draw it as a chart of type "line"';

const words: Envelope = {
  label: "Returns",
  title: "Utilisation passed break-even",
  html: `<p>Utilisation rose to {${A2[1]}} in 2024, past the {${A2[2]}} a rapid site needs to break even.</p>`,
};
const chart = (type: string): Envelope => ({
  label: "Returns",
  title: "Utilisation passed break-even",
  html: `<p>Utilisation rose to {${A2[1]}} in 2024.</p><div data-chart="c1" style="height:280px"></div>`,
  charts: [
    type === "line"
      ? {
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
        }
      : {
          id: "c1",
          type: "column",
          title: "Average utilisation of rapid chargers, %",
          bars: [
            { label: "2023", value: { ref: A2[0] } },
            { label: "2024", value: { ref: A2[1] } },
          ],
        },
  ],
});

/** A fake host: answers each call with the next of `replies` (or the last), and records the call. */
function host(replies: unknown[]) {
  const asked: { messages: { role: string; content: unknown }[] }[] = [];
  const chatJSON = async (o: (typeof asked)[number]) => {
    asked.push(o);
    const data = replies[Math.min(asked.length - 1, replies.length - 1)];
    const call = {
      message: { role: "assistant", content: JSON.stringify(data) },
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
const lastUser = (h: ReturnType<typeof host>, k: number) =>
  String(h.asked[k]!.messages.at(-1)!.content);

describe("fix-charter-charts A: the planned chart kind is checked, not only logged", () => {
  it("assemblePage: a page with no chart of the planned kind has one 'check' finding that sends a round", () => {
    const m = { facts: FACTS, palette: paletteOf("classic"), rowTitle: "T", sources: ["A2"] };
    const none = assemblePage(words, { ...m, chart: "line" });
    const found = none.failures.filter((f) => f.text === MISS);
    expect(found).toEqual([{ text: MISS, soft: "check" }]);
    expect(none.chartMiss).toEqual({ planned: "line", drawn: [] });

    const other = assemblePage(chart("column"), { ...m, chart: "line" });
    expect(other.failures.map((f) => f.text)).toContain(
      'The plan draws this slide\'s exhibit as a chart of type "line"; the page draws a chart of type "column": draw it as a chart of type "line"'
    );
    expect(other.chartMiss).toEqual({ planned: "line", drawn: ["column"] });

    const right = assemblePage(chart("line"), { ...m, chart: "line" });
    expect(right.failures.filter((f) => f.text.startsWith("The plan draws"))).toEqual([]);
    expect(right.chartMiss).toBeUndefined();

    // No kind asked (a page changed by asking, a deck rebuilt): no finding, as before.
    const unasked = assemblePage(words, m);
    expect(unasked.failures.filter((f) => f.text.startsWith("The plan draws"))).toEqual([]);
    expect(unasked.chartMiss).toBeUndefined();

    // The last resort removes nothing for it and names it to no one, but still records the miss.
    const dropped = assemblePage(words, { ...m, chart: "line" }, { drop: new Set() });
    expect(dropped.failures.filter((f) => f.text === MISS)).toEqual([]);
    expect(dropped.chartMiss).toEqual({ planned: "line", drawn: [] });
  });

  it("writePage: a reply with no chart of the planned kind gets the one fix round with the line", async () => {
    const h = host([words, chart("line")]);
    const made = await writePage(ctxOf(h), 1, [null, null]);
    expect(h.asked).toHaveLength(2);
    expect(lastUser(h, 1)).toContain(`- ${MISS}`);
    expect(made.outcome.how).toBe("fixed");
    expect(made.outcome.failures).toContain(MISS);
    expect(made.outcome.chartMiss).toBeUndefined();
    expect(made.slide.charts).toEqual(["c1"]);
  });

  it("writePage: a reply that draws the planned kind gets no round", async () => {
    const h = host([chart("line")]);
    const made = await writePage(ctxOf(h), 1, [null, null]);
    expect(h.asked).toHaveLength(1);
    expect(made.outcome).toMatchObject({ how: "ok", failures: [] });
    expect(made.outcome.chartMiss).toBeUndefined();
  });

  it("writePage: a fix round that still draws none keeps the page, and its outcome records the miss", async () => {
    const h = host([words, words]);
    const made = await writePage(ctxOf(h), 1, [null, null]);
    expect(h.asked).toHaveLength(2);
    expect(made.outcome.how).toBe("fixed");
    expect(made.outcome.failures).toContain(MISS);
    expect(made.outcome.chartMiss).toEqual({ planned: "line", drawn: [] });
    expect(made.slide.body).toContain("Utilisation rose to");
  });

  it("writePage: a page changed by asking is never held to the kind", async () => {
    const h = host([words]);
    const made = await writePage(ctxOf(h, new Set([1])), 1, [null, null], {
      env: chart("line"),
      ask: "Make it words only",
    });
    // Its one round is the re-lay a chart taken out asks for (fix-charter-r5), never the chart kind.
    expect(h.asked).toHaveLength(2);
    expect(String(h.asked[1]!.messages.at(-1)!.content)).toContain(
      "took 1 of the page's charts out"
    );
    expect(String(h.asked[1]!.messages.at(-1)!.content)).not.toContain('chart of type "line"');
    expect(made.outcome.how).toBe("fixed");
    expect(made.outcome.chartMiss).toBeUndefined();
  });

  it("writePage: a page started from its current words (changed by asking) is exempt even when asked is not set", async () => {
    const h = host([words]);
    const made = await writePage(ctxOf(h), 1, [null, null], {
      env: chart("line"),
      ask: "Make it words only",
    });
    expect(h.asked).toHaveLength(2);
    expect(String(h.asked[1]!.messages.at(-1)!.content)).not.toContain('chart of type "line"');
    expect(made.outcome.chartMiss).toBeUndefined();
  });

  it("names every kind the page draws instead, quoted", () => {
    const m = { facts: FACTS, palette: paletteOf("classic"), rowTitle: "T", sources: ["A2"] };
    const two = chart("column");
    const env = {
      ...two,
      html: `${two.html}<div data-chart="c2" style="height:200px"></div>`,
      charts: [...two.charts!, { ...(two.charts![0] as object), id: "c2", type: "bar_ranked" }],
    };
    expect(assemblePage(env, { ...m, chart: "line" }).failures.map((f) => f.text)).toContain(
      'The plan draws this slide\'s exhibit as a chart of type "line"; the page draws charts of types "column" and "bar_ranked": draw it as a chart of type "line"'
    );
  });

  it("fixPage (step D): the fixed page is checked again; a page changed by asking is not", async () => {
    const fresh = await fixPage(ctxOf(host([words])), 1, chart("line"), ["cramped"], [null, null]);
    expect(fresh!.slide.failures.filter((f) => f.text === MISS)).toEqual([
      { text: MISS, soft: "check" },
    ]);
    expect(fresh!.slide.chartMiss).toEqual({ planned: "line", drawn: [] });
    const kept = await fixPage(ctxOf(host([chart("line")])), 1, words, ["cramped"], [null, null]);
    expect(kept!.slide.chartMiss).toBeUndefined();
    const asked = await fixPage(
      ctxOf(host([words]), new Set([1])),
      1,
      chart("line"),
      ["cramped"],
      [null, null]
    );
    expect(asked!.slide.failures.filter((f) => f.text === MISS)).toEqual([]);
    expect(asked!.slide.chartMiss).toBeUndefined();
  });
});
