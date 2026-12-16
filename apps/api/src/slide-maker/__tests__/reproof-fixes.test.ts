/**
 * The re-proof of 14 Oct (out2): quotes found tolerantly and across every source, unit nouns never checked, ranges kept
 * whole, a chart's title period held to its figures, internal ids never on a slide, plain words on the card, the
 * replies recorded and replayed.
 */
import { describe, expect, it } from "vitest";
import { labelFailures, plainLine, tokens, verifyFacts } from "../claims.js";
import { figureSpans, readFacts, type FactsInput } from "../facts.js";
import { stripInternalRefs } from "../mend.js";
import { extractFigures } from "@simplesurface/shared/figures";
import { recordingModel, replayModel, type RecordedReply } from "../replay.js";
import { fakeModel, sampleFacts, slidesXml, makeDeck } from "./fake-model.js";

const REPORT: FactsInput = {
  title: "EV report",
  sources: [
    {
      id: "R1",
      title: "1 · Executive summary",
      text: "Electric car sales exceeded 17 million globally in 2024, reaching a sales share of more than 20% [1].",
    },
    {
      id: "R2",
      title: "2 · Global sales",
      text:
        "The 2024 step was large: more than **17 million** electric cars sold [1].\n\n" +
        "Emerging markets: electric car sales jumped by over 60% in 2024 to almost 600,000 [1].\n\n" +
        "Battery pack prices fell by about 30% in China, compared with 10–15% in Europe [1].",
    },
  ],
};
const facts = () => readFacts(REPORT);
const refOf = (f: ReturnType<typeof facts>, src: string, written: string) =>
  [...f.figures.values()].find((x) => x.sourceId === src && x.written === written)!.key;
const tile = (ref: string, label: string, fact: Record<string, string>) => ({
  blocks: [{ type: "kpi_tiles", tiles: [{ value: { ref }, label }] }],
  facts: [{ ref, label, ...fact }],
});

