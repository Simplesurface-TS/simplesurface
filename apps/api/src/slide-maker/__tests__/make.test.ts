import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TextEl } from "@simplesurface/shared/design";
import { consistencyFailures } from "../checks.js";
import { figureSpans, readFacts, untracedInAnswer } from "../facts.js";
import { makeSlides, MAX_ROUNDS } from "../make.js";
import { editSlide } from "../edit.js";
import type { MakerDeps, MakeResult } from "../types.js";
import { fakeModel, makeDeck, outlineFor, sampleFacts, slidesXml } from "./fake-model.js";

const DATE = "13 October 2026";

function deps(
  model: ReturnType<typeof fakeModel>["model"],
  extra: Partial<MakerDeps> = {}
): MakerDeps {
  return { model, signal: new AbortController().signal, ...extra };
}

/** Every text the preview draws on a page (text boxes only: chart and table labels live inside native objects). */
const textsOf = (els: readonly { kind: string }[]) =>
  els
    .filter((e): e is TextEl => e.kind === "text")
    .flatMap((e) => e.lines.map((l) => l.runs.map((r) => r.text).join("")))
    .filter((t) => t.trim());

const xmlText = (xml: string) =>
  [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)]
    .map((m) => m[1]!)
    .join(" ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");

function report(label: string, r: MakeResult) {
  const line = r.timings.map((t) => `${t.step} ${t.ms}ms/${t.calls} calls`).join(" | ");
  // The timings are part of the brief's report.
  console.log(`[timings ${label}] ${line}`);
}

describe("facts", () => {
  it("marks every figure a fact writes and never a year", () => {
    const spans = figureSpans("Sales rose from ₹22,600 Cr in FY24 to 42% in 2025, up 3.5bn [2].");
    expect(spans.map((s) => s.written)).toEqual(["₹22,600 Cr", "42%", "3.5bn"]);
  });

  it("names the figures in the chat answer that no source writes", () => {
    const facts = readFacts(sampleFacts());
    const untraced = untracedInAnswer(facts);
    expect(untraced).toContain("777.7 million");
    expect(untraced).not.toContain("₹67,500 Cr");
  });
});

describe.each([15, 40])("one plan, two outputs at %i pages", (pages) => {
  it("makes the asked count, and the preview and the PowerPoint agree", async () => {
    const fake = fakeModel({ latencyMs: 5 });
    let preview: unknown = null;
    const r = await makeDeck(
      sampleFacts(),
      { pages, reader: "The investment committee", date: DATE },
      deps(fake.model, { onPreview: (p) => (preview = p) })
    );
    report(`${pages} pages`, r);
    // The count is the outline's, exactly: the cover and one slide per row.
    expect(r.pages).toHaveLength(pages);
    expect(r.plan.countNote).toBeNull();
    // No call planned more than 15 slides: a long outline is planned in runs of rows.
    if (pages > 16) expect(fake.log.filter((l) => l.purpose === "plan").length).toBeGreaterThan(1);
    else expect(fake.log.filter((l) => l.purpose === "plan").length).toBe(1);
    // The reader is kept on the cover, in the analyst's words.
    expect(textsOf(r.pages[0]!.layout.elements).join(" ")).toContain("THE INVESTMENT COMMITTEE");
    // The preview went out before the file, and it is the file's plan.
    expect(preview).toEqual(r.pages);
    const xml = slidesXml(r.pptx);
    expect(xml.size).toBe(r.pages.length);
    for (const p of r.pages) {
      const inFile = xmlText(xml.get(p.page)!).replace(/\s+/g, " ");
      for (const t of textsOf(p.layout.elements))
        expect(inFile).toContain(t.trim().replace(/\s+/g, " "));
    }
    // Same figures: every figure the plan places is written, as its source wrote it, in the file.
    const facts = readFacts(sampleFacts());
    const allXml = [...xml.values()].map(xmlText).join(" ").replace(/\s+/g, " ");
    for (const s of r.plan.slides)
      for (const ref of JSON.stringify(s.slide).match(/[A-Z]\d+:n\d+/g) ?? []) {
        const n = facts.book.get(ref)!;
        expect(allXml).toContain((n.shown ?? n.written).replace(/\s+/g, " "));
      }
    // No "to check" text anywhere on a slide.
    expect(allXml).not.toMatch(/to check|no source/i);
  }, 60_000);
});

