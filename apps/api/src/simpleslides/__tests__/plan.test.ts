/**
 * Step B's mechanics, with fake models and no paid call: the plan's checks (count, refs, examples), its one retry and
 * its refusal; the batches' order; each role's model and effort through the slide maker's Tally (the .pptx path's own
 * calls unchanged); the per-slide fix entry point step D uses; the plan stored with the deck.
 */
import { describe, expect, it } from "vitest";
import { readSimpleDeck } from "@simplesurface/shared";
import type { CallResult } from "../../moe-next/llm.js";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { Tally } from "../../slide-maker/make.js";
import {
  checkPlan,
  PlanRefused,
  planDeck,
  planMessages,
  planSystem,
  type PlanInputRow,
} from "../plan.js";
import { batchesOf, fixPage, pageMessages, type DeckContext, type Row } from "../make.js";
import { derivedSimpleSlidesUsd } from "../switch.js";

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
const ref = (source: string) => [...FACTS.figures.values()].find((f) => f.sourceId === source)!.key;
const ROWS: PlanInputRow[] = [
  { title: "The network grew fast in 2024", sources: ["A1"] },
  { title: "Utilisation passed break-even", sources: ["A2"] },
];

const goodPlan = () => ({
  cover: "Utilisation passed break-even in 2024.",
  rows: [
    {
      row: 1,
      job: "Show growth",
      claim: `The network grew {${ref("A1")}} in 2024`,
      refs: [ref("A1")],
      example: "example-kpi-band",
      exhibit: "Tiles",
    },
    {
      row: 2,
      job: "Show returns",
      claim: "Utilisation passed break-even",
      refs: [ref("A2")],
      example: "hero-exhibit",
      exhibit: "Hero and chart",
    },
  ],
});

/** A fake host: answers each call with the next of `replies` (or the last), and records the call. */
function host(replies: unknown[]) {
  const asked: { model: string; effort?: string; maxTokens?: number; messages: unknown[] }[] = [];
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

const tallyOf = (h: ReturnType<typeof host>, slideModel?: string) =>
  new Tally({
    model: h.model,
    signal: new AbortController().signal,
    ...(slideModel ? { slideModel: slideModel as never } : {}),
  });

describe("the plan's checks (code checks only the count, the refs and the examples)", () => {
  it("a plan with one row per outline row, its refs from its row's sources and known examples passes", () => {
    const r = checkPlan(goodPlan(), ROWS, FACTS);
    expect(r.problems).toEqual([]);
    expect(r.plan.rows.map((x) => x.example)).toEqual(["example-kpi-band", "example-hero-exhibit"]);
    expect(r.plan.rows[0]!.refs).toEqual([ref("A1")]);
    expect(r.plan.cover).toBe("Utilisation passed break-even in 2024.");
  });

  it("a row short, a ref from another row's source, an unknown example and a cover example are each named", () => {
    const short = { ...goodPlan(), rows: goodPlan().rows.slice(0, 1) };
    expect(checkPlan(short, ROWS, FACTS).problems).toEqual([
      "The plan has 1 rows; the outline has 2: plan exactly one slide per outline row, in order",
      "Row 2 has no plan row",
    ]);
    const p = goodPlan();
    p.rows[0]!.refs = [ref("A2"), "A9:n1"];
    p.rows[1]!.example = "example-made-up";
    expect(checkPlan(p, ROWS, FACTS).problems).toEqual([
      `Row 1: ${ref("A2")} is not a figure of the sources its row draws on (A1): use refs from its own facts`,
      "Row 1: A9:n1 is not a figure of the sources its row draws on (A1): use refs from its own facts",
      'Row 2: "example-made-up" is not an example in the catalogue: use one of its names',
    ]);
    const c = goodPlan();
    c.rows[1]!.example = "example-cover-split";
    expect(checkPlan(c, ROWS, FACTS).problems).toEqual([
      'Row 2: "example-cover-split" is a cover example: a body slide adapts one of the others',
    ]);
    // A claim's own tokens are refs too.
    const t = goodPlan();
    t.rows[1]!.claim = `Utilisation reached {${ref("A1")}}`;
    expect(checkPlan(t, ROWS, FACTS).problems).toHaveLength(1);
    expect(checkPlan({ nope: 1 }, ROWS, FACTS).problems).toEqual([
      'The reply was not the plan\'s JSON: return {"cover", "rows"} only',
    ]);
  });

  it("the planning call reads the brief, the outline with each row's sources, the facts and the catalogue", () => {
    const [sys, user] = planMessages(FACTS, "The board", "We should build", ROWS);
    expect(sys!.content).toBe(planSystem());
    const u = String(user!.content);
    expect(u).toContain("WHO READS THEM: The board.");
    expect(u).toContain("THE DECK'S ANSWER (the thesis): We should build");
    expect(u).toContain("THE OUTLINE (2 rows");
    expect(u).toContain("1. The network grew fast in 2024 (draws on A1)");
    expect(u).toContain(`[${ref("A2")}]`);
    expect(u).toMatch(/- example-kpi-band \(type key_figures\): .+ \(\d+-\d+ words\)/);
    // The cover examples guide the cover's sentence only, their tokens placeholders.
    expect(u).toContain("THE COVER EXAMPLES");
    expect(u).not.toMatch(/- example-cover-split: .+ words\)/);
    expect(u.slice(u.indexOf("THE COVER EXAMPLES"))).not.toMatch(/\{A\d+:n\d+\}/);
  });
});

