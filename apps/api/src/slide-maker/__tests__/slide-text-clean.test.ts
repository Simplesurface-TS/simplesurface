/**
 * Live, 5 Nov (simpledoc → 6-slide PPTX, India diagnostics): slide 4 printed "[10]](https://www." and slide 2 "14% CAGR
 * CAGR". A simpledoc cites as "[[10]](https://…)" and the facts keep it verbatim; nothing between the model's words and
 * the drawing took link syntax out, and the doubled-unit check knew units, not words. Now every slide's words are cleaned
 * where they are all drawn (the design library's resolveSlide) and where code first reads a reply (stripInternalRefs),
 * so no path (a new deck, a change, an added slide, a salvaged slide) puts a link, a citation mark or a doubled word in
 * the file, and the figure's source still names its citation.
 */
import { describe, expect, it } from "vitest";
import { checkSlide, printedLines } from "../checks.js";
import { editSlides } from "../edit.js";
import { readFacts, type FactsInput } from "../facts.js";
import { makeSlides } from "../make.js";
import { fallbackSlide, sentencesOf } from "../salvage.js";
import { paragraphsOf } from "../splice.js";
import type { MakerDeps } from "../types.js";
import { fakeModel, makeDeck, slidesXml } from "./fake-model.js";

const DATE = "5 November 2026";
const IBEF = "https://www.ibef.org/industry/healthcare-india";
const input = (): FactsInput => ({
  title: "India diagnostics",
  sources: [
    {
      id: "R1",
      title: "Market",
      text: [
        `The India diagnostics market is expected to grow at a 14% CAGR [[10]](${IBEF}) over the decade.`,
        "The market is worth USD 5 bn today [[11]](https://www.example.com/report).",
        `Labs handle 8,200 tests a day [[10]](${IBEF}).`,
      ].join("\n\n"),
      publisher: "",
    },
  ],
  citations: [
    { n: 10, title: "IBEF", url: IBEF },
    { n: 11, title: "Example Research", url: "https://www.example.com/report" },
  ],
});

const deps = (model: MakerDeps["model"]): MakerDeps => ({
  model,
  signal: new AbortController().signal,
});

/** A fill that copies the material's link debris and doubles a word beside its figures, as the live run's did. */
const dirty = (headline: string, from: string[]) => ({
  skeleton: "full",
  headline,
  blocks: [
    {
      type: "points",
      title: "What [IBEF](https://www.ibef.org/x) says",
      items: [
        { heading: "Growth", text: "Diagnostics grows at {R1:n1} CAGR CAGR [[10]](https://www." },
        { heading: "Size [10]](https://www.", text: "The market is worth {R1:n2} bn bn today [](" },
        { heading: "Volume", text: `Labs handle {R1:n3} tests a day [[10]](${IBEF}).` },
      ],
    },
  ],
  from,
});

/** The words of slide `n` in the file, paragraph by paragraph (the editor's own reading, splice.ts). */
const words = (pptx: Buffer, n: number) => paragraphsOf(slidesXml(pptx).get(n)!).join(" | ");

