/**
 * Decks S3: the maker builds from the agreed outline, in Moe's own words. The fixture is stress-test Run 1's shape
 * (stress-test/run-1-opus-consultant.md): three research answers in Moe's words, and the 15-slide storyline the
 * consultant typed. The pages those answers cited are here too, with the text that reached Run 1's slides (an SEC 10-Q
 * cover, documentation boilerplate, site navigation): they are never slide material, and no run of seven words from them
 * may reach a slide. Fake model, no cost.
 */
import { describe, expect, it } from "vitest";
import { DECK_CHAT, DECK_SOURCES } from "../../document-agents/__tests__/helpers.js";
import { deckMaterial } from "../../document-agents/deck-material.js";
import { readFacts, type FactsInput } from "../facts.js";
import { makeSlides } from "../make.js";
import type { MakeResult, MakerDeps } from "../types.js";
import { fakeModel } from "./fake-model.js";

const DATE = "3 November 2026";
const deps = (model: ReturnType<typeof fakeModel>["model"], extra: Partial<MakerDeps> = {}) => ({
  model,
  signal: new AbortController().signal,
  ...extra,
});

/** Run 1's three answers, as Moe wrote them (deck-material.ts hands the maker exactly this shape: A1..A3, cited). */
const RUN1: FactsInput = {
  title: "The Inference Market - Sourcing and Procurement Report 2027",
  answer: "",
  sources: [
    {
      id: "A1",
      title: "The 2027 inference market, from the buyer's side",
      publisher: "The Inference Market - Sourcing and Procurement Report 2027",
      text: [
        "## Four supplier types",
        "",
        "Buyers can source inference from four kinds of supplier: frontier labs, hyperscalers, GPU clouds and open-weight API hosts [1]. Each sets its own price tier, so the same workload can cost very different amounts.",
        "",
        "## Where prices are heading",
        "",
        "Economy-tier token prices have halved roughly every 1.1 years since 2023 [2]. Mid-tier prices fall more slowly, halving about every 1.55 years [2]. Falling list prices do not mean falling bills, because usage grows faster than prices drop.",
        "",
        "## Supply is the constraint",
        "",
        "Blackwell GPUs remain back-ordered even as Nvidia ramps output [3]. Contract DRAM prices were forecast to rise 90% in the first quarter of 2026 [4]. Memory, not compute, is the next squeeze on capacity.",
      ].join("\n"),
    },
    {
      id: "A2",
      title: "Late-2026 prices and how enterprises buy",
      publisher: "The Inference Market - Sourcing and Procurement Report 2027",
      text: [
        "## Late-2026 list prices",
        "",
        "Claude Opus 5.5 lists at $4 per million input tokens and $20 per million output tokens [5]. Gemini 3.1 Pro lists at $2 per million input tokens [6]. Frontier prices are now a fraction of what buyers paid in 2024.",
        "",
        "## Discounts and commitments",
        "",
        "Discounts scale with the size of the annual commitment, from about 5% at the entry tier to about 25% for the largest commitments [7]. Provisioned throughput trades flexibility for a lower unit price and guaranteed capacity. Most enterprise contracts run for one to three years.",
        "",
        "## Contract terms that matter",
        "",
        "Five terms decide most of the value: price protection, deprecation notice, data use, uptime credits and exit rights. Uptime commitments usually sit at 99.9% with credits of 5% to 10% of the monthly bill [8].",
      ].join("\n"),
    },
    {
      id: "A3",
      title: "Build or buy, and who to buy from",
      publisher: "The Inference Market - Sourcing and Procurement Report 2027",
      text: [
        "## Build versus buy",
        "",
        "One reserved H100 at $2 an hour costs about $1,440 a month [9]. To beat an open-weight API at $0.30 per million tokens, that GPU must serve roughly 1,852 tokens a second, around the clock. It is a utilisation question, not a volume question.",
        "",
        "## The shortlist",
        "",
        "Eight suppliers across the four types make a sensible shortlist for a 2027 tender. Buy the API for bursty work and reserve GPUs only for steady, high-concurrency workloads.",
        "",
        "## Counterparty risk",
        "",
        "CoreWeave is not about to fail, but its economics are leveraged and much of its capacity is pre-sold [10]. Price moves and vendor failure are the risks a buyer controls most; supply shocks and regulation the least.",
      ].join("\n"),
    },
  ],
  citations: [
    { n: 1, title: "Analyst note on inference supply", url: "https://example.com/1" },
    { n: 2, title: "Token price half-life study", url: "https://example.com/2" },
    { n: 3, title: "Yahoo Finance: B200 back-orders", url: "https://example.com/3" },
    { n: 4, title: "Reuters: DRAM contract prices", url: "https://example.com/4" },
    { n: 5, title: "Anthropic pricing", url: "https://example.com/5" },
    { n: 6, title: "Google Cloud pricing", url: "https://example.com/6" },
    { n: 7, title: "OpenAI enterprise terms", url: "https://example.com/7" },
    { n: 8, title: "Cloud SLA survey", url: "https://example.com/8" },
    { n: 9, title: "GPU price index", url: "https://example.com/9" },
    { n: 10, title: "CoreWeave 10-Q", url: "https://example.com/10" },
  ],
};

