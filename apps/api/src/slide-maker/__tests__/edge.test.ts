/**
 * Edge cases: each ends in a clear outcome written by code (the plan's count note, untraced figures, dropped slides,
 * the agent's outcome line), never a silent failure or a false "done".
 */
import { describe, expect, it } from "vitest";
import { readDeck } from "../../moe-next/deck.js";
import { outcomeLine } from "../../document-agents/pptx.js";
import { headlineFits } from "../repair.js";
import { makeSlides } from "../make.js";
import { readFacts, type FactsInput } from "../facts.js";
import type { MakerDeps } from "../types.js";
import { fakeModel, sampleFacts, slidesXml, makeDeck } from "./fake-model.js";

const DATE = "13 October 2026";
const deps = (model: ReturnType<typeof fakeModel>["model"], extra: Partial<MakerDeps> = {}) => ({
  model,
  signal: new AbortController().signal,
  ...extra,
});
const one = (text: string, title = "Facts"): FactsInput => ({
  title,
  sources: [{ id: "S1", title: "A source", url: "https://example.com/a", text }],
});
const allText = (pptx: Buffer) =>
  [...slidesXml(pptx).values()]
    .map((x) => [...x.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(" "))
    .join(" ");

describe("counts", () => {
  it("a one-row outline: the cover and that slide", async () => {
    const r = await makeDeck(sampleFacts(), { pages: 2, date: DATE }, deps(fakeModel().model));
    expect(r.pages).toHaveLength(2);
    expect(r.pages[1]!.page).toBe(2);
    expect(slidesXml(r.pptx).size).toBe(2);
    // The answer's figure that no source writes stays off the slides and off the card (CEO, 22 Oct); the plan keeps it.
    expect(r.plan.untraced).toContainEqual({ figure: "777.7 million" });
    expect(outcomeLine(r.plan)).toBe("2 slides made, as asked.");
  });

  it("a 39-row outline: planned in runs of rows, no call over 15, exactly 40 pages", async () => {
    const fake = fakeModel();
    const r = await makeDeck(sampleFacts(), { pages: 40, date: DATE }, deps(fake.model));
    expect(r.pages).toHaveLength(40);
    expect(fake.log.filter((l) => l.purpose === "plan")).toHaveLength(3);
    expect(slidesXml(r.pptx).size).toBe(40);
    expect(r.plan.countNote).toBeNull();
  }, 60_000);
});

describe("salvage keeps the count", () => {
  it("an executive summary that reaches the text block is drawn, not skipped (8 asked, 8 made)", async () => {
    // A summary with one finding, every round: code cannot mend it (it only cuts), so it reaches the text block.
    const fake = fakeModel({
      override: ({ planned, refs }) =>
        planned.skeleton === "summary"
          ? {
              skeleton: "summary",
              headline: planned.headline,
              findings: [{ lead: "Cost", text: "Denser stores cut the cost of each run." }],
              blocks: [
                {
                  type: "kpi_tiles",
                  tiles: refs.slice(0, 3).map((ref) => ({ value: { ref }, label: "A measure" })),
                },
              ],
              from: planned.from,
            }
          : undefined,
    });
    const r = await makeDeck(sampleFacts(), { pages: 8, date: DATE }, deps(fake.model));
    expect(r.plan.dropped).toContainEqual(
      expect.objectContaining({ element: "slide", how: "sentences", slide: 2 })
    );
    expect(r.pages).toHaveLength(8);
    expect(slidesXml(r.pptx).size).toBe(8);
    expect(outcomeLine(r.plan)).toMatch(/^8 slides made, as asked\./);
  });
});

describe("facts", () => {
  it("an answer and sources with no figures at all: word slides, nothing untraced", async () => {
    const text =
      "## Why it matters\n\nShoppers want groceries fast and dark stores make that possible in dense cities.\n\n" +
      "Platforms compete on range, speed and the habit of ordering small baskets often.\n\n" +
      "Regulators are watching how riders are paid and how stores are zoned.\n\n" +
      "Brands now buy placement inside the apps, which changes how they plan launches.";
    const facts = { ...one(text), answer: "It matters because speed changed how people shop." };
    const r = await makeDeck(facts, { pages: 4, date: DATE }, deps(fakeModel().model));
    expect(r.plan.slides).toHaveLength(3);
    expect(r.plan.untraced).toEqual([]);
    expect(r.plan.dropped).toEqual([]);
  });

  it("non-Latin text: Japanese facts and headline reach both outputs", async () => {
    const text =
      "## 市場\n\n国内の市場規模は2025年にUSD 4.2 billion、2026年にUSD 5.1 billion、2027年にUSD 6.0 billionに達した。\n\n" +
      "配送網が密になり、注文あたりの費用が下がった。";
    const fake = fakeModel({
      override: ({ planned }) =>
        planned.blocks[0] === "points"
          ? {
              skeleton: "full",
              headline: "配送網の密度が費用を下げた",
              blocks: [
                {
                  type: "points",
                  title: "要因",
                  items: [
                    { icon: "truck", heading: "配送", text: "一時間あたりの配達件数が増えた。" },
                    { icon: "store", heading: "店舗", text: "店舗が近くなり移動が短くなった。" },
                  ],
                },
              ],
              from: planned.from,
            }
          : undefined,
    });
    // The headline is the outline row's title, in the analyst's own script.
    const input = one(text, "市場の見通し");
    const sources = input.sources.map((x) => x.id);
    const r = await makeSlides(
      input,
      {
        outline: [
          { title: "国内市場は三年で伸び続けた", sources },
          { title: "配送網の密度が費用を下げた", sources },
        ],
        date: DATE,
      },
      deps(fake.model)
    );
    expect(r.plan.dropped).toEqual([]);
    expect(allText(r.pptx)).toContain("配送網の密度が費用を下げた");
  });

  it("an outline title that fits the slide wrapped is built as written; one too long even wrapped is shortened to fit, never dropped", async () => {
    const fits =
      "This title goes on and on about everything the market did over many years in many places at once without stopping";
    const long = `${fits} ${fits.replace("This title", "and then it")}`;
    const input = sampleFacts();
    const sources = input.sources.map((x) => x.id);
    const outline = [
      { title: fits, sources },
      { title: long, sources, signed: true as const } as { title: string; sources: string[] },
      { title: "Point c explains what drove the change", sources },
    ];
    const r = await makeSlides(input, { outline, date: DATE }, deps(fakeModel().model));
    expect(r.plan.slides).toHaveLength(3);
    expect((r.plan.slides[0]!.slide as { headline: string }).headline).toBe(fits);
    const headline = (r.plan.slides[1]!.slide as { headline: string }).headline;
    expect(headline).not.toBe(long);
    expect(headlineFits(headline, readFacts(input))).toBe(true);
    expect(r.plan.countNote).toBe("Slide 3's title was too long for the slide, so I shortened it.");
  });
});

describe("charts", () => {
  const text =
    "## Margin\n\nContribution margin per order was -₹54.8 in FY24, -₹25.4 in FY25, ₹0.0 in FY26 and +₹6.0 in FY27.\n\nThe platforms cut delivery cost as stores got denser.";
  const LABELS = ["FY24", "FY25", "FY26", "FY27"];
  const column = (refs: string[], from: string[]) => ({
    skeleton: "panel",
    headline: "Margin per order turned positive",
    takeaways: [
      { lead: "Denser stores", text: "Shorter rider trips cut the cost of each order." },
      { lead: "Bigger baskets", text: "Shoppers now plan top-up trips." },
    ],
    blocks: [
      {
        type: "column",
        title: "Contribution margin per order",
        series: [
          { name: "Margin", points: refs.map((ref, i) => ({ label: LABELS[i]!, value: { ref } })) },
        ],
      },
    ],
    from,
  });

  it("zero and negative values are drawn, with their signs", async () => {
    const fake = fakeModel({
      override: ({ planned, refs }) =>
        planned.blocks[0] === "kpi_tiles" ? column(refs.slice(0, 4), planned.from) : undefined,
    });
    const r = await makeDeck(one(text), { pages: 3, date: DATE }, deps(fake.model));
    expect(r.plan.dropped).toEqual([]);
    const chart = JSON.stringify(
      r.pages.flatMap((p) => p.layout.elements.filter((e) => e.kind === "chart"))
    );
    expect(chart).toContain("-54.8");
    expect(chart).toMatch(/[^\d]0(?:\.0)?[,\]]/);
  });

  it("a missing value is caught (no figure behind it) and fixed in a round", async () => {
    const fake = fakeModel({
      override: ({ planned, refs, repair }) =>
        planned.blocks[0] === "kpi_tiles"
          ? column(repair ? refs.slice(0, 4) : [...refs.slice(0, 3), "S1:n77"], planned.from)
          : undefined,
    });
    const r = await makeDeck(one(text), { pages: 3, date: DATE }, deps(fake.model));
    expect(fake.log.filter((l) => l.purpose === "repair")).toHaveLength(1);
    expect(JSON.stringify(r.plan.slides)).not.toContain("S1:n77");
  });
});

