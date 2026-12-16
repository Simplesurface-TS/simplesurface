/**
 * G2 round 3 (18 Nov Bench-only demo, deck 23fae8ec): the plan's pieces enforced, the writer reading only its piece's
 * examples, a word refused in a figure slot, a range drawn as a range, and the label row's marker never cut mid-phrase.
 */
import { describe, expect, it } from "vitest";
import { slidesKey, type SimplePlan } from "@simplesurface/shared";
import type { Resolved } from "@simplesurface/shared/design";
import "../../moe-content/all-sites.js";
import { EMPTY_SNAPSHOT, dynamicDefaultsMap, withContentScope } from "../../moe-content/store.js";
import { readFacts, type Facts } from "../../slide-maker/facts.js";
import { paletteOf } from "../../slide-maker/theme.js";
import { resolveDeckType, withDeckType } from "../bench/catalogue.js";
import type { CallResult } from "../../moe-next/llm.js";
import { Tally } from "../../slide-maker/make.js";
import { checkPlan, PlanRefused, planDeck, requiredSections, type PlanInputRow } from "../plan.js";
import { deckMarker, pageMessages, writerExamples, type Row } from "../make.js";
import { assemblePage } from "../assemble.js";
import { barRowsIn, barRowsSvg, rangeOf } from "../bars.js";

const FACTS = readFacts({
  title: "Heat pumps",
  sources: [{ id: "A1", title: "Survey", text: "Sales rose 12% in 2024 and 9% in 2023." }],
  citations: [],
} as never);
const rowsOf = (n: number): PlanInputRow[] =>
  Array.from({ length: n }, (_, i) => ({ title: `Row ${i + 1}`, sources: ["A1"] }));

/** The Market assessment seed, offered (its sections and required_from are the study's). */
const market = {
  ...(dynamicDefaultsMap().get(slidesKey("deck", "market-assessment")) as object),
  draft: false,
};
function asMarket<T>(fn: () => T): T {
  return withContentScope(
    {
      snap: EMPTY_SNAPSHOT,
      drafts: new Map([[slidesKey("deck", "market-assessment"), market]]),
      draftOf: "test",
    },
    () => withDeckType(resolveDeckType("market-assessment"), fn)
  );
}
const row = (n: number, more: Record<string, unknown>) => ({
  row: n,
  job: "j",
  claim: `Claim ${n}`,
  refs: [],
  exhibit: "x",
  ...more,
});
/** Rows 2..5 that meet the type's other required sections (bluf, market-size, landscape, implications). */
const REST = [
  row(2, { section: "market-size", piece: "hero", example: "example-hero-exhibit" }),
  row(3, { section: "landscape", piece: "bars", example: "example-chart-side-claims" }),
  row(4, { section: "implications", piece: "cards", example: "example-cards-accent" }),
  row(5, { section: "drivers", piece: "findings", example: "example-numbered-findings" }),
];