describe("the plan's one retry, then the refusal", () => {
  it("a plan that fails goes back once with the failures as sentences, and passes the second time", async () => {
    const bad = { ...goodPlan(), rows: goodPlan().rows.slice(0, 1) };
    const h = host([bad, goodPlan()]);
    const plan = await planDeck(tallyOf(h), {
      facts: FACTS,
      reader: null,
      thesis: null,
      rows: ROWS,
      model: "gpt-6.1-sol",
    });
    expect(plan.rows).toHaveLength(2);
    expect(h.asked).toHaveLength(2);
    const retry = h.asked[1]!.messages as { role: string; content: string }[];
    expect(retry.at(-1)!.content).toContain("Code checked the plan and it does not pass");
    expect(retry.at(-1)!.content).toContain("the outline has 2");
    expect(retry.at(-2)!.role).toBe("assistant");
  });

  it.each([
    ["the count", { ...goodPlan(), rows: goodPlan().rows.slice(1) }],
    [
      "a bad ref",
      {
        ...goodPlan(),
        rows: goodPlan().rows.map((r, i) => (i ? r : { ...r, refs: ["A2:n999"] })),
      },
    ],
    [
      "an unknown example",
      {
        ...goodPlan(),
        rows: goodPlan().rows.map((r, i) => (i ? { ...r, example: "pie-of-doom" } : r)),
      },
    ],
  ])("%s wrong twice: refused (PlanRefused), never trimmed or padded", async (_why, bad) => {
    const h = host([bad]);
    await expect(
      planDeck(tallyOf(h), {
        facts: FACTS,
        reader: null,
        thesis: null,
        rows: ROWS,
        model: "gpt-6.1-sol",
      })
    ).rejects.toBeInstanceOf(PlanRefused);
    expect(h.asked).toHaveLength(2);
  });
});

describe("writing in order", () => {
  it("the first batch is two slides (with the cover), then batches of the Bench size, every row once, in order", () => {
    expect(batchesOf(10, 3)).toEqual([
      [0, 1],
      [2, 3, 4],
      [5, 6, 7],
      [8, 9],
    ]);
    expect(batchesOf(1, 3)).toEqual([[0]]);
    expect(batchesOf(0, 3)).toEqual([]);
    expect(batchesOf(5, 1)).toEqual([[0, 1], [2], [3], [4]]);
    // Held to 1-6.
    expect(batchesOf(9, 40)).toEqual([[0, 1], [2, 3, 4, 5, 6, 7], [8]]);
    expect(batchesOf(4, 0)).toEqual([[0, 1], [2], [3]]);
  });
});

describe("each role's model and effort (the .pptx path's calls unchanged)", () => {
  it("without opts a call is the .pptx maker's: the job's slides model, low effort on an OpenAI model only", async () => {
    const h = host([{}]);
    await tallyOf(h, "deepseek-v4-pro").ask([], 1000);
    expect(h.asked[0]).toMatchObject({ model: "deepseek-v4-pro", maxTokens: 1000 });
    expect(h.asked[0]!.effort).toBeUndefined();
    await tallyOf(h, "gpt-6.1-sol").ask([], 1000);
    expect(h.asked[1]).toMatchObject({ model: "gpt-6.1-sol", effort: "low", maxTokens: 4000 });
  });

  it("with opts a call runs on its role's model at its effort, any lab, with room for the thinking", async () => {
    const h = host([{}]);
    const t = tallyOf(h, "deepseek-v4-pro");
    t.start("write");
    await t.ask([], 1000, { model: "glm-5.3-flash", effort: "high" });
    expect(h.asked[0]).toMatchObject({ model: "glm-5.3-flash", effort: "high", maxTokens: 4000 });
    t.end();
    // The trace names the model the step's calls asked for.
    expect(t.timings[0]!.model).toBe("glm-5.3-flash");
  });
});