/** No link syntax, no citation debris, no doubled word: what the analyst must never see. */
const DEBRIS = /\[|\]|\]\(|https?:|www\.|CAGR CAGR|bn bn/;

function expectClean(text: string) {
  expect(text).not.toMatch(DEBRIS);
}

describe("the material's figures are the ones the slides refer to", () => {
  it("R1:n1 is 14%, R1:n2 USD 5 bn, R1:n3 8,200", () => {
    const f = readFacts(input()).figures;
    expect([1, 2, 3].map((k) => f.get(`R1:n${k}`)?.written)).toEqual(["14%", "USD 5 bn", "8,200"]);
  });
});

describe("a new deck (the make path)", () => {
  it("prints the fill's words without links or doubled words, and names the figure's source", async () => {
    const model = fakeModel({
      override: ({ edit, planned }) => (edit ? undefined : dirty(planned.headline, planned.from)),
    });
    const r = await makeDeck(input(), { pages: 2, date: DATE }, deps(model.model));
    expect(r.plan.slides).toHaveLength(1);
    const text = words(r.pptx, 2);
    expectClean(text);
    expect(text).toContain("Diagnostics grows at 14% CAGR");
    expect(text).toContain("The market is worth USD 5 bn today");
    expect(text).toContain("Labs handle 8,200 tests a day.");
    expect(text).toContain("What IBEF says");
    // The figures' citation is the source line's, from the facts: taking the links out took no source away.
    expect(text).toMatch(/IBEF/);
    expect(text).toMatch(/Example Research/);
    // The stored slide's words are clean too, so the checks and the salvage read what the file shows. (Its declared
    // facts keep their quotes as the source wrote them: code checks those against the source, character for character.)
    const { facts: _facts, ...shown } = r.plan.slides[0]!.slide as Record<string, unknown>;
    expect(JSON.stringify(shown)).not.toMatch(/https?:|www\.|\]\(|CAGR CAGR/);
  });
});

describe("a headline from the outline (the make path's agreed headline)", () => {
  it("keeps its whole claim: the citation goes, not the clause around its number", async () => {
    const r = await makeSlides(
      input(),
      {
        date: DATE,
        outline: [{ title: `Diagnostics grows at 14% CAGR [[10]](https://www.`, sources: ["R1"] }],
      },
      deps(fakeModel().model)
    );
    const text = words(r.pptx, 2);
    expectClean(text);
    expect(text).toContain("Diagnostics grows at 14% CAGR");
  });
});

describe("a change and an added slide (the edit path)", () => {
  const model = fakeModel({
    override: ({ edit, planned }) => (edit ? dirty(planned.headline, planned.from) : undefined),
  });

  it("a change prints clean words", async () => {
    const { plan } = await makeDeck(input(), { pages: 2, date: DATE }, deps(fakeModel().model));
    const r = await editSlides(
      { plan, facts: input() },
      [{ row: 0, page: 2, change: "Say how fast the market grows" }],
      deps(model.model)
    );
    const text = words(r.pptx, 2);
    expectClean(text);
    expect(text).toContain("Diagnostics grows at 14% CAGR");
    expect(text).toMatch(/IBEF/);
  });

  it("an added slide prints clean words", async () => {
    const { plan } = await makeDeck(input(), { pages: 2, date: DATE }, deps(fakeModel().model));
    const r = await editSlides({ plan, facts: input() }, [], deps(model.model), {
      adds: [
        { afterRow: 0, after: 2, ask: "Add a slide on lab volumes.", headline: "Lab volumes" },
      ],
    });
    expect(r.added).toHaveLength(1);
    const text = words(r.pptx, 3);
    expectClean(text);
    expect(text).toContain("The market is worth USD 5 bn today");
    expect(text).toMatch(/IBEF/);
  });
});

describe("a salvaged slide (the fallback path)", () => {
  it("takes whole sentences of the material, the citation link gone whole (no '[](')", () => {
    const facts = readFacts(input());
    const it0 = facts.items.find((i) => i.id === "R1.p1")!;
    expect(sentencesOf(it0, facts)).toEqual([
      "The India diagnostics market is expected to grow at a {R1:n1} CAGR over the decade.",
    ]);
    const slide = fallbackSlide(
      { headline: "Diagnostics grows fast", from: ["R1.p1"] },
      facts.items,
      facts
    );
    const r = checkSlide(slide, facts, { section: "", page: 2, summary: false });
    const lines = printedLines(r.check!.layout!);
    for (const l of lines) expectClean(l);
    expect(lines.join(" ")).toContain("grow at a 14% CAGR over the decade.");
    expect(lines.join(" ")).toMatch(/IBEF/);
  });

  it("an add whose fill declines lands as the material's sentences, with no link debris in the file", async () => {
    const declines = fakeModel({
      override: ({ edit }) => (edit ? { decline: "The facts hold no league table" } : undefined),
    });
    const { plan } = await makeDeck(input(), { pages: 2, date: DATE }, deps(fakeModel().model));
    const r = await editSlides({ plan, facts: input() }, [], deps(declines.model), {
      adds: [{ afterRow: 0, after: 2, ask: "Add a slide on the market.", headline: "The market" }],
    });
    expect(r.added).toHaveLength(1);
    const text = words(r.pptx, 3);
    expectClean(text);
    expect(text).toMatch(/14% CAGR over the decade\.|8,200 tests a day\.|USD 5 bn today\./);
  });
});
