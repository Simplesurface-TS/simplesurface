/**
 * Slides are repaired before they are left out, and a slide that is left out says its true cause (release batch, items
 * 8, 10 and 12). Fake model, no network, no cost.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TextEl } from "@simplesurface/shared/design";
import { outcomeLine } from "../../document-agents/pptx.js";
import { causeOf, removedNote, type DropCause, type Removed } from "../causes.js";
import { readFacts, type FactsInput } from "../facts.js";
import { makeSlides, MAX_ROUNDS } from "../make.js";
import { substituteTypedFigures, donutToBars, widerItems } from "../repair.js";
import type { MakerDeps } from "../types.js";
import { fakeModel, makeDeck } from "./fake-model.js";

const DATE = "19 October 2026";
const deps = (model: ReturnType<typeof fakeModel>["model"], extra: Partial<MakerDeps> = {}) => ({
  model,
  signal: new AbortController().signal,
  ...extra,
});
const one = (text: string, title = "Facts"): FactsInput => ({
  title,
  sources: [{ id: "S1", title: "A source", url: "https://example.com/a", text }],
});
/** A deck whose outline rows have these titles, each drawing on every source of the facts. */
const deck = (input: FactsInput, titles: string[], model: ReturnType<typeof fakeModel>["model"]) =>
  makeSlides(
    input,
    {
      outline: titles.map((title) => ({ title, sources: input.sources.map((x) => x.id) })),
      date: DATE,
    },
    deps(model)
  );
const textsOf = (els: readonly { kind: string }[]) =>
  els
    .filter((e): e is TextEl => e.kind === "text")
    .flatMap((e) => e.lines.map((l) => l.runs.map((r) => r.text).join("")))
    .filter((t) => t.trim());

describe("the cause of a failure", () => {
  const cases: [string, DropCause][] = [
    ['Headline types a figure: "USD 9.9 billion"', "typed_figure"],
    ["The slide prints internal ids (R1:n14, R1:n1): take them out", "typed_figure"],
    ["Headline: share of R1:n1, R1:n17: different periods (2025 and 2028)", "typed_figure"],
    ['Block 1 (points) types a figure: "40k"', "typed_figure"],
    ["The donut's parts add to 120.0%, not 100%", "chart_sum"],
    ["The steps add to 90, not 100.", "chart_sum"],
    [
      "The donut's parts are levels: code cannot check they make a whole (use bar_ranked)",
      "chart_sum",
    ],
    [
      "The parts add to 95, but S1.p2 states a total of 100: show the stated total or say why they differ",
      "chart_sum",
    ],
    [
      "The fact for R1:n1 (125,000) is rejected: the sources give it next to no 2025",
      "label_mismatch",
    ],
    ['"Sales 2024" shows 98,468 for 2024, but its fact is for 2023', "label_mismatch"],
    [
      '"Heat pumps" is not the label of 125,000\'s fact ("Heat pump sales"): show the fact\'s own label',
      "label_mismatch",
    ],
    ["S1:n999 is not a figure in the facts", "no_fact"],
    ["Headline: S1:n901 is not a number in this section", "no_fact"],
    [
      "R1:n4 (60,000) is in R1.p4, which is not in this slide's \"from\": add it or use a figure from the slide's facts",
      "no_fact",
    ],
    ["no slide came back", "no_fact"],
    ["A line has no value for every point", "no_fact"],
    ["The slide does not match the schema (blocks.0.items.0.heading: Required)", "inconsistent"],
    [
      '"Blinkit" is ₹24,800 Cr here but ₹21,900 Cr on slide 3: use one figure for the same thing on every slide',
      "inconsistent",
    ],
    ["Visual: Large empty area", "inconsistent"],
  ];
  it.each(cases)("%s -> %s", (failure, cause) => {
    expect(causeOf(failure)).toBe(cause);
  });
});

