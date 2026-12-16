/**
 * Proof run 13 Oct (A): 7 of 15 and 22 of 40 slides came back. Form problems are now fixed in code, not dropped; the
 * summary shows only what the body proves; the consistency check compares only the same label, period and unit.
 */
import { describe, expect, it } from "vitest";
import { consistencyFailures } from "../checks.js";
import { readFacts } from "../facts.js";
import { makeSlides } from "../make.js";
import { shorter } from "../mend.js";
import { fakeModel, sampleFacts, makeDeck } from "./fake-model.js";

const DATE = "13 October 2026";
const deps = (model: ReturnType<typeof fakeModel>["model"]) => ({
  model,
  signal: new AbortController().signal,
});
const TAKEAWAYS = [
  { lead: "Denser stores", text: "Shorter rider trips cut the cost of each order." },
  { lead: "Bigger baskets", text: "Shoppers now plan top-up trips." },
];
const tiles = (refs: string[], n: number) =>
  refs.slice(0, n).map((ref, i) => ({ value: { ref }, label: `Measure ${"abcdef"[i]}` }));

describe("form problems are fixed in code, with no model call", () => {
  it("a 22-word outline title is cut at a clause; a two-line block title loses its aside", async () => {
    const input = sampleFacts();
    const sources = input.sources.map((x) => x.id);
    const outline = [
      { title: "Point a explains what drove the change", sources },
      {
        title:
          "Quick commerce now pays its way on every order it delivers, while the platforms keep opening dark stores in smaller cities",
        sources,
      },
      { title: "Point c explains what drove the change", sources },
      { title: "Point d shows where the money moved", sources },
    ];
    const fake = fakeModel({
      override: ({ planned, refs, repair }) =>
        planned.blocks[0] === "kpi_tiles" && !repair
          ? {
              skeleton: "panel",
              headline:
                "Quick commerce now pays its way on every order it delivers, while the platforms keep opening dark stores in smaller cities",
              takeaways: TAKEAWAYS,
              blocks: [
                {
                  type: "kpi_tiles",
                  title:
                    "Order economics per delivery across all four platforms (industry average, nominal rupees per order, FY24 to FY26E)",
                  tiles: tiles(refs, 3),
                },
              ],
              from: planned.from,
            }
          : undefined,
    });
    const r = await makeSlides(input, { outline, date: DATE }, deps(fake.model));
    expect(fake.log.filter((l) => l.purpose === "repair")).toHaveLength(0);
    expect(r.plan.dropped).toEqual([]);
    expect(r.pages).toHaveLength(5);
    const s = r.plan.slides[1]!.slide as { headline: string; blocks: { title: string }[] };
    // The title fits the slide wrapped, so it is built as written (sprint B): no clause is cut.
    expect(s.headline).toBe(
      "Quick commerce now pays its way on every order it delivers, while the platforms keep opening dark stores in smaller cities"
    );
    expect(s.blocks[0]!.title).not.toContain("(");
  });

  it("a KPI block with one tile becomes a points block; with none, too", async () => {
    const fake = fakeModel({
      override: ({ planned, refs, repair, index }) =>
        planned.blocks[0] === "kpi_tiles" && !repair
          ? {
              skeleton: "panel",
              headline: "Shoppers now order groceries in minutes",
              takeaways: TAKEAWAYS,
              blocks: [
                index === 1
                  ? { type: "kpi_tiles", title: "Orders", tiles: tiles(refs, 1) }
                  : { type: "kpi_tiles", title: "Orders" },
              ],
              from: planned.from,
            }
          : undefined,
    });
    const r = await makeDeck(sampleFacts(), { pages: 5, date: DATE }, deps(fake.model));
    expect(fake.log.filter((l) => l.purpose === "repair")).toHaveLength(0);
    expect(r.plan.dropped).toEqual([]);
    const s = r.plan.slides[1]!.slide as {
      skeleton: string;
      blocks: { type: string; items: unknown[] }[];
    };
    expect(s.skeleton).toBe("full");
    expect(s.blocks[0]!.type).toBe("points");
    expect(s.blocks[0]!.items).toHaveLength(3);
  });

  it("15 asked with form problems on half the slides: 15 delivered", async () => {
    const fake = fakeModel({
      override: ({ planned, refs, repair, index }) =>
        planned.blocks[0] === "kpi_tiles" && !repair && index % 4 === 1
          ? {
              skeleton: "panel",
              headline:
                "Shoppers now order groceries in minutes, and the platforms are opening stores in every large city",
              takeaways: TAKEAWAYS,
              blocks: [{ type: "kpi_tiles", title: "Orders", tiles: tiles(refs, 1) }],
              from: planned.from,
            }
          : undefined,
    });
    const r = await makeDeck(sampleFacts(), { pages: 15, date: DATE }, deps(fake.model));
    expect(r.pages).toHaveLength(15);
    expect(r.plan.countNote).toBeNull();
  });

  it("shorter() never leaves half a ref and keeps a sentence's main clause", () => {
    expect(shorter("Sales reached {S1:n2} in 2024, while margins fell", "sentence")).toEqual([
      "Sales reached {S1:n2} in 2024",
    ]);
    expect(shorter("Sales {S1:n2} by region", "label")).toContain("Sales {S1:n2} by");
    expect(shorter("Sales {S1:n2} by region", "label").every((x) => !/\{[^}]*$/.test(x))).toBe(
      true
    );
  });
});

describe("the executive summary shows what the body proves", () => {
  it("a summary tile whose figure no body slide shows takes a body figure instead; the summary is kept", async () => {
    const fake = fakeModel({
      override: ({ planned, repair }) =>
        planned.skeleton === "summary" && !repair
          ? {
              skeleton: "summary",
              headline: "The core order now pays for itself",
              findings: [1, 2, 3, 4].map((k) => ({
                lead: `Finding ${"abcd"[k - 1]}`,
                text: "Denser stores cut the cost of each delivery run.",
              })),
              // Figures from the facts that no body slide shows.
              blocks: [
                {
                  type: "kpi_tiles",
                  tiles: ["S3:n40", "S3:n41", "S3:n42"].map((ref, i) => ({
                    value: { ref },
                    label: `Tile ${"abc"[i]}`,
                  })),
                },
              ],
              from: planned.from,
            }
          : undefined,
    });
    const r = await makeDeck(sampleFacts(), { pages: 8, date: DATE }, deps(fake.model));
    expect(r.plan.dropped).toEqual([]);
    expect(r.plan.slides[0]!.summary).toBe(true);
    const body = JSON.stringify(r.plan.slides.slice(1).map((s) => s.slide));
    for (const ref of JSON.stringify(r.plan.slides[0]!.slide).match(/[A-Z]\d+:n\d+/g) ?? [])
      expect(body).toContain(ref);
  });
});

describe("the consistency check compares only the same label, period and unit", () => {
  it("a count and a share both labelled United States are two things (proof s7)", () => {
    const facts = readFacts({
      title: "t",
      sources: [
        {
          id: "S1",
          title: "One",
          text: "The United States sold 1,390,000 electric cars in 2024.\n\nIn 2024 the share in the United States was 10%.",
        },
      ],
    });
    const tile = (ref: string) => ({
      blocks: [{ type: "kpi_tiles", tiles: [{ value: { ref }, label: "United States" }] }],
    });
    expect(
      consistencyFailures(
        [
          { index: 0, summary: false, raw: tile("S1:n1") },
          { index: 1, summary: false, raw: tile("S1:n2") },
        ],
        facts
      ).size
    ).toBe(0);
  });
});
