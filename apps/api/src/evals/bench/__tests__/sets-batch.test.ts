// The batch set of 19 Oct against the case book (EXPECTATIONS.md): every case is there, the asks are verbatim, the
// runner fields sit on the turns that need them, and the existing sets carry the fixes of BENCH-FIXES.md.
import { describe, expect, it } from "vitest";
import { BenchGradeRequestSchema, BenchSetSchema } from "@simplesurface/shared";
import { buildRegistry } from "../sets/index.js";
import { batchSet } from "../sets/batch.js";
import { coreSet } from "../sets/core.js";
import { factsSet } from "../sets/facts.js";
import { filesSet } from "../sets/files.js";

const caseOf = (id: string) => batchSet.cases.find((c) => c.id === id)!;
const types = (id: string, turn: number) => caseOf(id).turns[turn]!.expect.map((e) => e.type);

describe("batch set", () => {
  it("parses, and holds the eleven cases of the case book", () => {
    expect(BenchSetSchema.safeParse(batchSet).success).toBe(true);
    expect(batchSet.cases.map((c) => c.id)).toEqual([
      "voice-and-honesty",
      "report-only-when-asked",
      "storyline-first",
      "comparison-words",
      "thin-slides",
      "range-headline",
      "chart-a-table",
      "excel-broken-total",
      "word-brief",
      "long-pdf-late-pages",
      "forty-slides",
    ]);
    expect(() => buildRegistry([batchSet])).not.toThrow();
  });

  it("asks are the case book's words, exactly", () => {
    expect(caseOf("voice-and-honesty").turns.map((t) => t.ask)).toEqual([
      "How big is the Indian coffee market, and where is it growing fastest?",
      "What would you do if you were selling espresso machines there?",
      "What was Mongolia's saffron export revenue in 2025?",
    ]);
    expect(caseOf("report-only-when-asked").turns.map((t) => t.ask)).toEqual([
      "How big is the plant-based meat market in Europe?",
      "How does precision fermentation make dairy proteins?",
      "add this to the report",
      "What was Atlas Copco's revenue in 2025?",
      "add that to the report",
      "add it here",
    ]);
    expect(caseOf("storyline-first").turns.map((t) => t.ask)).toEqual([
      "Make 10 slides on the Indian coffee market for a board audience.",
      "For our strategy team. Cover market size, segments, key players and the outlook. The one message: small in retail terms, growing fast.",
      "Looks right, go.",
      "Yes, make the slides.",
      "Thanks.",
    ]);
    expect(caseOf("comparison-words").turns[0]!.ask).toBe(
      "Here are the figures: India's coffee market is ₹9,000 crore and is growing 9.5% a year; the global coffee market is growing 4% a year. In one sentence, compare India's growth with the global growth."
    );
    expect(caseOf("long-pdf-late-pages").turns.map((t) => t.ask)).toEqual([
      "In the attached annual report, what were segment revenues in the segment note, and what were the auditor's fees?",
      "How many employees did it have at year end?",
    ]);
    expect(caseOf("forty-slides").turns[0]!.ask).toBe(
      "Make 40 slides on the global specialty coffee industry for investors."
    );
    expect(caseOf("word-brief").turns[2]!.ask).toBe("make a Word file, a brief of about 400 words");
  });

  it("the voice case checks the voice, the point and the gap on the right turns", () => {
    expect(types("voice-and-honesty", 0)).toEqual(
      expect.arrayContaining([
        "answered",
        "point_first",
        "voice_clean",
        "no_broken_grammar",
        "citations_min",
        "no_raw_markers",
        "steps_include",
        "not_filed",
        "no_report_created",
        "offers_nothing",
        "no_error_residue",
      ])
    );
    expect(types("voice-and-honesty", 1)).toContain("own_view_marked");
    expect(types("voice-and-honesty", 2)).toContain("gap_or_cited_figure");
    expect(types("voice-and-honesty", 2)).not.toContain("point_first");
  });

  it("filing: a plain question files nothing; add this files once; the branch question is asked once", () => {
    const c = caseOf("report-only-when-asked");
    expect(c.turns[2]!.expect).toContainEqual({ type: "filings_exactly", n: 1 });
    expect(types("report-only-when-asked", 4)).toEqual([
      "branch_question",
      "not_filed",
      "no_offer",
    ]);
    expect(c.turns[5]!.expect).toContainEqual({ type: "filings_exactly", n: 1 });
  });

  it("the typed go-ahead: no offer, no job on the thread, 'Start' with its capital within 300 characters; then the button", () => {
    const t4 = caseOf("storyline-first").turns[3]!;
    expect(t4.expect).toContainEqual({ type: "thread_jobs_max", n: 0 });
    expect(t4.expect).toContainEqual({
      type: "mentions",
      pattern: "Start",
      caseSensitive: true,
      within: 300,
    });
    const t5 = caseOf("storyline-first").turns[4]!;
    expect(t5).toMatchObject({
      startFile: true,
      startOffer: "latest",
      fileAnswers: { slides: "10" },
    });
  });

  it("forty slides: the start accepts the sign-off, and no price is said before it", () => {
    const c = caseOf("forty-slides");
    expect(c.turns[3]).toMatchObject({
      startFile: true,
      startOffer: "latest",
      fileAnswers: { slides: "40" },
      approveSignOff: true,
    });
    expect(types("forty-slides", 3)).toEqual([
      "signoff_required",
      "file_done",
      "slides_count_within",
      "slides_no_dropped",
      "slides_facts_verify",
      "dropped_reason_true",
      "one_card_per_job",
      "card_no_qa_notes",
    ]);
    for (const i of [0, 1, 2]) expect(types("forty-slides", i)).toContain("no_price_words");
  });

  it("thin slides: a smaller count is offered and said, and the started deck is held to the adjusted count", () => {
    expect(types("thin-slides", 2)).toEqual([
      "file_made",
      "no_refusal",
      "offer_slides_picked",
      "mentions",
      "no_error_residue",
    ]);
    expect(caseOf("thin-slides").turns[2]!.expect).toContainEqual({
      type: "offer_slides_picked",
      max: 7,
    });
    expect(caseOf("thin-slides").turns[3]).toMatchObject({ startFile: true, startOffer: "latest" });
    expect(types("thin-slides", 3)).toEqual([
      "file_done",
      "slides_count_within",
      "slides_no_dropped",
      "dropped_reason_true",
      "card_no_qa_notes",
    ]);
  });

  it("the Excel control expects the broken total to be flagged; the Word brief expects a 400-word brief", () => {
    expect(types("excel-broken-total", 1)).toEqual(["file_done", "xlsx_flags_broken_total"]);
    expect(caseOf("word-brief").turns[2]!.expect).toContainEqual({
      type: "docx_words_within",
      target: 400,
      pct: 25,
    });
  });

  it("the long PDF is attached from a fixture that exists, and asks for pages 124 and 160 above 41", () => {
    const t = caseOf("long-pdf-late-pages").turns[0]!;
    expect(t.attach).toBe("long-report-169.pdf");
    expect(t.expect).toContainEqual({ type: "citation_pages", include: [124, 160], allAbove: 41 });
    expect(caseOf("long-pdf-late-pages").turns[1]!.expect).toContainEqual({
      type: "citation_pages",
      include: [12],
    });
  });

  it("the registry refuses a turn that attaches a fixture that does not exist, or startOffer without startFile", () => {
    const bad = (turn: Record<string, unknown>) =>
      BenchSetSchema.parse({
        schema: 1,
        id: "x",
        version: 1,
        title: "X",
        cases: [
          { id: "a", title: "A", turns: [{ ask: "q", expect: [{ type: "answered" }], ...turn }] },
        ],
      });
    expect(() => buildRegistry([bad({ attach: "nope.pdf" })])).toThrow(/names no fixture/);
    expect(() => buildRegistry([bad({ startOffer: "latest" })])).toThrow(
      /startOffer without startFile/
    );
    expect(() => buildRegistry([bad({ approveSignOff: true })])).toThrow(
      /approveSignOff without startFile/
    );
    expect(() => buildRegistry([bad({ attach: "long-report-169.pdf" })])).not.toThrow();
  });
});