describe("checks", () => {
  it("catches a typed (untraced) figure and fixes it in a round", async () => {
    const fake = fakeModel({ typeFigureOn: [1] });
    const r = await makeDeck(sampleFacts(), { pages: 8, date: DATE }, deps(fake.model));
    expect(fake.log.some((l) => l.purpose === "repair")).toBe(true);
    expect(JSON.stringify(r.plan.slides)).not.toContain("9.9 billion");
    expect(r.plan.slides.length + 1).toBe(8);
  });

  it("takes a takeaway that keeps typing a figure off, and draws the panel full width", async () => {
    const fake = fakeModel({ typeFigureOn: [1], persistent: true });
    const r = await makeDeck(sampleFacts(), { pages: 8, date: DATE }, deps(fake.model));
    expect(fake.log.filter((l) => l.purpose === "repair").length).toBe(MAX_ROUNDS);
    expect(r.plan.dropped).toHaveLength(0);
    expect(JSON.stringify(r.plan.slides)).not.toContain("USD 9.9 billion");
    const slide = r.plan.slides.find((x) => {
      const o = x.slide as { skeleton?: string; blocks?: { type?: string }[] };
      return o.skeleton === "full" && o.blocks?.[0]?.type === "kpi_tiles";
    });
    expect(slide).toBeDefined();
    expect(r.pages).toHaveLength(8);
  });

  /** An 8-page outline whose second row's title types a figure no source states. */
  const typedTitle = () => {
    const input = sampleFacts();
    const outline = outlineFor(input, 8);
    outline[1] = { ...outline[1]!, title: `${outline[1]!.title}, now USD 9.9 billion` };
    return { input, outline };
  };

  it("an outline title typing a figure no source states loses that clause before any slide is written", async () => {
    // The rewrite keeps the figure: the filing's clause cutter takes ", now USD 9.9 billion" out, never a bare figure.
    const fake = fakeModel({ rewrite: "keep" });
    const { input, outline } = typedTitle();
    const r = await makeSlides(input, { outline, date: DATE }, deps(fake.model));
    expect(fake.log.filter((l) => l.purpose === "rewrite")).toHaveLength(1);
    // No fix round fights the headline: it was settled before the fill.
    expect(fake.log.filter((l) => l.purpose === "repair")).toHaveLength(0);
    expect(r.pages).toHaveLength(8);
    expect((r.plan.slides[1]!.slide as { headline: string }).headline).toBe(
      "Point b shows where the money moved"
    );
    expect(JSON.stringify(r.plan.slides)).not.toContain("9.9 billion");
    expect(r.plan.untraced).toContainEqual({ figure: "USD 9.9 billion", page: 3 });
    expect(r.plan.untraced).toContainEqual({ figure: "777.7 million" });
    // A figure removed for its source is silent on the card (CEO, 22 Oct): nothing is said, for a title Moe wrote.
    expect(r.plan.countNote).toBeNull();
  });

  it("an outline title typing a figure no source states: one targeted rewrite with its facts, not a fix round", async () => {
    const fake = fakeModel({ rewriteWith: () => "Point b shows where the money moved this year" });
    const { input, outline } = typedTitle();
    const r = await makeSlides(input, { outline, date: DATE }, deps(fake.model));
    expect(fake.log.filter((l) => l.purpose === "rewrite")).toHaveLength(1);
    expect(fake.log.filter((l) => l.purpose === "repair")).toHaveLength(0);
    expect(r.plan.dropped).toHaveLength(0);
    expect(r.pages).toHaveLength(8);
    expect((r.plan.slides[1]!.slide as { headline: string }).headline).toBe(
      "Point b shows where the money moved this year"
    );
    expect(r.plan.countNote).toBeNull();
  });

  it("the same title, edited by the analyst on the card: the result names the slide and the figure (sprint B ruling)", async () => {
    const fake = fakeModel({ rewrite: "keep" });
    const { input, outline } = typedTitle();
    (outline[1] as { signed?: true }).signed = true;
    const r = await makeSlides(input, { outline, date: DATE }, deps(fake.model));
    expect((r.plan.slides[1]!.slide as { headline: string }).headline).toBe(
      "Point b shows where the money moved"
    );
    expect(r.plan.countNote).toBe(
      `Slide 3's title leaves out "USD 9.9 billion": its part of the sources doesn't give it.`
    );
  });

  it("a figure an outline title types that a source states becomes that source's figure", async () => {
    const input = sampleFacts();
    const outline = outlineFor(input, 4);
    outline[0] = { ...outline[0]!, title: "Industry GMV reaches ₹67,500 Cr" };
    const fake = fakeModel();
    const r = await makeSlides(input, { outline, date: DATE }, deps(fake.model));
    expect(fake.log.filter((l) => l.purpose === "rewrite")).toHaveLength(0);
    const headline = (r.plan.slides[0]!.slide as { headline: string }).headline;
    expect(headline).toMatch(/^Industry GMV reaches \{S\d:n\d+\}$/);
    expect(textsOf(r.pages[1]!.layout.elements).join(" ")).toContain("67,500");
  });

  it("catches a figure from outside the slide's own facts", async () => {
    const fake = fakeModel({ foreignRefOn: [3] });
    const r = await makeDeck(sampleFacts(), { pages: 8, date: DATE }, deps(fake.model));
    expect(fake.log.filter((l) => l.purpose === "repair").length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(r.plan.slides)).not.toContain("S1:n999");
  });

  it("finds the same thing with two values, two leaders, and a summary figure the body never shows", () => {
    const facts = readFacts({
      title: "t",
      sources: [
        { id: "S1", title: "One", text: "Industry GMV was USD 10 billion in 2025." },
        {
          id: "S2",
          title: "Two",
          text: "Industry GMV was USD 12 billion in 2025. Another was USD 3 billion.",
        },
      ],
    });
    const [a, b] = ["S1:n1", "S2:n1"];
    const tile = (ref: string) => ({ value: { ref }, label: "Industry GMV" });
    const fails = consistencyFailures(
      [
        {
          index: 0,
          summary: true,
          raw: {
            blocks: [{ type: "kpi_tiles", tiles: [{ value: { ref: "S2:n2" }, label: "x" }] }],
          },
        },
        {
          index: 1,
          summary: false,
          raw: {
            headline: "Blinkit is the market leader",
            blocks: [{ type: "kpi_tiles", tiles: [tile(a!)] }],
          },
        },
        {
          index: 2,
          summary: false,
          raw: {
            headline: "Zepto is the market leader",
            blocks: [{ type: "kpi_tiles", tiles: [tile(b!)] }],
          },
        },
      ],
      facts
    );
    expect(fails.get(0)?.join(" ")).toMatch(/no other slide shows/);
    expect(fails.get(1)?.join(" ")).toMatch(/Industry GMV/);
    expect(fails.get(2)?.join(" ")).toMatch(/Blinkit is/);
  });

  it("sends the visual review's flags back for one round and looks again only at the changed page", async () => {
    const fake = fakeModel();
    const rendered: number[] = [];
    const reviewed: number[][] = [];
    const r = await makeDeck(
      sampleFacts(),
      { pages: 8, date: DATE },
      deps(fake.model, {
        render: async (pptx) => {
          const n = slidesXml(pptx).size;
          rendered.push(n);
          return Array.from({ length: n }, (_, i) => ({ n: i + 1, png: Buffer.from("png") }));
        },
        review: async (images) => {
          reviewed.push(images.map((i) => i.n));
          return {
            flags:
              reviewed.length === 1
                ? [{ slide: 3, severity: "high", message: "The tiles crowd the takeaways" }]
                : [],
          };
        },
      })
    );
    expect(reviewed[0]).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(reviewed[1]).toEqual([3]);
    expect(r.plan.problems).toEqual([]);
  });
});