describe("round 3: sections and pieces enforced at the plan", () => {
  it("a passing plan of the type passes", () => {
    asMarket(() => {
      const r = checkPlan(
        { rows: [row(1, { section: "bluf", piece: "statement", example: "none" }), ...REST] },
        rowsOf(5),
        FACTS
      );
      expect(r.problems).toEqual([]);
      expect(r.plan.rows[0]).toMatchObject({ example: "", pieces: { main: "statement" } });
    });
  });

  it("a row naming a piece its section does not allow fails the plan check", () => {
    asMarket(() => {
      const r = checkPlan(
        {
          rows: [
            row(1, { section: "bluf", piece: "statement", example: "none" }),
            row(2, { section: "market-size", piece: "hero", example: "example-hero-exhibit" }),
            // The demo's slide 3: the landscape section with a scorecard.
            row(3, {
              section: "landscape",
              piece: "scorecard",
              example: "example-scorecard-chips",
            }),
            ...REST.slice(2),
          ],
        },
        rowsOf(5),
        FACTS
      );
      expect(r.problems.join(" ")).toMatch(/Row 3: "scorecard" is not a piece section landscape/);
    });
  });

  it("a row whose example shows another piece than the one it names fails (the demo's table and statement)", () => {
    asMarket(() => {
      const plan = (first: Record<string, unknown>, third: Record<string, unknown>) =>
        checkPlan(
          { rows: [row(1, first), REST[0], row(3, third), ...REST.slice(2)] },
          rowsOf(5),
          FACTS
        ).problems;
      // A table (no example shows one) borrowing the scorecard example.
      const table = plan(
        { section: "bluf", piece: "statement", example: "none" },
        { section: "landscape", piece: "table", example: "example-scorecard-chips" }
      );
      expect(table.join(" ")).toMatch(/Row 3: no example shows the piece table/);
      // A statement borrowing another piece's example (in the demo, the dark turn's stat rows). Wave 1: the statement
      // has its own example now, so the line names it.
      const statement = plan(
        { section: "bluf", piece: "statement", example: "example-cards-accent" },
        { section: "landscape", piece: "table", example: "none" }
      );
      expect(statement.join(" ")).toMatch(
        /Row 1: the example "example-cards-accent" shows the piece cards, not statement: adapt one of example-statement/
      );
      // Bars adapting the ledger: told which examples show bars.
      const bars = plan(
        { section: "bluf", piece: "statement", example: "none" },
        { section: "landscape", piece: "bars", example: "example-ledger" }
      );
      expect(bars.join(" ")).toMatch(
        /Row 3: the example "example-ledger" shows the piece ledger, not bars: adapt one of example-chart-side-claims/
      );
    });
  });

  it("a section the type requires at the deck's length must serve a row (the demo's unused market size)", () => {
    asMarket(() => {
      const deck = resolveDeckType("market-assessment")!;
      expect(requiredSections(deck, 5).map((s) => s.join("|"))).toEqual([
        "bluf",
        "market-size",
        "drivers",
        "landscape",
        "implications",
      ]);
      // At 2 content slides only bluf and market-size are due.
      expect(requiredSections(deck, 2)).toEqual([["bluf"], ["market-size"]]);
      // The demo: the size slide filed as the bottom line, market size never used.
      const r = checkPlan(
        {
          rows: [
            row(1, { section: "bluf", piece: "hero", example: "none" }),
            row(2, { section: "landscape", piece: "table", example: "none" }),
            ...REST.slice(1),
          ],
        },
        rowsOf(5),
        FACTS
      );
      expect(r.problems.join(" ")).toMatch(/must have a slide for market-size/);
    });
  });

  it("the Board paper's plans are not checked for sections (its sections are code's guess from the example)", () => {
    withDeckType(resolveDeckType("board-paper"), () => {
      const r = checkPlan({ rows: [row(1, { example: "example-dark-turn" })] }, rowsOf(1), FACTS);
      expect(r.problems).toEqual([]);
    });
  });
});