/** The pages the answers cited, as Run 1's deck pasted them: never material. */
const CITED_PAGES = [
  "> For the complete documentation index, see llms. Markdown versions of documentation pages are available by appending .md to the page URL. Prices per 1M tokens.",
  "UNITED STATES SECURITIES AND EXCHANGE COMMISSION Washington, D.C. 20549 FORM 10-Q QUARTERLY REPORT PURSUANT TO SECTION 13 OR 15(d) OF THE SECURITIES EXCHANGE ACT OF 1934",
  "B200s are perpetually back-ordered even as Nvidia ramps production, and hyperscalers have locked up most of next year's supply already.",
  "Guaranteed Full rate ladder → Reserve an H100 today and lock in our lowest hourly price for twelve months.",
  "A Sourcing Desk for compute buyers. Up to 70% cheaper than hyperscalers on every GPU we list.",
];

const ALL = ["A1", "A2", "A3"];
/** Run 1's storyline, as the consultant typed it: 15 slides in this order. */
const OUTLINE = [
  {
    title: "Token prices keep falling, but dedicated GPU capacity is the scarce item to lock early",
    sources: ALL,
  },
  { title: "Four supplier types set four different price tiers", sources: ["A1"] },
  { title: "Frontier prices are now a fraction of what buyers paid in 2024", sources: ["A2"] },
  { title: "Economy-tier token prices halve roughly every 1.1 years", sources: ["A1"] },
  { title: "Blackwell GPUs stay back-ordered as Nvidia ramps output", sources: ["A1"] },
  {
    title: "Memory is the next supply squeeze, with DRAM contracts up 171% in a year",
    sources: ["A1"],
  },
  { title: "Discounts scale with the annual commitment", sources: ["A2"] },
  { title: "Provisioned throughput trades flexibility for price and capacity", sources: ["A2"] },
  { title: "Five contract terms decide most of the value", sources: ["A2"] },
  {
    title: "Build only at high utilisation: a reserved H100 must serve about 1,852 tokens a second",
    sources: ["A3"],
  },
  { title: "Buy the API for bursty work; reserve GPUs only for steady work", sources: ["A3"] },
  { title: "Eight suppliers across the four types make the shortlist", sources: ["A3"] },
  { title: "CoreWeave is not about to fail, but its economics are leveraged", sources: ["A3"] },
  { title: "Price and vendor failure are the risks a buyer controls most", sources: ["A3"] },
  { title: "A first-quarter plan: commit, reserve and renegotiate", sources: ["A2", "A3"] },
];

const words = (t: string) =>
  t
    .toLowerCase()
    .replace(/[^\p{L}\p{N}$%.,]+/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/[.,]+$/, ""))
    .filter(Boolean);
/** Every run of `n` words of a text. */
const shingles = (t: string, n = 7) => {
  const w = words(t);
  const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(" "));
  return out;
};
/** Every string a reader sees on the slides, from the laid-out pages (what the preview and the file draw). */
const slideTexts = (r: MakeResult): string[] =>
  r.pages.flatMap((p) =>
    p.layout.elements.flatMap((e) =>
      (e as { kind: string }).kind === "text"
        ? (e as { lines: { runs: { text: string }[] }[] }).lines.map((l) =>
            l.runs.map((x) => x.text).join("")
          )
        : []
    )
  );