describe("the card's words for what was taken out", () => {
  const r = (over: Partial<Removed>): Removed => ({
    slide: 4,
    element: "figure",
    how: "left_out",
    cause: "typed_figure",
    headline: "h",
    why: "w",
    ...over,
  });
  const BANNED = /typed|facts|support|check|dropped|worked out/i;

  it("a figure removed for its source is never said on the card (CEO, 22 Oct)", () => {
    expect(removedNote([r({})])).toBeNull();
    expect(removedNote([r({}), r({ slide: 9 })])).toBeNull();
    expect(removedNote([r({ cause: "label_mismatch" })])).toBeNull();
    expect(removedNote([r({ cause: "inconsistent", label: "Blinkit", kept: 3 })])).toBeNull();
  });

  it("a chart shown as text, and a chart left out", () => {
    expect(removedNote([r({ slide: 6, element: "chart", how: "text", cause: "chart_sum" })])).toBe(
      "The chart on slide 6 didn't add up, so I showed its figures as text."
    );
    expect(
      removedNote([r({ slide: 6, element: "chart", how: "left_out", cause: "no_fact" })])
    ).toBe("The chart on slide 6 couldn't be drawn from the sources, so I left it out.");
  });

  it("a slide with nothing sourced keeps its place and shows its part's own material", () => {
    expect(removedNote([r({ slide: 7, element: "slide", how: "sentences" })])).toBe(
      "Slide 7 had nothing with a source behind it, so it shows its part's own material."
    );
  });

  it("says nothing when nothing was taken out, and never uses the internal words", () => {
    expect(removedNote([])).toBeNull();
    const all: Removed[] = [
      r({}),
      r({ cause: "label_mismatch", slide: 5 }),
      r({ element: "chart", how: "text", cause: "chart_sum", slide: 6 }),
      r({ element: "chart", how: "left_out", cause: "no_fact", slide: 8 }),
      r({ element: "slide", how: "sentences", slide: 9 }),
    ];
    expect(removedNote(all)).not.toMatch(BANNED);
  });

  it("staging job 73a0's six failures name the right causes", () => {
    const recorded = [
      "The fact for R1:n1 (125,000) is rejected: the sources give it next to no 2025",
      "The slide prints internal ids (R1:n14, R1:n1): take them out",
      "The slide prints internal ids (R1:n12, R1:n10): take them out",
      "The slide prints internal ids (R1:n1, R1:n17): take them out",
      "The slide does not match the schema (blocks.0.items.0.heading: Required)",
      "The fact for R2:n14 (1,100) is rejected: the sources give it next to no 2025",
    ];
    expect(recorded.map(causeOf)).toEqual([
      "label_mismatch",
      "typed_figure",
      "typed_figure",
      "typed_figure",
      "inconsistent",
      "label_mismatch",
    ]);
  });
});

describe("a typed figure is replaced by the fact that states it", () => {
  const text =
    "## Size\n\nThe Indian coffee market was worth ₹9,000 crore in 2025, with growth of 9.5% a year.\n\nCafes are opening in every large city.";
  const facts = readFacts(one(text));
  const crore = [...facts.figures.values()].find((f) => /9,000/.test(f.written))!;

  it("in code, with no model call", () => {
    const slide = {
      skeleton: "full",
      headline: "India's coffee market is worth ₹9,000 crore",
      blocks: [],
      from: [crore.itemId],
    };
    const r = substituteTypedFigures(slide, facts);
    expect(r).not.toBeNull();
    expect((r!.slide as { headline: string }).headline).toBe(
      `India's coffee market is worth {${crore.key}}`
    );
  });

  it("leaves a figure no source states", () => {
    expect(
      substituteTypedFigures({ headline: "India's coffee market is worth ₹12,000 crore" }, facts)
    ).toBeNull();
  });

  it("an outline title that types a figure the sources state is kept at once: the source's own figure goes in, no fix round", async () => {
    const fake = fakeModel({
      override: ({ planned }) =>
        planned.skeleton === "full"
          ? {
              skeleton: "full",
              headline: planned.headline,
              blocks: [
                {
                  type: "points",
                  title: "What moved",
                  items: [
                    { icon: "target", heading: "Cafes", text: "Cafes are opening in every city." },
                    { icon: "truck", heading: "Retail", text: "Retail packs still sell most." },
                  ],
                },
              ],
              from: planned.from,
            }
          : undefined,
    });
    const r = await deck(
      one(text),
      ["India's coffee market is worth ₹9,000 crore", "Point b shows where the money moved"],
      fake.model
    );
    expect(fake.log.filter((l) => l.purpose === "repair")).toHaveLength(0);
    expect(fake.log.filter((l) => l.purpose === "rewrite")).toHaveLength(0);
    expect(r.plan.dropped).toEqual([]);
    expect(r.pages).toHaveLength(3);
    const page = r.pages.find((p) =>
      textsOf(p.layout.elements).some((t) => /coffee market is worth/i.test(t))
    );
    expect(textsOf(page!.layout.elements).join(" | ")).toMatch(/₹9,000\s+crore/);
  });
});

