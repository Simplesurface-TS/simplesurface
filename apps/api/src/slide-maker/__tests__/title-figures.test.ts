/**
 * A title's figures are read against the row's own sources, never against the title itself (thread a246d2e8, 14 Nov):
 * a heading of Moe's own words is the part's name, not material (cause A); a figure several facts of the row state is
 * stated (cause B); a number code never reads as a figure is told apart from one no fact states (cause C, named only).
 */
import { describe, expect, it } from "vitest";
import { readFacts, inHeading, type FactsInput } from "../facts.js";
import { checkSlide } from "../checks.js";
import type { KeptWords } from "../claims.js";
import { substituteTypedFigures, titleProblems } from "../repair.js";
import { failingFigures } from "../salvage.js";
import { makeSlides } from "../make.js";
import { fakeModel } from "./fake-model.js";

const TITLE = "Annual additions topped 112 GW in 2025";
const part = (text: string, primary = false): FactsInput => ({
  title: "t",
  sources: [
    { id: "P1", title: "part", text, publisher: "", ...(primary ? { primary: true } : {}) },
  ],
});
const ownOf = (facts: ReturnType<typeof readFacts>) => new Set(facts.items.map((i) => i.id));

describe("a heading of Moe's words is not material (cause A)", () => {
  it("its figure stays a fact under its ref, in no item", () => {
    const facts = readFacts(part(`## ${TITLE}\n\nAdditions reached 112 GW in 2025 [1].`));
    const head = facts.figures.get("P1:n1")!;
    expect(head.written).toBe("112");
    expect(head.itemId).toBe("P1.h1");
    expect(inHeading(head)).toBe(true);
    expect(facts.items.some((i) => i.id === head.itemId || i.refs.includes(head.key))).toBe(false);
    // The body's own figure is the one in reach, and binds the title alone: one fact, no longer "stated twice".
    const bound = substituteTypedFigures({ headline: TITLE }, facts, ownOf(facts));
    expect((bound!.slide as { headline: string }).headline).toBe(
      "Annual additions topped {P1:n2} GW in 2025"
    );
    expect(titleProblems(TITLE, facts, ownOf(facts)).figures).toEqual([]);
  });

  it("a figure only the heading holds vouches for nothing", () => {
    const facts = readFacts(part(`## ${TITLE}\n\nAdditions grew fast in 2025 [1].`));
    expect(titleProblems(TITLE, facts, ownOf(facts)).figures).toEqual(["112"]);
    // Even with no row to scope it (a slide that names nothing), the heading binds nothing.
    expect(substituteTypedFigures({ headline: TITLE }, facts)).toBeNull();
  });

  it("a file's own heading is the file's word: left as it was", () => {
    const facts = readFacts(part(`## ${TITLE}\n\nAdditions grew fast in 2025.`, true));
    expect(facts.figures.get("P1:n1")!.itemId).toBe("P1.p1");
    expect(titleProblems(TITLE, facts, ownOf(facts)).figures).toEqual([]);
  });

  it("a cited page's own heading is the page's word: left as it was", () => {
    const facts = readFacts({
      title: "t",
      sources: [
        {
          id: "S1",
          title: "page",
          url: "https://example.com/p",
          text: `## ${TITLE}\n\nAdditions grew fast.`,
        },
      ],
    });
    expect(facts.figures.get("S1:n1")!.itemId).toBe("S1.p1");
  });

  it("a deck built before still prints a ref to a heading's figure; a slide changed in place keeps it", () => {
    const facts = readFacts(part(`## ${TITLE}\n\nAdditions reached 112 GW in 2025 [1].`));
    expect(failingFigures("Additions topped {P1:n1} GW", facts, false)).toEqual([]);
    const slide = {
      skeleton: "full",
      headline: "Additions topped {P1:n1} GW in 2025",
      blocks: [
        {
          type: "points",
          title: "Points",
          items: [
            { icon: "target", heading: "One", text: "One point." },
            { icon: "target", heading: "Two", text: "Two points." },
          ],
        },
      ],
      from: ["P1.p1"],
    };
    const trace = (kept?: KeptWords) =>
      checkSlide(slide, facts, {
        section: "",
        page: null,
        summary: false,
        ...(kept ? { kept } : {}),
      }).failures.filter((f) => f.includes("not in this slide's"));
    // Kept in place (a deck edit): held, as any figure the slide already showed.
    expect(trace({ clausesOf: (ref) => (ref === "P1:n1" ? ["Additions topped"] : []) })).toEqual(
      []
    );
    // A slide written afresh may not draw on a heading (the model is never shown its ref).
    expect(trace()).toEqual([
      `P1:n1 (112) is in P1.h1, which is not in this slide's "from": add it or use a figure from the slide's facts`,
    ]);
  });
});