/** A slide's headline with each ref as its figure written, for comparing with the outline's words. */
const shownHeadline = (r: MakeResult, i: number, input: FactsInput) => {
  const facts = readFacts(input);
  return String((r.plan.slides[i]!.slide as { headline: string }).headline).replace(
    /\{([^{}]+)\}/g,
    (m, ref: string) => facts.figures.get(ref.trim())?.written ?? m
  );
};
const DANGLING =
  /(?:\b(?:and|or|but|to|of|at|with|by|from|in|for|that|which|as|than|the|a|an|per|about|over|under)|[$€£₹%/])\s*$/i;

/** A fake whose fills come back empty on some slides, every time: those reach the text slide, the path Run 1 leaked. */
const failingOn = (slides: number[]) =>
  fakeModel({
    rewrite: "keep",
    override: ({ index, planned }) =>
      slides.includes(index)
        ? { skeleton: "full", headline: planned.headline, blocks: [], from: planned.from }
        : undefined,
  });

describe("the deck is its outline", () => {
  it("Run 1's 15 rows: the cover and 15 slides in the outline's order, each headline its row's title or tightened", async () => {
    const fake = failingOn([2, 5, 8, 12]);
    const r = await makeSlides(
      RUN1,
      { outline: OUTLINE, title: RUN1.title, reader: "CPO and sourcing committee", date: DATE },
      deps(fake.model)
    );
    // The count is literally the rows plus the cover.
    expect(r.pages).toHaveLength(16);
    expect(r.plan.slides).toHaveLength(15);
    expect(r.plan.asked).toBe(16);
    expect(r.plan.countNote ?? "").not.toMatch(/distinct points|carry/);
    // One planning call for 15 rows, no storyline call of its own.
    expect(fake.log.filter((l) => l.purpose === "plan")).toHaveLength(1);
    for (const [i, row] of OUTLINE.entries()) {
      const shown = shownHeadline(r, i, RUN1);
      const titleWords = new Set(words(row.title));
      // Equal, or tightened: every word it keeps is the row's own, in a shorter line.
      if (shown !== row.title) {
        expect(
          words(shown).every((w) => titleWords.has(w)),
          `slide ${i + 2}: ${shown}`
        ).toBe(true);
        expect(words(shown).length).toBeLessThan(words(row.title).length);
      }
      expect(shown, `slide ${i + 2}`).not.toMatch(DANGLING);
    }
    // The title typed a figure no answer states (171%): its clause went, never the bare figure.
    expect(shownHeadline(r, 5, RUN1)).toBe("Memory is the next supply squeeze");
    // A figure the answer states (1,852) stays in the headline, as the answer's own figure.
    expect(shownHeadline(r, 9, RUN1)).toBe(OUTLINE[9]!.title);
  });

  it("no page text reaches a slide: no seven-word run from a cited page, no labels, links or markdown", async () => {
    const r = await makeSlides(
      RUN1,
      { outline: OUTLINE, title: RUN1.title, date: DATE },
      deps(failingOn([1, 2, 5, 8, 9, 12]).model)
    );
    const texts = slideTexts(r);
    const all = texts.join("\n");
    const page = new Set(CITED_PAGES.flatMap((p) => [...shingles(p)]));
    for (const t of texts)
      for (const sh of shingles(t)) expect(page.has(sh), `"${sh}" in "${t}"`).toBe(false);
    expect(all).not.toMatch(
      /SECURITIES AND EXCHANGE|llms|Point \d|3\. How prices are|\]\(|https?:/i
    );
    // The text slides are the answers' own whole sentences.
    const fallback = r.plan.dropped.filter((d) => d.element === "slide");
    expect(fallback.length).toBeGreaterThan(0);
  });

  it("every fill fails, every rewrite keeps its figure: still the cover and 15 drawn slides, none silently missing", async () => {
    const r = await makeSlides(
      RUN1,
      { outline: OUTLINE, title: RUN1.title, date: DATE },
      deps(failingOn(OUTLINE.map((_, i) => i)).model)
    );
    expect(r.pages.map((p) => p.page)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(r.plan.slides).toHaveLength(15);
  });

  it("a figure on a slide traces to one of Moe's answers or a simpledoc part, never a page", async () => {
    const r = await makeSlides(
      RUN1,
      { outline: OUTLINE, title: RUN1.title, date: DATE },
      deps(failingOn([3, 9]).model)
    );
    const facts = readFacts(RUN1);
    const refs = r.plan.slides.flatMap(
      (s) => JSON.stringify(s.slide).match(/[A-Z]\d+:n\d+/g) ?? []
    );
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      const f = facts.figures.get(ref);
      expect(f, ref).toBeDefined();
      expect(f!.sourceId).toMatch(/^[AR]\d+$/);
    }
    // And each slide draws only on its own row's sources.
    r.plan.slides.forEach((s, i) => {
      for (const id of s.planned.from)
        expect(OUTLINE[i]!.sources, `slide ${i + 2}: ${id}`).toContain(id.split(".")[0]);
    });
  });

  it("the cover, every eyebrow and every footer carry the deck's title, and no section name", async () => {
    const r = await makeSlides(
      RUN1,
      { outline: OUTLINE.slice(0, 4), title: "Inference 2027", date: DATE },
      deps(fakeModel().model)
    );
    const texts = slideTexts(r);
    expect(texts.join(" ")).toMatch(/Inference 2027/);
    expect(r.plan.sections).toEqual([]);
    expect(r.plan.slides.every((s) => s.section === "")).toBe(true);
    expect(texts.join(" ")).not.toContain(" · Inference 2027");
  });
});