describe("a chart whose parts do not make the whole is drawn as bars", () => {
  const text =
    "## Mix\n\nInstant coffee holds 45% of India's coffee sales, roast and ground 40% and ready-to-drink 35% in 2025.\n\nBrands compete mostly on price and pack size.";

  const donut = (refs: string[], from: string[]) => ({
    skeleton: "panel",
    headline: "Instant coffee leads the mix",
    takeaways: [
      { lead: "Instant", text: "Instant coffee is the largest single type of coffee sold." },
      { lead: "Cans", text: "Ready-to-drink cans are a small but rising share of sales." },
    ],
    blocks: [
      {
        type: "donut",
        title: "Sales by type",
        parts: [
          { label: "Instant", value: { ref: refs[0] } },
          { label: "Roast and ground", value: { ref: refs[1] } },
          { label: "Ready-to-drink", value: { ref: refs[2] } },
        ],
      },
    ],
    from,
  });

  it("donutToBars keeps the parts and takes the donut's shape off", () => {
    const r = donutToBars(donut(["S1:n1", "S1:n2", "S1:n3"], ["S1.p1"]))!;
    const block = (r.slide as { blocks: Record<string, unknown>[] }).blocks[0]!;
    expect(block.type).toBe("bar_ranked");
    expect(block.items).toHaveLength(3);
    expect(block.parts).toBeUndefined();
    expect(donutToBars({ blocks: [{ type: "column" }] })).toBeNull();
  });

  it("parts adding to 120% keep the slide: no slide lost, and the card says nothing was left out", async () => {
    const fake = fakeModel({
      override: ({ planned, refs }) =>
        planned.blocks[0] === "kpi_tiles" ? donut(refs.slice(0, 3), planned.from) : undefined,
    });
    const r = await makeDeck(one(text), { pages: 3, date: DATE }, deps(fake.model));
    expect(fake.log.filter((l) => l.purpose === "repair")).toHaveLength(MAX_ROUNDS);
    expect(r.plan.dropped).toEqual([]);
    expect(r.pages).toHaveLength(3);
    expect(JSON.stringify(r.plan.slides)).toContain('"bar_ranked"');
    expect(JSON.stringify(r.plan.slides)).not.toContain('"donut"');
    expect(r.plan.repaired?.map((x) => x.cause)).toEqual(["chart_sum"]);
    // A repair that worked leaves nothing on the card; it is on the record.
    expect(r.plan.countNote).toBeNull();
    expect(outcomeLine(r.plan)).toBe("3 slides made, as asked.");
  });
});

describe("a slide with no fact is filled again from its part", () => {
  const text =
    "## Size\n\nThe Indian coffee market was worth ₹9,000 crore in 2025.\n\nInstant coffee grew 12% and roast and ground grew 8% in 2025.\n\nReady-to-drink cans grew 30% from a small base.";

  it("widerItems takes every figure-bearing passage of the sources the slide named", () => {
    const facts = readFacts(one(text));
    const wide = widerItems(facts, {
      skeleton: "panel",
      blocks: ["kpi_tiles"],
      headline: "h",
      from: ["S1.p1"],
    });
    expect(wide.map((i) => i.id)).toEqual(["S1.p1", "S1.p2", "S1.p3"]);
  });

  it("a slide whose figures are in no fact is refilled once, and kept", async () => {
    const calls = new Map<number, number>();
    const fake = fakeModel({
      override: ({ index, planned }) => {
        if (index !== 1) return undefined;
        const n = (calls.get(index) ?? 0) + 1;
        calls.set(index, n);
        // The first fill and the three fix rounds invent their figures; the fresh fill from the whole part does not.
        if (n > MAX_ROUNDS + 1) return undefined;
        return {
          skeleton: "panel",
          headline: planned.headline,
          takeaways: [
            { lead: "Size", text: "The market is {S1:n901} in size." },
            { lead: "Mix", text: "Instant coffee grew fastest." },
          ],
          blocks: [
            {
              type: "kpi_tiles",
              title: "Market",
              tiles: ["S1:n901", "S1:n902", "S1:n903"].map((ref) => ({
                value: { ref },
                label: "Measure",
              })),
            },
          ],
          from: planned.from,
        };
      },
    });
    const r = await makeDeck(one(text), { pages: 3, date: DATE }, deps(fake.model));
    expect(r.plan.dropped).toEqual([]);
    expect(r.pages).toHaveLength(3);
    expect(r.plan.repaired?.[0]?.did).toMatch(/filled again/);
    expect(JSON.stringify(r.plan.slides)).not.toContain("S1:n90");
  });

  it("a slide that stays without a fact is kept, minus the figure's words", async () => {
    const fake = fakeModel({
      override: ({ index, planned }) =>
        index === 1
          ? {
              skeleton: "panel",
              headline: planned.headline,
              takeaways: [
                { lead: "Size", text: "The market is {S1:n901} in size." },
                { lead: "Mix", text: "Instant coffee grew fastest." },
              ],
              blocks: [
                {
                  type: "kpi_tiles",
                  title: "Market",
                  tiles: ["S1:n901", "S1:n902", "S1:n903"].map((ref) => ({
                    value: { ref },
                    label: "Measure",
                  })),
                },
              ],
              from: planned.from,
            }
          : undefined,
    });
    const r = await makeDeck(one(text), { pages: 6, date: DATE }, deps(fake.model));
    // The slide is kept: the asked 6 are made, the figure that had no source is out and the card says so.
    expect(r.pages).toHaveLength(6);
    expect(r.plan.dropped.length).toBeGreaterThan(0);
    expect(r.plan.dropped.every((d) => d.slide >= 2 && d.slide <= 6)).toBe(true);
    expect(r.plan.countNote).not.toMatch(/typed|facts|support|check|dropped/i);
    expect(outcomeLine(r.plan)).toMatch(/^6 slides made, as asked\./);
  });
});