describe("editing one slide", () => {
  it("changes that slide in the plan and the file; every other slide stays as it was", async () => {
    const fake = fakeModel();
    const made = await makeDeck(sampleFacts(), { pages: 10, date: DATE }, deps(fake.model));
    const edited = await editSlide(
      { plan: made.plan, facts: sampleFacts() },
      4,
      "Say it more plainly",
      deps(fake.model)
    );
    expect(edited.plan.slides[2]!.slide).not.toEqual(made.plan.slides[2]!.slide);
    expect(JSON.stringify(edited.plan.slides[2]!.slide)).toContain(
      "The analyst asked for this headline instead"
    );
    edited.plan.slides.forEach((s, i) => {
      if (i !== 2) expect(s).toEqual(made.plan.slides[i]);
    });
    const before = slidesXml(made.pptx);
    const after = slidesXml(edited.pptx);
    expect(after.size).toBe(before.size);
    for (const [n, xml] of before) {
      if (n === 4) expect(after.get(n)).not.toBe(xml);
      else expect(after.get(n)).toBe(xml);
    }
  });
});

describe("what the slide maker replaced is gone", () => {
  it("has no old deck engine files", () => {
    for (const f of ["ai.ts", "make-deck.ts", "pictures.ts", "icons.ts", "engine.ts", "engine"])
      expect(existsSync(new URL(`../../decks/${f}`, import.meta.url))).toBe(false);
    // Kept: the visual review and the render.
    expect(existsSync(new URL("../visual-review.ts", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../../lib/deck-render.ts", import.meta.url))).toBe(true);
    expect(existsSync(new URL("../../moe-next/deck.ts", import.meta.url))).toBe(true);
  });
});

describe("facts from the chat", () => {
  it("takes the Excel maker's material: cited sources as S<n>, uploads as F<n>, the answer as the storyline", async () => {
    const { factsFromChat } = await import("../facts.js");
    const f = factsFromChat({
      title: "Q",
      material: {
        answer: "The market is USD 4.2 billion [2].",
        sources: [
          {
            n: 2,
            title: "Two",
            url: "https://example.com/2",
            text: "The market is USD 4.2 billion.",
          },
        ],
      },
      uploads: [
        { name: "notes.xlsx", text: "| Year | Sales |\n|---|---|\n| 2025 | USD 1.1 billion |" },
      ],
    });
    const facts = readFacts(f);
    expect([...facts.figures.keys()]).toEqual(["S2:n1", "F1:n1"]);
    expect(untracedInAnswer(facts)).toEqual([]);
  });
});