describe("a number in a title that is no data", () => {
  it("'A 90-day plan' goes through the one rewrite, and the slide carries its rewritten title", async () => {
    // The design library reads "90" as a typed figure: the title is rewritten once, before any slide is written.
    const fake = fakeModel({
      rewriteWith: () => "A three-month plan: commit, reserve and renegotiate",
    });
    const r = await makeSlides(
      RUN1,
      {
        outline: [
          OUTLINE[1]!,
          { title: "A 90-day plan: commit, reserve and renegotiate", sources: ["A2", "A3"] },
        ],
        title: RUN1.title,
        date: DATE,
      },
      deps(fake.model)
    );
    expect(fake.log.filter((l) => l.purpose === "rewrite")).toHaveLength(1);
    expect((r.plan.slides[1]!.slide as { headline: string }).headline).toBe(
      "A three-month plan: commit, reserve and renegotiate"
    );
  });
});

describe("a deck from the material reader (decks S2 → S3)", () => {
  it("a 6-row outline gives a 7-slide deck, each headline its row's title, every figure from an answer", async () => {
    const rows = [
      { title: "The German pod market is worth about two billion euros", from: { answers: [1] } },
      { title: "Private label is where the growth is", from: { answers: [1] } },
      { title: "Discounters sell pods far below the leading brand", from: { answers: [2] } },
      { title: "The price gap is the opening for a new brand", from: { answers: [2] } },
      { title: "Launch with one discounter first", from: { answers: [3] } },
      { title: "A single partner keeps the first year simple", from: { answers: [3] } },
    ];
    const read = deckMaterial(
      { messages: DECK_CHAT, sessionSources: DECK_SOURCES, report: null },
      rows,
      "Coffee pods"
    );
    expect(read.rows.every((x) => x.flag === null)).toBe(true);
    const facts: FactsInput = {
      ...read.facts,
      answer: read.rows.map((x, i) => `${i + 1}. ${x.title}`).join("\n"),
    };
    const r = await makeSlides(
      facts,
      {
        outline: read.rows.map((x) => ({ title: x.title, sources: x.sources })),
        title: "Coffee pods",
        date: DATE,
      },
      deps(fakeModel().model)
    );
    expect(r.pages).toHaveLength(7);
    expect(r.plan.slides.map((s) => (s.slide as { headline: string }).headline)).toEqual(
      rows.map((x) => x.title)
    );
    const known = readFacts(facts);
    for (const s of r.plan.slides)
      for (const ref of JSON.stringify(s.slide).match(/[A-Z]\d+:n\d+/g) ?? [])
        expect(known.figures.get(ref)?.sourceId, ref).toMatch(/^A\d+$/);
    // Page text reaches a slide only through Moe's own answers: any seven-word run a slide shares with a page read is
    // also in the answers.
    const material = new Set(facts.sources.flatMap((x) => [...shingles(x.text)]));
    const page = new Set(DECK_SOURCES.flatMap((x) => [...shingles(x.bodyText ?? "")]));
    for (const t of slideTexts(r))
      for (const sh of shingles(t))
        if (page.has(sh)) expect(material.has(sh), `"${sh}" in "${t}"`).toBe(true);
  });
});