describe("a range from two sources cites both", () => {
  const input = JSON.parse(
    readFileSync(new URL("./fixtures/range-two-sources.json", import.meta.url), "utf8")
  ) as FactsInput;

  const rangeSlide = (from: string[]) => ({
    skeleton: "full",
    headline: "India's coffee market is worth $1.1–1.3 billion",
    blocks: [
      {
        type: "points",
        title: "Where the sources differ",
        items: [
          { icon: "target", heading: "Cafes", text: "Cafes are opening in every large city." },
          { icon: "truck", heading: "Retail", text: "Retail packs still make up most sales." },
        ],
      },
    ],
    from,
  });

  it("a typed range becomes both sources' figures", () => {
    const facts = readFacts(input);
    const r = substituteTypedFigures(rangeSlide(["S1.p1", "S2.p1"]), facts)!;
    expect((r.slide as { headline: string }).headline).toBe(
      "India's coffee market is worth {S1:n1} to {S2:n1}"
    );
  });

  it("a typed range in a title, its slide naming only one source's passage in `from`, is kept and cites both", async () => {
    const fake = fakeModel({
      override: ({ index, planned }) =>
        index === 0 ? { ...rangeSlide(["S1.p1"]), headline: planned.headline } : undefined,
    });
    const r = await deck(
      input,
      ["India's coffee market is worth $1.1–1.3 billion", "Point b shows where the money moved"],
      fake.model
    );
    expect(r.plan.dropped).toEqual([]);
    const page = r.pages.find((p) =>
      textsOf(p.layout.elements).some((t) => /coffee market is worth/i.test(t))
    );
    const printed = textsOf(page!.layout.elements).join(" | ");
    expect(printed).toMatch(/Market Research Co/);
    expect(printed).toMatch(/Trade Journal/);
  });

  it("the slide is kept, shows both figures, and its source line names both sources", async () => {
    const fake = fakeModel({
      override: ({ index, planned }) =>
        index === 0 ? { ...rangeSlide(["S1.p1", "S2.p1"]), headline: planned.headline } : undefined,
    });
    const r = await deck(
      input,
      ["India's coffee market is worth $1.1–1.3 billion", "Point b shows where the money moved"],
      fake.model
    );
    expect(r.plan.dropped).toEqual([]);
    const page = r.pages.find((p) =>
      textsOf(p.layout.elements).some((t) => /coffee market is worth/i.test(t))
    );
    expect(page).toBeDefined();
    const printed = textsOf(page!.layout.elements).join(" | ");
    expect(printed).toMatch(/1\.1\s+billion/);
    expect(printed).toMatch(/1\.3\s+billion/);
    expect(printed).toMatch(/Market Research Co/);
    expect(printed).toMatch(/Trade Journal/);
  });
});