describe("step D's entry point and the stored plan", () => {
  const rows: Row[] = ROWS.map((r) => ({
    title: r.title,
    settled: r.title,
    sources: [...r.sources],
  }));
  const plan = checkPlan(goodPlan(), ROWS, FACTS).plan;

  it("fixPage asks the fixer's model, reading the page's messages, its current JSON and the issues", async () => {
    const env = {
      label: "Returns",
      title: "Utilisation passed break-even",
      html: `<p>Utilisation reached {${ref("A2")}}.</p>`,
    };
    const h = host([env]);
    const ctx: DeckContext = {
      tally: tallyOf(h),
      facts: FACTS,
      reader: null,
      rows,
      plan,
      palette: paletteOf("classic"),
      signal: new AbortController().signal,
      write: { model: "gpt-6.1-sol", effort: "high" },
      fix: { model: "claude-sonnet-5.5" as never, effort: "medium" },
    };
    const written = [{ title: "The network grew", html: "<p>Grew.</p>" }, null];
    const out = await fixPage(ctx, 1, env, ["The chart is cramped"], written);
    expect(out!.slide.refs).toEqual([ref("A2")]);
    expect(h.asked[0]).toMatchObject({ model: "claude-sonnet-5.5", effort: "medium" });
    const msgs = h.asked[0]!.messages as { role: string; content: string }[];
    expect(msgs.at(-1)!.content).toContain("- The chart is cramped");
    expect(msgs.at(-2)).toEqual({ role: "assistant", content: JSON.stringify(env) });
    // An earlier slide is one line (fact-library, CTO answer 2): its title, its example, the figure it leads with.
    expect(msgs[1]!.content).toMatch(
      /--- Slide 2: The network grew \| adapts .* \| leads with no figure/
    );
    expect(msgs[1]!.content).not.toContain("<p>Grew.</p>");
    expect(msgs[1]!.content).toContain("YOUR EXAMPLE: example-hero-exhibit");
  });

  it("a page's messages name its own plan row", () => {
    const [, user] = pageMessages(FACTS, null, rows, 0, plan, [null, null]);
    expect(String(user!.content)).toContain(
      `Its plan: job: Show growth | claim: The network grew {${ref("A1")}} in 2024`
    );
  });

  it("the plan is stored with the deck and read back; a deck from before plans reads without one", () => {
    const deck = {
      kind: "simpleslides",
      v: 1,
      theme: "classic",
      title: "T",
      css: "",
      slides: [],
      plan,
    };
    expect(readSimpleDeck(JSON.parse(JSON.stringify(deck)))!.plan).toEqual(plan);
    const { plan: _p, ...old } = deck;
    void _p;
    expect(readSimpleDeck(old)!.plan).toBeUndefined();
  });
});

describe("money", () => {
  it("the derived cost of a 10-slide deck on Sol at high effort, with no cache, the look and its fixes included, sits under the Bench caps ($2 casual, $3 serious)", () => {
    const usd = derivedSimpleSlidesUsd(10, "casual");
    expect(usd).toBeGreaterThan(1.5);
    expect(usd).toBeLessThan(2.0);
    const serious = derivedSimpleSlidesUsd(10, "serious");
    expect(serious).toBeGreaterThan(usd);
    expect(serious).toBeLessThan(3.0);
    expect(derivedSimpleSlidesUsd(20, "casual")).toBeGreaterThan(2 * usd);
  });
});