describe("calculated figures", () => {
  it("a figure code works out is named calculated in the source line, the word Excel uses", async () => {
    const text =
      "## GMV\n\nIndustry GMV was ₹22,600 Cr in FY24, ₹42,000 Cr in FY25 and ₹67,500 Cr in FY26.";
    const fake = fakeModel({
      override: ({ planned, refs }) =>
        planned.blocks[0] === "kpi_tiles"
          ? {
              skeleton: "panel",
              headline: "Industry GMV nearly doubled in a year",
              takeaways: [
                { lead: "Denser stores", text: "Shorter rider trips cut the cost of each order." },
                { lead: "Bigger baskets", text: "Shoppers now plan top-up trips." },
              ],
              blocks: [
                {
                  type: "kpi_tiles",
                  tiles: [
                    { value: { ref: refs[0]! }, label: "GMV in the first year" },
                    { value: { ref: refs[1]! }, label: "GMV in the second year" },
                    {
                      value: { calc: "growth", of: [refs[0]!, refs[1]!] },
                      label: "Growth in a year",
                    },
                  ],
                },
              ],
              from: planned.from,
            }
          : undefined,
    });
    const r = await makeDeck(one(text), { pages: 3, date: DATE }, deps(fake.model));
    expect(r.plan.dropped).toEqual([]);
    const words = allText(r.pptx);
    expect(words).toContain(
      "Growth rates, shares, ratios and totals calculated from these figures."
    );
    expect(words).not.toMatch(/worked out by Simplesurface/);
  });
});