describe("a figure several facts of the row state is stated (cause B)", () => {
  const facts = readFacts(
    part(
      "The 2028 target is 600,000 installations a year [1].\n\n" +
        "Installations of 51,886 are 8.7% of the 600,000-a-year target [2]."
    )
  );
  const own = ownOf(facts);
  const title = "Installations remain far short of the 600,000-a-year 2028 target";

  it("the title binds to the first that states it, on the card and at the build", () => {
    expect(titleProblems(title, facts, own).figures).toEqual([]);
    const bound = substituteTypedFigures({ headline: title, from: ["P1.p2"] }, facts, own, "first");
    // The one in the slide's `from` first.
    const inFrom = [...facts.figures.values()].find(
      (f) => f.itemId === "P1.p2" && f.value === 600000
    )!;
    expect((bound!.slide as { headline: string }).headline).toContain(`{${inFrom.key}}`);
    const first = substituteTypedFigures({ headline: title }, facts, own, "first");
    expect((first!.slide as { headline: string }).headline).toContain("{P1:n1}");
  });

  it("a slide's words still bind none: the same figure about two things is not code's to choose", () => {
    expect(substituteTypedFigures({ points: [title] }, facts, own)).toBeNull();
  });
});

describe("a number code never reads as a figure (cause C)", () => {
  it("is failing, and marked unread, so the card names it as one code can't check", () => {
    const facts = readFacts(
      part("Ten years ago storage was under 1 GW [1]. It reached 150 GW in 2024 [1].")
    );
    const p = titleProblems("Storage grew from under 1 GW to 150 GW", facts, ownOf(facts));
    expect(p.figures).toEqual(["1"]);
    expect(p.unread).toEqual(["1"]);
  });
});

describe("the build reads a title as the card does", () => {
  it("a heading that repeats the title, and a figure two sentences state: both bound to the body, no rewrite, nothing untraced", async () => {
    const title = "Installations remain far short of the 600,000-a-year 2028 target";
    const input: FactsInput = {
      title: "Heat pumps",
      sources: [
        {
          id: "P1",
          title,
          publisher: "",
          text:
            `## ${title}\n\n` +
            // One paragraph, two sentences: the slide's `from` cannot tell them apart.
            "The 2028 target is 600,000 installations a year [1]. Installations were 51,886 in 2025 [1]. " +
            "The 2025 figure of 51,886 is 8.7% of the 600,000-a-year target [2].",
        },
      ],
      citations: [
        { n: 1, title: "DESNZ", url: "https://example.com/1" },
        { n: 2, title: "MCS", url: "https://example.com/2" },
      ],
    };
    const fake = fakeModel();
    const r = await makeSlides(
      input,
      { outline: [{ title, sources: ["P1"], signed: true }], date: "14 November 2026" },
      { model: fake.model, signal: new AbortController().signal }
    );
    expect(fake.log.filter((l) => l.purpose === "rewrite")).toHaveLength(0);
    expect(r.plan.untraced).toEqual([]);
    const headline = r.plan.slides
      .map((s) => (s.slide as { headline?: string } | null)?.headline ?? s.planned.headline)
      .find((h) => /\{P1:n\d+\}/.test(h))!;
    const refs = [...headline.matchAll(/\{(P1:n\d+)\}/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThan(0);
    // Every ref is the body's: the heading's own copy (P1:n1) vouches for nothing.
    expect(refs).not.toContain("P1:n1");
  });
});