describe("Wave 1: every plan row carries a slide type, and may name a chart kind", () => {
  const typed = (over: Record<string, unknown>[]) => {
    const p = goodPlan();
    p.rows.forEach((r, i) => Object.assign(r, over[i] ?? {}));
    return p;
  };

  it("keeps the planner's type and chart, as the planner may write them (any case, dashes or spaces)", () => {
    const r = checkPlan(
      typed([
        { type: "Key figures", chart: "none" },
        { type: "hero", chart: "Bar-ranked" },
      ]),
      ROWS,
      FACTS
    );
    expect(r.problems).toEqual([]);
    expect(r.plan.rows.map((x) => [x.type, x.chart])).toEqual([
      ["key_figures", undefined],
      ["hero", "bar_ranked"],
    ]);
  });

  it("a row that names no type takes its example's; a row with neither is a chart when it draws one, else code's", () => {
    const r = checkPlan(typed([{}, { chart: "line" }]), ROWS, FACTS);
    expect(r.problems).toEqual([]);
    expect(r.plan.rows.map((x) => x.type)).toEqual(["key_figures", "hero"]);
    const none = checkPlan(
      typed([{ example: "example-nope-not-here", chart: "column" }]),
      ROWS,
      FACTS,
      []
    );
    expect(none.plan.rows[0]!.type).toBe("chart");
  });

  it("sends back a type or a chart kind code does not know, and the cover's type, each with its line; after the retry the plan is kept, never the deck lost", () => {
    const r = checkPlan(
      typed([
        { type: "infographic", chart: "pie" },
        { type: "cover", chart: "column" },
      ]),
      ROWS,
      FACTS
    );
    expect(r.problems).toEqual([
      'Row 1: "pie" is not a chart the slides draw: use one of column, bar_ranked, stacked, line, donut, waterfall, scatter, area, combo, or "none"',
      'Row 1: "infographic" is not a slide type: use one of section, summary, statement, hero, key_figures, chart, comparison_table, two_column, process, pillars, sources',
      'Row 2: "cover" is not a slide type: use one of section, summary, statement, hero, key_figures, chart, comparison_table, two_column, process, pillars, sources',
    ]);
    expect(r.plan.rows[0]!.chart).toBeUndefined();
    // Kept as code may keep it: the unknown kind dropped, each type its example's.
    expect(r.accepted?.plan.rows.map((x) => [x.type, x.chart])).toEqual([
      ["key_figures", undefined],
      ["hero", "column"],
    ]);
    expect(r.accepted?.flags).toEqual(r.problems);
    // Each is a soft flag (review of #1381): a first plan with only these is the one kept if the retry is worse.
    expect(r.soft).toEqual(r.problems);
  });

  it.each([
    ["an unknown chart kind", { chart: "pie" }],
    ["an unknown type", { type: "hero number" }],
  ])(
    "%s on the first answer, a hard fault on the retry: the first plan is kept, never the deck lost",
    async (_why, over) => {
      const first = typed([over]);
      const h = host([first, { ...goodPlan(), rows: goodPlan().rows.slice(1) }]);
      const warned: string[] = [];
      const plan = await planDeck(tallyOf(h), {
        facts: FACTS,
        reader: null,
        thesis: null,
        rows: ROWS,
        model: "gpt-6.1-sol",
        log: { warn: (_o, msg) => warned.push(msg) },
      });
      expect(h.asked).toHaveLength(2);
      expect(warned).toEqual(["simpleslides.plan.soft_flag_kept_first"]);
      // The unknown word dropped: no kind, the type its example's.
      expect(plan.rows.map((x) => [x.type, x.chart])).toEqual([
        ["key_figures", undefined],
        ["hero", undefined],
      ]);
      expect(plan.rows[0]!.claim).toBe(first.rows[0]!.claim);
    }
  );

  it("a chart word on a long deck's own page is not read, and is never a problem", () => {
    const rows: PlanInputRow[] = [{ ...ROWS[0]!, extra: { kind: "summary" } }, ROWS[1]!];
    const r = checkPlan(typed([{ chart: "Pie" }]), rows, FACTS);
    expect(r.problems).toEqual([]);
    expect(r.plan.rows[0]).toMatchObject({ type: "summary" });
    expect(r.plan.rows[0]!.chart).toBeUndefined();
    // A kind code knows is not read either (review of #1381): the opener's and summary's writers are told no kind.
    const both: PlanInputRow[] = [
      { ...ROWS[0]!, extra: { kind: "opener", section: "Growth", count: 1, from: 3, to: 3 } },
      { ...ROWS[1]!, extra: { kind: "summary" } },
    ];
    const valid = checkPlan(typed([{ chart: "column" }, { chart: "donut" }]), both, FACTS);
    expect(valid.problems).toEqual([]);
    expect(valid.plan.rows.map((x) => [x.type, x.chart])).toEqual([
      ["section", undefined],
      ["summary", undefined],
    ]);
    const rowsOf: Row[] = both.map((x) => ({
      title: x.title,
      settled: x.title,
      sources: [...x.sources],
      extra: x.extra,
    }));
    for (const i of [0, 1])
      expect(
        String(pageMessages(FACTS, null, rowsOf, i, valid.plan, [null, null])[1]!.content)
      ).not.toContain("ITS CHART:");
  });

  it("a long deck's opener and summary take code's type, whatever the planner names", () => {
    const rows: PlanInputRow[] = [
      { ...ROWS[0]!, extra: { kind: "opener", section: "Growth", count: 1, from: 3, to: 3 } },
      { ...ROWS[1]!, extra: { kind: "summary" } },
    ];
    const r = checkPlan(typed([{ type: "chart" }, { type: "nonsense" }]), rows, FACTS);
    expect(r.problems).toEqual([]);
    expect(r.plan.rows.map((x) => x.type)).toEqual(["section", "summary"]);
  });

  it("the planner reads the types and the chart kinds, and each example's type in the catalogue", () => {
    const [sys, user] = planMessages(FACTS, null, null, ROWS);
    const s = String(sys!.content);
    for (const t of [
      "section",
      "summary",
      "statement",
      "hero",
      "key_figures",
      "chart",
      "comparison_table",
      "two_column",
      "process",
      "pillars",
      "sources",
    ])
      expect(s).toContain(`${t} (`);
    expect(s).toContain("column, bar_ranked, stacked, line, donut, waterfall");
    expect(s).toContain('"type": string, "chart": string}]}');
    const u = String(user!.content);
    for (const [name, type] of [
      ["statement", "statement"],
      ["hero-number", "hero"],
      ["two-column", "two_column"],
      ["section-divider", "section"],
    ])
      expect(u).toContain(`- example-${name} (type ${type}): `);
  });

  it("the writer is told the chart kind its row names, and only then", () => {
    const rows: Row[] = ROWS.map((r) => ({
      title: r.title,
      settled: r.title,
      sources: [...r.sources],
    }));
    const plan = checkPlan(typed([{ chart: "column" }, {}]), ROWS, FACTS).plan;
    const text = (i: number) =>
      String(pageMessages(FACTS, null, rows, i, plan, [null, null])[1]!.content);
    expect(text(0)).toContain(
      'ITS CHART: the plan draws its exhibit as a column chart. Draw it as that kind ("type": "column"), and no other kind of chart.'
    );
    expect(text(1)).not.toContain("ITS CHART:");
    // A page changed by asking (not fresh) follows the ask, which may name another kind (review of #1381).
    const changed = pageMessages(FACTS, null, rows, 0, plan, [null, null], null, null, false);
    expect(String(changed[1]!.content)).not.toContain("ITS CHART:");
  });

  it("the writer of a pillars or process page is told its items take icons, and only then (fix-walk-1205)", () => {
    const rows: Row[] = ROWS.map((r) => ({
      title: r.title,
      settled: r.title,
      sources: [...r.sources],
    }));
    const told = (type: string, fresh = true) => {
      const plan = checkPlan(typed([{ type }, { type: "chart" }]), ROWS, FACTS).plan;
      return String(
        pageMessages(FACTS, null, rows, 0, plan, [null, null], null, null, fresh)[1]!.content
      );
    };
    for (const type of ["pillars", "process"])
      expect(told(type)).toContain(
        `ITS ICONS: this is a ${type} slide, so its pillars or steps are a set that takes icons:`
      );
    // Not summary (review-1392): no summary example draws its points as cards or list items.
    for (const type of ["summary", "chart", "comparison_table", "key_figures", "hero"])
      expect(told(type)).not.toContain("ITS ICONS:");
    // A page changed by asking keeps its type, so it is told too, and the line yields to the ask.
    expect(told("pillars", false)).toContain(
      "ITS ICONS: this is a pillars slide, so its pillars or steps are a set that takes icons, unless the change asks otherwise:"
    );
    expect(told("pillars")).not.toContain("unless the change asks otherwise");
  });

  it("step D's fixer is told the kind on a page written fresh, never on a page changed by asking", async () => {
    const rows: Row[] = ROWS.map((r) => ({
      title: r.title,
      settled: r.title,
      sources: [...r.sources],
    }));
    const plan = checkPlan(typed([{}, { chart: "line" }]), ROWS, FACTS).plan;
    const env = { label: "Returns", title: "Utilisation passed break-even", html: "<p>Up.</p>" };
    const told = async (asked?: ReadonlySet<number>) => {
      const h = host([env]);
      const ctx: DeckContext = {
        tally: tallyOf(h),
        facts: FACTS,
        reader: null,
        rows,
        plan,
        palette: paletteOf("classic"),
        signal: new AbortController().signal,
        write: { model: "gpt-6.1-sol", effort: "high" },
        fix: { model: "gpt-6.1-sol", effort: "high" },
        ...(asked ? { asked } : {}),
      };
      await fixPage(ctx, 1, env, ["The chart is cramped"], [null, null]);
      return (h.asked[0]!.messages as { content: string }[]).some((m) =>
        String(m.content).includes("ITS CHART:")
      );
    };
    expect(await told()).toBe(true);
    expect(await told(new Set([1]))).toBe(false);
  });

  // fix-charter-charts A: code's check of the kind itself (assemble.ts chartMiss) is in chart-kind-check.test.ts.
});