/** A fake host: answers each call with the next of `replies` (or the last), and records the call. No paid call. */
function host(replies: unknown[]) {
  const asked: { messages: { role: string; content: string }[] }[] = [];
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
/** planDeck on the Market assessment, with a log that records each warning. */
function planMarket(replies: unknown[], n = 5) {
  const h = host(replies);
  const warned: { fields: Record<string, unknown>; msg: string }[] = [];
  const run = asMarket(() =>
    planDeck(new Tally({ model: h.model, signal: new AbortController().signal }), {
      facts: FACTS,
      reader: null,
      thesis: null,
      rows: rowsOf(n),
      model: "gpt-6.1-sol",
      log: { warn: (fields, msg) => void warned.push({ fields, msg }) },
    })
  );
  return { h, warned, run };
}
const BLUF = row(1, { section: "bluf", piece: "statement", example: "none" });
const LANDSCAPE = row(3, {
  section: "landscape",
  piece: "bars",
  example: "example-chart-side-claims",
});

describe("27 Nov: a storyline rule flags after the retry, never sinks the deck", () => {
  it("a plan still lacking bluf after the retry is kept as planned, and the gap is logged", async () => {
    // Live 27 Nov: "must have a slide for bluf" twice, and six Market assessment decks lost.
    const noBluf = {
      rows: [
        row(1, { section: "drivers", piece: "findings", example: "example-numbered-findings" }),
        REST[0],
        LANDSCAPE,
        REST[2],
        REST[3],
      ],
    };
    const { h, warned, run } = planMarket([noBluf]);
    const plan = await run;
    // The same two calls as today, the second with the same fix message; no third.
    expect(h.asked).toHaveLength(2);
    const fix = h.asked[1]!.messages.at(-1)!.content;
    expect(fix).toContain("Code checked the plan and it does not pass");
    expect(fix).toMatch(/must have a slide for bluf/);
    // Kept as planned: no row invented, every row's section and piece the planner's own.
    expect(plan.rows).toHaveLength(5);
    expect(plan.rows.map((r) => r.section)).toEqual([
      "drivers",
      "market-size",
      "landscape",
      "implications",
      "drivers",
    ]);
    expect(warned).toEqual([
      {
        msg: "simpleslides.plan.storyline_flag",
        fields: {
          problems: [
            "The deck has 5 content slides, so it must have a slide for bluf: give one of the rows to it",
          ],
        },
      },
    ]);
  });

  it("a row with a piece its section refuses falls back to its example's section and piece (the live table)", async () => {
    const planned = (third: Record<string, unknown>) => ({
      rows: [BLUF, REST[0], row(3, third), REST[2], REST[3]],
    });
    // The section refuses the example's piece: the row takes the example's own section and piece, as code does for a
    // deck type that does not show its sections; the landscape it no longer serves is flagged, never invented.
    const scorecard = planMarket([
      planned({ section: "landscape", piece: "scorecard", example: "example-scorecard-chips" }),
    ]);
    const s = (await scorecard.run).rows[2]!;
    expect(s).toMatchObject({
      example: "example-scorecard-chips",
      section: "performance",
      pieces: { main: "scorecard", companions: [] },
    });
    expect(scorecard.warned[0]!.fields.problems).toEqual([
      'Row 3: "scorecard" is not a piece section landscape may use: use one of the pieces it lists',
      "The deck has 5 content slides, so it must have a slide for landscape: give one of the rows to it",
    ]);
    // Live: "table" is not a piece economics may use, its example none: an example of a piece the section allows.
    const table = planMarket([planned({ section: "landscape", piece: "table", example: "none" })]);
    const bad = planMarket([planned({ section: "landscape", piece: "zzz", example: "none" })]);
    expect((await bad.run).rows[2]).toMatchObject({
      example: "example-chart-side-claims",
      section: "landscape",
      pieces: { main: "bars", companions: ["notes"] },
      layout: "main-side",
      // Wave 1: the type the row took from no example follows the fallback's.
      type: "chart",
    });
    // (a table with no example is a piece landscape allows: that plan passes, as before)
    expect((await table.run).rows[2]).toMatchObject({ example: "", pieces: { main: "table" } });
    expect(table.h.asked).toHaveLength(1);
    expect(table.warned).toEqual([]);
  });

  it("a borrowed example: an example of the row's own piece, else the example's own piece", async () => {
    const planned = (third: Record<string, unknown>) => ({
      rows: [BLUF, REST[0], row(3, third), REST[2], REST[3]],
    });
    // Bars adapting the ledger: the bars example, the row's section and piece kept.
    const bars = await planMarket([
      planned({ section: "landscape", piece: "bars", example: "example-ledger" }),
    ]).run;
    expect(bars.rows[2]).toMatchObject({
      example: "example-chart-side-claims",
      section: "landscape",
      pieces: { main: "bars", companions: ["notes"] },
    });
    // A table (no example shows one) borrowing the scorecard example: the scorecard it shows.
    const table = await planMarket([
      planned({ section: "landscape", piece: "table", example: "example-scorecard-chips" }),
    ]).run;
    expect(table.rows[2]).toMatchObject({
      example: "example-scorecard-chips",
      pieces: { main: "scorecard" },
    });
    // The writer then reads that example, and only it: nothing at the writer refuses a fallen-back row.
    asMarket(() => {
      for (const r of [bars.rows[2]!, table.rows[2]!]) {
        const w = writerExamples(r);
        expect(w.piece?.id).toBe(r.pieces!.main);
        expect(w.examples.map((e) => e.name)).toEqual([r.example]);
      }
    });
  });

  it("a storyline problem on the first call still goes back once; the second plan is the one used", async () => {
    const noBluf = { rows: [row(1, { ...REST[3], row: 1 }), REST[0], LANDSCAPE, REST[2], REST[3]] };
    const good = { rows: [BLUF, REST[0], LANDSCAPE, REST[2], REST[3]] };
    const { h, warned, run } = planMarket([noBluf, good]);
    const plan = await run;
    expect(h.asked).toHaveLength(2);
    expect(plan.rows[0]!.section).toBe("bluf");
    expect(warned).toEqual([]);
  });

  it("a hard problem still refuses, with or without storyline ones (a bad ref, a row short, a row no example serves)", async () => {
    const lacking = (first: Record<string, unknown>) => ({
      rows: [row(1, first), REST[0], LANDSCAPE, REST[2], REST[3]],
    });
    for (const bad of [
      // A ref of no source, beside a missing bluf.
      lacking({ ...REST[3], row: 1, refs: ["A9:n1"] }),
      // A row short (the count is the outline's).
      { rows: [BLUF, REST[0], LANDSCAPE, REST[2]] },
      // An unknown example.
      lacking({ section: "bluf", piece: "statement", example: "pie-of-doom" }),
      // A section that is not the type's, with no example: no example can serve it.
      lacking({ section: "nonsense", piece: "statement", example: "none" }),
    ]) {
      const { h, warned, run } = planMarket([bad]);
      await expect(run).rejects.toBeInstanceOf(PlanRefused);
      expect(h.asked).toHaveLength(2);
      expect(warned).toEqual([]);
    }
  });

  it("checkPlan's problems are unchanged; only a plan failing on the storyline alone carries one to keep", () => {
    asMarket(() => {
      const story = checkPlan(
        { rows: [row(1, { ...REST[3], row: 1 }), REST[0], LANDSCAPE, REST[2], REST[3]] },
        rowsOf(5),
        FACTS
      );
      expect(story.problems).toEqual([
        "The deck has 5 content slides, so it must have a slide for bluf: give one of the rows to it",
      ]);
      expect(story.accepted?.plan.rows).toEqual(story.plan.rows);
      const hard = checkPlan(
        {
          rows: [
            row(1, { ...REST[3], row: 1, refs: ["A9:n1"] }),
            REST[0],
            LANDSCAPE,
            REST[2],
            REST[3],
          ],
        },
        rowsOf(5),
        FACTS
      );
      expect(hard.problems).toHaveLength(2);
      expect(hard.accepted).toBeUndefined();
    });
    // A deck type that does not show its sections never has one (the Board paper: as before).
    withDeckType(resolveDeckType("board-paper"), () => {
      const r = checkPlan({ rows: [row(1, { example: "pie-of-doom" })] }, rowsOf(1), FACTS);
      expect(r.problems).toHaveLength(1);
      expect(r.accepted).toBeUndefined();
    });
  });
});

describe("round 3: the writer reads only its piece's examples", () => {
  const ROWS: Row[] = [{ title: "Row 1", settled: "Row 1", sources: ["A1"] }];
  const planWith = (more: Record<string, unknown>): SimplePlan => ({
    v: 1,
    rows: [{ job: "j", claim: "c", refs: [], example: "", exhibit: "x", ...more }],
  });
  const userOf = (plan: SimplePlan) =>
    String(pageMessages(FACTS, null, ROWS, 0, plan, [null])[1]!.content);

  it("a row's own example when it shows the row's piece, and only it", () => {
    asMarket(() => {
      const u = userOf(
        planWith({ example: "example-chart-side-claims", pieces: { main: "bars", companions: [] } })
      );
      expect(u).toContain("ITS PIECE: Ranked bars");
      expect(u.match(/YOUR EXAMPLE: /g)).toHaveLength(1);
      expect(u).toContain("YOUR EXAMPLE: example-chart-side-claims");
    });
  });

  it("an example of another piece is never read: the piece's own examples, or none and the piece itself", () => {
    asMarket(() => {
      // The demo's slide 3: a table row that named the scorecard example.
      const table = userOf(
        planWith({ example: "example-scorecard-chips", pieces: { main: "table", companions: [] } })
      );
      expect(table).not.toContain("YOUR EXAMPLE");
      expect(table).not.toContain("example-scorecard-chips.");
      expect(table).toContain("ITS PIECE: Data table (table)");
      expect(table).toContain(
        "No example shows this piece: compose it from the house kit (its class: ss-table)"
      );
      // The demo's slide 6: a statement row that named the dark turn.
      const statement = userOf(
        planWith({ example: "example-dark-turn", pieces: { main: "statement", companions: [] } })
      );
      expect(statement).not.toContain("YOUR EXAMPLE: example-dark-turn");
      // A bars row that named the ledger: given the bars example instead.
      const bars = writerExamples({
        job: "j",
        claim: "c",
        refs: [],
        exhibit: "x",
        example: "example-ledger",
        pieces: { main: "bars", companions: [] },
      });
      expect(bars.examples.map((e) => e.name)).toEqual(["example-chart-side-claims"]);
    });
  });

  it("the Board paper reads its row's example as before (no piece line)", () => {
    withDeckType(resolveDeckType("board-paper"), () => {
      const u = userOf(
        planWith({ example: "example-dark-turn", pieces: { main: "stat-rows", companions: [] } })
      );
      expect(u).toContain("YOUR EXAMPLE: example-dark-turn");
      expect(u).not.toContain("ITS PIECE");
    });
  });
});

describe("round 3: a word in a figure slot is refused", () => {
  const f = (): Facts =>
    readFacts({
      title: "Heat pumps",
      sources: [
        { id: "A1", title: "Survey", text: "Installed stock reached 24 million units in 2024." },
      ],
    });
  const page = (html: string) =>
    assemblePage(
      { title: "Stock is high", label: "Turn", html },
      { facts: f(), palette: paletteOf("classic"), rowTitle: "Stock", sources: ["A1"] }
    );

  it('"Stock" and "Risk" as stat-row values go back to the writer; a figure does not', () => {
    const words = page(
      `<div class="ss-row"><div class="ss-hero-value">Stock</div><p class="ss-lede">Installed stock is high.</p></div>` +
        `<div class="ss-row"><div class="ss-tile-value">Risk</div><p class="ss-lede">Inventory is a risk.</p></div>`
    );
    const found = words.failures.filter((x) => /a value at display size is a figure/.test(x.text));
    expect(found.map((x) => x.text.split('"')[1])).toEqual(["Stock", "Risk"]);
    expect(found.every((x) => x.soft === "check")).toBe(true);
    const ref = [...f().figures.values()].find((x) => x.written.includes("24"))!.key;
    const figure = page(
      `<div class="ss-row"><div class="ss-hero-value">{${ref}}</div><p class="ss-lede">Installed stock in 2024.</p></div>`
    );
    expect(figure.failures.some((x) => /a value at display size is a figure/.test(x.text))).toBe(
      false
    );
  });
});

describe("round 3: a range is drawn as a range", () => {
  const value = (text: string, v: number, range = false): Resolved =>
    ({
      kind: "ref",
      text,
      value: v,
      measure: { currency: null, percent: false, scale: "million", unit: null },
      period: null,
      check: false,
      rate: false,
      decimals: 0,
      ...(range ? { range: true } : {}),
      key: null,
      refs: [],
      prefix: "",
      suffix: "",
    }) as unknown as Resolved;

  it("BDR Thermea's 300–400 million spans past Panasonic's 320 million, not short of it", () => {
    const bdr = value("300–400 million", 300e6, true);
    expect(rangeOf(bdr)).toEqual({ lo: 300e6, hi: 400e6 });
    expect(rangeOf(value("320 million", 320e6))).toBeNull();
    const svg = barRowsSvg(
      barRowsIn(
        {
          title: "Planned capacity",
          items: [
            { label: "Daikin", value: value("500 million", 500e6) },
            { label: "BDR Thermea", value: bdr },
            { label: "Panasonic", value: value("320 million", 320e6) },
          ],
        },
        () => ""
      ),
      { w: 900, h: 300 }
    );
    // Each bar's fill rects after its track: [track, bar, (range span, range mark)].
    const rects = [...svg.matchAll(/<rect ([^>]*)\/>/g)].map((m) => ({
      x: Number(/(?:^| )x="([\d.]+)"/.exec(m[1]!)![1]),
      w: Number(/width="([\d.]+)"/.exec(m[1]!)![1]),
      range: m[1]!.includes("ss-range"),
    }));
    const barX = rects[0]!.x;
    const end = (r: { x: number; w: number }) => r.x + r.w - barX;
    // Daikin: track, bar. BDR: track, bar, span, mark. Panasonic: track, bar.
    const daikin = end(rects[1]!);
    const bdrLo = end(rects[3]!);
    const bdrHi = end(rects[4]!);
    const panasonic = end(rects[7]!);
    expect(rects[4]!.range).toBe(true);
    expect(bdrLo).toBeLessThan(panasonic);
    expect(bdrHi).toBeGreaterThan(panasonic);
    expect(bdrHi).toBeCloseTo(daikin * 0.8, 0);
  });

  it("a range whose ends cannot be read is never drawn as one bar", () => {
    expect(rangeOf(value("about 300 million", 300e6, true))).toBe(false);
  });
});

describe("round 3: the label row's marker is never cut mid-phrase", () => {
  it("keeps the deck's title whole when it fits half the row", () => {
    expect(deckMarker("European residential heat pump market 2025–2030")).toBe(
      "European residential heat pump market"
    );
    expect(deckMarker("Top 10 battery makers 2025")).toBe("Top battery makers");
  });

  it("cuts a long title where a phrase ends, never inside one", () => {
    const m = deckMarker(
      "European residential heat pump market sizing and competitive landscape for manufacturers, installers and policy makers across the continent"
    );
    expect(m).toBe("European residential heat pump market sizing");
  });
});