describe("the whole set", () => {
  it("the same thing with two values on two slides is caught and fixed", async () => {
    const facts: FactsInput = {
      title: "GMV",
      sources: [
        {
          id: "S1",
          title: "One",
          text: "In FY25, industry GMV was ₹42,000 Cr, orders were 1,200 million and stores were 4,600.",
        },
        {
          id: "S2",
          title: "Two",
          text: "In FY25, industry GMV was ₹45,000 Cr, orders were 1,300 million and stores were 4,700.",
        },
      ],
    };
    const tiles = (src: string, repair: boolean) => ({
      skeleton: "panel",
      headline: "Where the money moved",
      takeaways: [
        { lead: "Denser stores", text: "Shorter rider trips cut the cost of each order." },
        { lead: "Bigger baskets", text: "Shoppers now plan top-up trips." },
      ],
      blocks: [
        {
          type: "kpi_tiles",
          tiles: [
            // The repair names whose figure it is: then they are two things, not one.
            {
              value: { ref: `${src}:n1` },
              label: repair
                ? `Industry GMV per source ${src === "S1" ? "one" : "two"}`
                : "Industry GMV",
            },
            {
              value: { ref: `${src}:n2` },
              label: repair ? `Orders per source ${src === "S1" ? "one" : "two"}` : "Orders",
            },
          ],
        },
      ],
      from: [`${src}.p1`],
    });
    const read = readFacts(facts);
    const fake = fakeModel({
      quoteOf: (ref) => read.figures.get(ref)?.sentence,
      override: ({ index, repair }) =>
        index === 1 ? tiles("S1", repair) : index === 3 ? tiles("S2", repair) : undefined,
    });
    const r = await makeDeck(facts, { pages: 5, date: DATE }, deps(fake.model));
    // Both slides go back; each fix names whose figure it is.
    expect(fake.log.filter((l) => l.purpose === "repair").length).toBeGreaterThanOrEqual(2);
    expect(r.plan.dropped).toEqual([]);
    expect(r.plan.slides).toHaveLength(4);
  });
});