describe("facts are looked up in the sources' records; the quote is evidence, not the test", () => {
  it("normalises case, markup, citation marks, quotes, dashes and number formats", () => {
    expect(tokens("More than **17 million** [1] – “EVs”")).toEqual([
      "more",
      "than",
      "17",
      "million",
      "evs",
    ]);
    expect(tokens("almost 600,000")).toEqual(["almost", "600000"]);
  });

  it("17 million quoted from another part of the report stands (proof s8)", () => {
    const f = facts();
    const ref = refOf(f, "R1", "17 million");
    const out = verifyFacts(
      tile(ref, "Electric car sales", {
        period: "2024",
        quote: "more than 17 million electric cars sold",
      }),
      f
    );
    expect(out.failures).toEqual([]);
    expect(out.log[0]!.verdict).toBe("ok");
  });

  it("a quote the sources don't hold word for word, but that gives the figure, stands on the record, with the record's own words", () => {
    const f = facts();
    const out = verifyFacts(
      tile(refOf(f, "R2", "600,000"), "Emerging markets", {
        quote: "sales neared 600,000",
      }),
      f
    );
    expect(out.failures).toEqual([]);
    expect(out.log[0]).toMatchObject({
      verdict: "ok",
      quote: expect.stringMatching(/almost 600,000/),
    });
    expect(out.verified[0]!.quote).toMatch(/almost 600,000/);
    // A quote that does not give the figure is no evidence for it (c-dd10/3, round 2): the fact is rejected.
    expect(
      verifyFacts(
        tile(refOf(f, "R2", "600,000"), "Emerging markets", {
          quote: "sales neared six hundred thousand",
        }),
        f
      ).failures
    ).toEqual([expect.stringMatching(/its quote does not give 600,000$/)]);
  });

  it("a figure with no fact declared gets one made from its record", () => {
    const f = facts();
    const ref = refOf(f, "R2", "600,000");
    const out = verifyFacts(
      { blocks: [{ type: "kpi_tiles", tiles: [{ value: { ref }, label: "Emerging" }] }] },
      f
    );
    expect(out.failures).toEqual([]);
    expect(out.log[0]).toMatchObject({ verdict: "made by code" });
  });

  it("a period or a unit that changes the value is held to the record; a ledger rides with its source", () => {
    const text = "Sales were USD 4.2 billion in 2025.";
    const ledger = {
      sourceId: "S1",
      state: "full" as const,
      chars: text.length,
      extractor: 1,
      head: {},
      figures: extractFigures(text, { sourceId: "S1", how: "read" }).figures,
    };
    const f = readFacts({
      title: "t",
      sources: [{ id: "S1", title: "s", text, figures: ledger }],
    });
    const ref = [...f.figures.keys()][0]!;
    expect(f.figures.get(ref)).toMatchObject({
      written: "USD 4.2 billion",
      unit: "$",
      period: "2025",
    });
    expect(
      verifyFacts(
        tile(ref, "Sales", { period: "2025", unit: "USD billion", quote: "USD 4.2 billion" }),
        f
      ).failures
    ).toEqual([]);
    expect(
      verifyFacts(tile(ref, "Sales", { period: "2023", quote: "USD 4.2 billion" }), f).failures[0]
    ).toMatch(/next to no 2023/);
    expect(
      verifyFacts(tile(ref, "Sales", { unit: "million", quote: "USD 4.2 billion" }), f).failures[0]
    ).toMatch(/don't give it in million/);
  });
});

describe("units: only what changes the value is checked", () => {
  it("a unit noun (cars, vehicles) is never checked; a % that isn't there is", () => {
    const f = facts();
    const ref = refOf(f, "R2", "600,000");
    expect(
      verifyFacts(tile(ref, "Emerging markets", { unit: "cars", quote: "almost 600,000" }), f)
        .failures
    ).toEqual([]);
    expect(
      verifyFacts(tile(ref, "Emerging markets", { unit: "%", quote: "almost 600,000" }), f)
        .failures[0]
    ).toMatch(/the sources don't give it in %/);
  });
});

describe("a figure keeps its unit and a range stays a range (proof s8 slide 9: 10 for 10-15%)", () => {
  it("reads 10–15% as one figure, shown whole", () => {
    expect(figureSpans("compared with 10–15% in Europe").map((s) => s.written)).toEqual(["10–15%"]);
    const f = facts();
    expect([...f.figures.values()].map((x) => x.written)).toContain("10–15%");
    expect(f.book.get(refOf(f, "R2", "10–15%"))!.measure.percent).toBe(true);
  });

  it("a table cell under a % header carries the %", () => {
    const f = readFacts({
      title: "t",
      sources: [
        { id: "S1", title: "s", text: "| Country | Share (%) |\n| --- | --- |\n| Norway | 88.9 |" },
      ],
    });
    expect([...f.figures.values()][0]!.written).toBe("88.9%");
    const ref = [...f.figures.keys()][0]!;
    expect(
      verifyFacts(tile(ref, "Norway", { unit: "%", quote: "Norway 88.9" }), f).failures
    ).toEqual([]);
  });

  it("a chart titled with a period shows that period's figures (proof s8 slide 13)", () => {
    const f = facts();
    const ref = refOf(f, "R1", "17 million");
    const slide = {
      blocks: [
        { type: "kpi_tiles", title: "Sales, 2025", tiles: [{ value: { ref }, label: "Sales" }] },
      ],
      facts: [
        {
          ref,
          label: "Sales",
          period: "2024",
          quote: "Electric car sales exceeded 17 million globally in 2024",
        },
      ],
    };
    expect(labelFailures(slide, f)[0]).toMatch(
      /is titled 2025, but it shows 17 million, which is for 2024/
    );
  });
});

describe("internal ids never reach a slide (proof s8: per R3.p3.)", () => {
  it("strips an item id with the word that cites it, and makes a bare ref its figure", () => {
    const out = stripInternalRefs({
      headline: "China leads, per R3.p3.",
      takeaways: [{ lead: "Scale", text: "Sales reached R3:n1 last year (see S1.t2)." }],
      from: ["R3.p3"],
    });
    expect(out.did).toBe(true);
    expect(out.slide).toEqual({
      headline: "China leads.",
      takeaways: [{ lead: "Scale", text: "Sales reached {R3:n1} last year." }],
      from: ["R3.p3"],
    });
  });

  it("a slide that would still print one fails its check, and is fixed", async () => {
    const fake = fakeModel({
      override: ({ planned, repair }) =>
        planned.blocks[0] === "points" && !repair
          ? {
              skeleton: "full",
              headline: "Point a explains what drove the change",
              blocks: [
                {
                  type: "points",
                  title: "What moved",
                  items: [
                    {
                      icon: "target",
                      heading: "Density",
                      text: "More stores per area shortened every trip, per S1.p2.",
                    },
                    {
                      icon: "truck",
                      heading: "Delivery",
                      text: "Riders finished more runs each hour.",
                    },
                  ],
                },
              ],
              from: planned.from,
            }
          : undefined,
    });
    const r = await makeDeck(
      sampleFacts(),
      { pages: 4, date: "x" },
      { model: fake.model, signal: new AbortController().signal }
    );
    const words = [...slidesXml(r.pptx).values()].join(" ");
    expect(words).not.toMatch(/\b[A-Z]\d+(?:\.[pt]\d+|:n\d+)\b/);
  });
});

describe("plain words on the card", () => {
  it("a rejected fact and a decline say figures, never refs", () => {
    const f = facts();
    const ref = refOf(f, "R1", "17 million");
    expect(
      plainLine(
        `The fact for ${ref} (17 million) is rejected: the sources give it next to no 2023`,
        f
      )
    ).toBe("the sources give 17 million next to no 2023");
    expect(plainLine(`the sources give {${ref}}, not 15 million (${ref}), per R1.p1`, f)).toBe(
      "the sources give 17 million, not 15 million"
    );
  });
});

describe("the model's replies are recorded and replayed for free", () => {
  it("a recorded run replays to the same slides", async () => {
    const sink: RecordedReply[] = [];
    const live = await makeDeck(
      sampleFacts(),
      { pages: 8, date: "x" },
      {
        model: recordingModel(fakeModel({ typeFigureOn: [1] }).model, sink),
        signal: new AbortController().signal,
      }
    );
    expect(sink.map((r) => r.key)).toContain("plan 1");
    expect(sink.some((r) => /^slide \d+ repair 1$/.test(r.key))).toBe(true);
    const again = await makeDeck(
      sampleFacts(),
      { pages: 8, date: "x" },
      { model: replayModel(JSON.parse(JSON.stringify(sink))), signal: new AbortController().signal }
    );
    expect(again.plan.slides).toEqual(live.plan.slides);
    expect([...slidesXml(again.pptx).values()]).toEqual([...slidesXml(live.pptx).values()]);
  });

  it("the trace keeps every declared fact's verdict and every round's failures", async () => {
    const r = await makeDeck(
      sampleFacts(),
      { pages: 8, date: "x" },
      { model: fakeModel({ typeFigureOn: [1] }).model, signal: new AbortController().signal }
    );
    expect(r.log!.facts.some((v) => v.verdict === "ok")).toBe(true);
    expect(
      r.log!.checks.some((c) => c.round === 0 && c.failures.some((x) => /types a figure/.test(x)))
    ).toBe(true);
  });
});