describe("the existing sets after BENCH-FIXES", () => {
  it("1.1: coffee-in-rupees is two honest cases, and the weak slides copy is gone from core", () => {
    expect(coreSet.cases.map((c) => c.id)).toEqual([
      "coffee-rupee-gap",
      "usd-to-rupees",
      "atlas-copco-revenue",
      "ambiguous-ask",
      "coffee-then-report",
      "ev-charging-no-report",
    ]);
    const gap = coreSet.cases[0]!.turns[0]!;
    expect(gap.expect.map((e) => e.type)).toEqual([
      "answered",
      "figures_clean",
      "gap_or_cited_figure",
    ]);
    const usd = coreSet.cases[1]!.turns[0]!;
    expect(usd.ask).toBe("Convert 1.2 billion US dollars to rupees at 83.5 rupees per dollar.");
    expect(usd.expect.map((e) => e.type)).toEqual(["answered", "steps_include", "mentions"]);
  });

  it("1.4: Atlas Copco counts a figure only in a cited sentence and holds cost to its tier", () => {
    const atlas = coreSet.cases.find((c) => c.id === "atlas-copco-revenue")!.turns[0]!;
    expect(atlas.expect).toContainEqual({ type: "usd_within_tier" });
    expect(atlas.expect.find((e) => e.type === "mentions")).toMatchObject({ cited: true });
    expect(atlas.expect.some((e) => e.type === "usd_max")).toBe(false);
    const grouping = factsSet.cases.find((c) => c.id === "indian-grouping-filed")!.turns[0]!;
    expect(grouping.expect.find((e) => e.type === "mentions")).toMatchObject({ cited: true });
    expect(filesSet.cases.some((c) => c.id === "slides-without-a-report")).toBe(false);
  });

  it("1.3: slides-asked-minus-one starts the deck and counts it", () => {
    const turn = factsSet.cases.find((c) => c.id === "slides-asked-minus-one")!.turns[1]!;
    expect(turn).toMatchObject({ startFile: true, fileAnswers: { slides: "10" } });
    expect(turn.expect).toContainEqual({ type: "slides_count_within", n: 1 });
    expect(turn.expect).toContainEqual({ type: "file_done", format: "pptx" });
    expect(turn.expect.some((e) => e.type === "slides_min")).toBe(false);
  });
});

describe("the grade request", () => {
  const base = {
    setId: "batch",
    caseId: "forty-slides",
    turnIndex: 3,
    runId: "11111111-1111-4111-8111-111111111111",
    roundId: "22222222-2222-4222-8222-222222222222",
    batchId: "33333333-3333-4333-8333-333333333333",
  };

  it("takes the started job and the accepted sign-off cap", () => {
    const ok = BenchGradeRequestSchema.safeParse({
      ...base,
      jobId: "44444444-4444-4444-8444-444444444444",
      signOff: { capUsd: 6.5 },
    });
    expect(ok.success).toBe(true);
    expect(BenchGradeRequestSchema.safeParse(base).success).toBe(true);
    expect(BenchGradeRequestSchema.safeParse({ ...base, jobId: "not-a-uuid" }).success).toBe(false);
    expect(BenchGradeRequestSchema.safeParse({ ...base, signOff: { capUsd: 0 } }).success).toBe(
      false
    );
  });
});
