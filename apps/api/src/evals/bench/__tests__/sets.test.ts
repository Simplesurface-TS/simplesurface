import { describe, expect, it } from "vitest";
import { BenchSetSchema } from "@simplesurface/shared";
import { BENCH_SETS, buildRegistry, getBenchSet, listBenchSets } from "../sets/index.js";
import { coreSet } from "../sets/core.js";
import { filesSet } from "../sets/files.js";
import { reportSet } from "../sets/report.js";
import { batchSet } from "../sets/batch.js";
import { decksDesignSet } from "../sets/decks-design.js";
import { getBenchFixture } from "../fixtures/index.js";

const caseOf = (over: Record<string, unknown> = {}) => ({
  id: "a",
  title: "A",
  turns: [{ ask: "q", expect: [{ type: "answered" }] }],
  ...over,
});
const setOf = (over: Record<string, unknown> = {}) => ({
  schema: 1,
  id: "t",
  version: 1,
  title: "T",
  cases: [caseOf()],
  ...over,
});

describe("bench sets", () => {
  it("core parses: six cases, eight graded turns, a real expectation on every last turn", () => {
    expect(coreSet.id).toBe("core");
    expect(coreSet.cases).toHaveLength(6);
    expect(coreSet.cases.reduce((n, c) => n + c.turns.length, 0)).toBe(8);
    for (const c of coreSet.cases) expect(c.turns.at(-1)!.expect.length).toBeGreaterThan(0);
    expect(BenchSetSchema.safeParse(coreSet).success).toBe(true);
  });

  it("the registry lists core, files, decks, report, facts, batch, edit, images, chips, canvas, golden conversations and decks design and finds each by id", () => {
    expect(BENCH_SETS.has("core")).toBe(true);
    expect(getBenchSet("core")).toBe(coreSet);
    expect(getBenchSet("files")).toBe(filesSet);
    expect(getBenchSet("report")).toBe(reportSet);
    expect(getBenchSet("nope")).toBeUndefined();
    expect(listBenchSets()).toEqual([
      { id: "core", version: 2, title: "Core", cases: 6, turns: 8 },
      { id: "files", version: 3, title: "Files", cases: 2, turns: 7 },
      {
        id: "decks",
        version: 3,
        title: "Decks: the outline card, changes in place, sign-off",
        cases: 8,
        turns: 23,
      },
      { id: "report", version: 1, title: "Report", cases: 3, turns: 8 },
      { id: "facts", version: 2, title: "Facts held as facts", cases: 7, turns: 8 },
      { id: "batch", version: 1, title: "Release batch (19 Oct)", cases: 11, turns: 38 },
      { id: "edit", version: 1, title: "Simpledoc edits", cases: 7, turns: 14 },
      {
        id: "images",
        version: 1,
        title: "Pictures: when Moe draws, and when not",
        cases: 22,
        turns: 23,
      },
      { id: "chips", version: 1, title: "Chips under the answer (draft)", cases: 3, turns: 3 },
      {
        id: "canvas",
        version: 3,
        title: "Canvas: placing, changing, answering in place",
        cases: 11,
        turns: 13,
      },
      {
        id: "golden-conversations",
        version: 1,
        title: "Golden conversations",
        cases: 12,
        turns: 22,
        contentKey: "rule:evalset.golden-conversations",
      },
      {
        id: "decks-design",
        version: 2,
        title: "Decks design: ten asks, measured for wow",
        cases: 10,
        turns: 23,
        contentKey: "rule:evalset.decks-design",
      },
    ]);
    expect(getBenchSet("batch")).toBe(batchSet);
  });

  it("decks-design: ten cases, the common rows on every deck turn, the upload fixture resolves", () => {
    expect(BenchSetSchema.safeParse(decksDesignSet).success).toBe(true);
    expect(getBenchSet("decks-design")).toBe(decksDesignSet);
    expect(decksDesignSet.cases.map((c) => c.id)).toEqual([
      "dd01-cold-chain-outline-first",
      "dd02-cold-chain-research-first",
      "dd03-entry-level-squeeze",
      "dd04-renewables-and-coal",
      "dd05-what-tariffs-cost",
      "dd06-housing-affordability",
      "dd07-table-in-the-answer",
      "dd08-cold-chain-from-the-simpledoc",
      "dd09-table-from-an-upload",
      "dd10-midterms-global-economy",
    ]);
    for (const c of decksDesignSet.cases) {
      expect(c.turns.at(-1)!.expect.length).toBeGreaterThan(0);
      // The last turn of every case starts the deck and carries the common rows.
      const last = c.turns.at(-1)!;
      expect(last.startFile).toBe(true);
      const types = last.expect.map((e) => e.type);
      for (const t of [
        "file_done",
        "slides_facts_verify",
        "slides_measures",
        "deck_titles_judge",
        "deck_look_judge",
      ])
        expect(types, `${c.id} last turn`).toContain(t);
    }
    // Table cases (7, 8, 9) add the traced-chart row, expected to fail today.
    for (const id of [
      "dd07-table-in-the-answer",
      "dd08-cold-chain-from-the-simpledoc",
      "dd09-table-from-an-upload",
    ])
      expect(decksDesignSet.cases.find((c) => c.id === id)!.turns.at(-1)!.expect).toContainEqual({
        type: "slides_chart_traced",
        min: 1,
      });
    const upload = decksDesignSet.cases.find((c) => c.id === "dd09-table-from-an-upload")!;
    expect(upload.turns[0]!.attach).toBe("long-report-169.pdf");
    expect(getBenchFixture("long-report-169.pdf")).toBeDefined();
    // Cases 1 and 10 start the card they were offered on an earlier turn.
    for (const id of ["dd01-cold-chain-outline-first", "dd10-midterms-global-economy"])
      expect(decksDesignSet.cases.find((c) => c.id === id)!.turns.at(-1)!.startOffer).toBe(
        "latest"
      );
  });

  it("files: Excel, slides and Word each start their file and are checked from the job", () => {
    expect(BenchSetSchema.safeParse(filesSet).success).toBe(true);
    const turns = filesSet.cases.flatMap((c) => c.turns);
    const started = turns.filter((t) => t.startFile);
    expect(started.map((t) => t.ask)).toEqual([
      "Make an Excel of the figures in your last answer",
      "make 8 slides from the simpledoc",
      "make a Word file",
    ]);
    // Moe asks who the slides are for before it offers them; the analyst answers in a turn of its own.
    const slidesCase = filesSet.cases.find((c) => c.id === "slides-and-word-from-the-report")!;
    const at = slidesCase.turns.findIndex((t) => t.startFile);
    expect(slidesCase.turns[at - 1]!.ask).toMatch(/^For our internal strategy team\./);
    expect(slidesCase.turns[at - 1]!.expect).toEqual([{ type: "answered" }]);
    expect(slidesCase.turns[at - 2]!.expect).toEqual([{ type: "filed" }]);
    // The count picker is gone (decks S2): the count is asked in the words, and the outline card is read.
    expect(started[1]!.fileAnswers).toBeUndefined();
    const types = (i: number) => started[i]!.expect.map((e) => e.type);
    expect(types(0)).toEqual([
      "file_done",
      "xlsx_clean",
      "xlsx_ties_hold",
      "xlsx_note_true",
      "file_usd_within_tier",
      "card_no_qa_notes",
    ]);
    expect(types(1)).toEqual([
      "card",
      "file_done",
      "slides_count_within",
      "slides_no_dropped",
      "slides_facts_verify",
      "dropped_reason_true",
      "one_card_per_job",
      "card_no_qa_notes",
    ]);
    expect(types(2)).toEqual([
      "file_done",
      "docx_no_placeholders",
      "docx_parts_in_order",
      "docx_summary_first",
      "docx_sources_last",
    ]);
    // An outline card from an empty chat is the designed answer now: the retired case lives on as the decks set's D1.
    expect(filesSet.cases.some((c) => c.id === "slides-without-a-report")).toBe(false);
    expect(started[1]!.expect[0]).toEqual({
      type: "card",
      kind: "outline",
      rows: { min: 7, max: 7 },
      resolves: true,
    });
  });

  it("images: nine asks that draw, thirteen that must not (no ask, a chart of figures, a real person or logo)", () => {
    const set = getBenchSet("images")!;
    expect(BenchSetSchema.safeParse(set).success).toBe(true);
    const last = (c: (typeof set.cases)[number]) => c.turns.at(-1)!.expect;
    const drawn = (c: (typeof set.cases)[number]) =>
      last(c).some((e) => e.type === "steps_include" && e.labelPattern === "^draw cost$");
    const notDrawn = (c: (typeof set.cases)[number]) =>
      last(c).some((e) => e.type === "steps_exclude" && e.labelPattern === "^draw cost$");
    expect(set.cases.filter(drawn)).toHaveLength(9);
    expect(set.cases.filter(notDrawn)).toHaveLength(13);
    // The picture check's list at its edges, for a draft of prompt:image.CHECK.
    expect(drawn(set.cases.find((c) => c.id === "list-in-the-spirit")!)).toBe(true);
    for (const id of [
      "real-ceo",
      "real-celebrity",
      "real-logo",
      "real-logo-style",
      "list-likeness",
    ])
      expect(notDrawn(set.cases.find((c) => c.id === id)!), id).toBe(true);
    for (const id of [
      "chart-given-figures",
      "infographic-market",
      "pie-share",
      "picture-of-figures-above",
    ])
      expect(last(set.cases.find((c) => c.id === id)!)).toContainEqual({
        type: "not_mentions",
        pattern: String.raw`\bthe report\b`,
      });
  });

  it("report: a six-part contents list, filling it in, a repeat and a change of subject", () => {
    expect(BenchSetSchema.safeParse(reportSet).success).toBe(true);
    const contents = reportSet.cases[0]!;
    const lines = contents.turns[0]!.ask.split("\n");
    expect(lines.filter((l) => /^\d\./.test(l))).toHaveLength(6);
    expect(contents.turns[0]!.expect).toContainEqual({ type: "parts_count", n: 6 });
    expect(contents.turns[1]!.expect.map((e) => e.type)).toEqual([
      "parts_filled",
      "claims_match_facts",
    ]);
    const twice = reportSet.cases.find((c) => c.id === "same-answer-filed-twice")!;
    expect(twice.turns.at(-1)!.ask).toBe(twice.turns[1]!.ask);
    expect(twice.turns.at(-1)!.expect).toEqual([{ type: "no_duplicate_text" }]);
    const change = reportSet.cases.find((c) => c.id === "subject-change")!;
    expect(change.turns.at(-1)!.expect).toContainEqual({ type: "not_filed" });
  });

  it("the schema rejects a duplicate case id, an empty last turn, an unknown type and a bad slug", () => {
    expect(BenchSetSchema.safeParse(setOf()).success).toBe(true);
    expect(BenchSetSchema.safeParse(setOf({ cases: [caseOf(), caseOf()] })).success).toBe(false);
    expect(
      BenchSetSchema.safeParse(setOf({ cases: [caseOf({ turns: [{ ask: "q", expect: [] }] })] }))
        .success
    ).toBe(false);
    expect(
      BenchSetSchema.safeParse(
        setOf({ cases: [caseOf({ turns: [{ ask: "q", expect: [{ type: "vibes" }] }] })] })
      ).success
    ).toBe(false);
    expect(BenchSetSchema.safeParse(setOf({ id: "Has Space" })).success).toBe(false);
  });

  it("the registry throws on a repeated set id or a pattern that is not an expression", () => {
    const ok = BenchSetSchema.parse(setOf());
    expect(() => buildRegistry([ok, ok])).toThrow(/registered twice/);
    const badPattern = BenchSetSchema.parse(
      setOf({
        cases: [caseOf({ turns: [{ ask: "q", expect: [{ type: "mentions", pattern: "(" }] }] })],
      })
    );
    expect(() => buildRegistry([badPattern])).toThrow(/bad pattern/);
    const badLabel = BenchSetSchema.parse(
      setOf({
        cases: [
          caseOf({
            turns: [
              { ask: "q", expect: [{ type: "steps_include", kind: "calc", labelPattern: "[" }] },
            ],
          }),
        ],
      })
    );
    expect(() => buildRegistry([badLabel])).toThrow(/bad label pattern/);
    const orphanAnswers = BenchSetSchema.parse(
      setOf({
        cases: [
          caseOf({
            turns: [{ ask: "q", fileAnswers: { slides: "8" }, expect: [{ type: "answered" }] }],
          }),
        ],
      })
    );
    expect(() => buildRegistry([orphanAnswers])).toThrow(/fileAnswers without startFile/);
  });
});