describe("stops", () => {
  it("the cost cap hit mid-set stops the set: no file, an error for the runner to write up", async () => {
    const controller = new AbortController();
    let spent = 0;
    const fake = fakeModel();
    await expect(
      makeDeck(
        sampleFacts(),
        { pages: 15, date: DATE },
        {
          model: fake.model,
          signal: controller.signal,
          onSpend: (usd) => {
            spent += usd;
            if (spent > 0.004) controller.abort(new Error("cap"));
          },
        }
      )
    ).rejects.toThrow();
    // It stopped during the fills: no fix rounds, no file.
    expect(fake.log.filter((l) => l.purpose === "repair")).toHaveLength(0);
  });

  it("a preview listener that fails never stops the PowerPoint", async () => {
    const r = await makeDeck(
      sampleFacts(),
      { pages: 5, date: DATE },
      deps(fakeModel().model, {
        onPreview: () => {
          throw new Error("preview store down");
        },
      })
    );
    expect(slidesXml(r.pptx).size).toBe(5);
  });
});

describe("regressions", () => {
  it("the report review's reader (moe-next/deck.ts) reads the new files", async () => {
    const r = await makeDeck(sampleFacts(), { pages: 5, date: DATE }, deps(fakeModel().model));
    const slides = readDeck(new Uint8Array(r.pptx));
    expect(slides).toHaveLength(5);
    expect(JSON.stringify(slides)).toContain(
      (r.plan.slides[1]!.slide as { headline: string }).headline
    );
  });
});

describe("units printed twice (proof s7)", () => {
  it("a ref followed by its own unit prints once; anything still doubled is caught and fixed", async () => {
    const book = readFacts(sampleFacts());
    const pctFig = [...book.figures.values()].find((f) => f.written.endsWith("%"))!;
    const pct = pctFig.key;
    const fake = fakeModel({
      quoteOf: (ref) => book.figures.get(ref)?.sentence,
      override: ({ planned, refs, repair }) =>
        planned.blocks[0] === "kpi_tiles"
          ? {
              skeleton: "panel",
              headline: `Sales share reached {${pct}}% this year`,
              takeaways: [
                { lead: "Denser stores", text: "Shorter rider trips cut the cost of each order." },
                { lead: "Bigger baskets", text: "Shoppers now plan top-up trips." },
              ],
              blocks: [
                {
                  type: "kpi_tiles",
                  title: repair ? "Order economics" : "Share of sales %%",
                  tiles: refs
                    .slice(0, 3)
                    .map((ref, i) => ({ value: { ref }, label: `Measure ${"abc"[i]}` })),
                },
              ],
              from: [...new Set([...planned.from, pctFig.itemId])],
            }
          : undefined,
    });
    const r = await makeDeck(sampleFacts(), { pages: 3, date: DATE }, deps(fake.model));
    expect(fake.log.filter((l) => l.purpose === "repair")).toHaveLength(1);
    expect(allText(r.pptx)).not.toMatch(/%\s*%/);
  });
});
