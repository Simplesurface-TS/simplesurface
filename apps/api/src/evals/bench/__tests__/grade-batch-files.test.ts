// The file, slide, Word and citation checks of the batch of 19 Oct. Pure fixtures: a job row, an offer row, a plan, a
// report with tables and charts, an answer with cited passages. Each type has a passing and a failing case.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { BenchExpectation } from "@simplesurface/shared";
import { documentMap } from "@simplesurface/simpledoc";
import type { FileOutcome } from "../../../file-maker/outcome.js";
import { readFacts } from "../../../slide-maker/facts.js";
import { deckMeasures, measuresLine } from "../../../slide-maker/measures.js";
import { sampleFacts } from "../../../slide-maker/__tests__/fake-model.js";
import type { PlanFile } from "../../../slide-maker/types.js";
import { chartsOf, type PlanVerdict } from "../file-evidence.js";
import { grade, type GradeCitation, type GradeInput } from "../grade.js";
import { tablesOf } from "../report-tables.js";
import { input, jobFile, offerFile } from "./fixtures.js";

const one = (i: GradeInput, e: BenchExpectation) => {
  const r = grade(i, [e]);
  return r.checks.find((c) => c.type === e.type)!;
};

const outcome = (over: Record<string, unknown> = {}) => ({
  asked: 8,
  made: 8,
  countNote: null,
  untraced: [],
  dropped: [],
  ...over,
});
const slides = (o: Record<string, unknown> | null, over = {}) =>
  input({ files: [jobFile("pptx", { detail: o ? { outcome: o } : {}, ...over })] });

describe("dropped_reason_true", () => {
  const drop = (
    cause: unknown,
    why = "its writer typed a figure that is in none of the sources"
  ) => ({
    headline: "Market size",
    why,
    ...(cause === undefined ? {} : { cause }),
  });

  it("passes with no dropped slide", () => {
    expect(one(slides(outcome()), { type: "dropped_reason_true" })).toMatchObject({ pass: true });
  });

  it("passes a dropped slide whose cause is named and whose words match", () => {
    const r = one(
      slides(
        outcome({
          dropped: [drop("typed_figure")],
          countNote: "1 planned slide was left out because its writer typed a figure.",
        })
      ),
      { type: "dropped_reason_true" }
    );
    expect(r.pass).toBe(true);
    expect(r.detail).toMatch(/typed_figure/);
  });

  it("passes 'facts do not support' only for the no_fact cause", () => {
    const words = "its facts do not support it as planned";
    expect(
      one(
        slides(
          outcome({
            dropped: [drop("no_fact", words)],
            countNote: `1 slide was left out because ${words}.`,
          })
        ),
        {
          type: "dropped_reason_true",
        }
      ).pass
    ).toBe(true);
    const wrong = one(slides(outcome({ dropped: [drop("chart_sum", words)] })), {
      type: "dropped_reason_true",
    });
    expect(wrong.pass).toBe(false);
    expect(wrong.detail).toMatch(/says the facts do not support it, but the cause is chart_sum/);
  });

  it("fails a count note that blames the facts when not every cause is no_fact", () => {
    const r = one(
      slides(
        outcome({
          dropped: [drop("no_fact"), drop("typed_figure")],
          countNote:
            "2 planned slides were left out because their facts do not support them as planned.",
        })
      ),
      { type: "dropped_reason_true" }
    );
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/count note/);
  });

  it("fails safe when a dropped slide has no cause recorded (an older job or a maker that does not set it)", () => {
    const r = one(slides(outcome({ dropped: [drop(undefined)] })), { type: "dropped_reason_true" });
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/no cause recorded/);
    expect(
      one(slides(outcome({ dropped: [drop("nonsense")] })), { type: "dropped_reason_true" }).detail
    ).toMatch(/no cause recorded/);
  });

  it("says why when there is no deck or no outcome", () => {
    expect(one(input(), { type: "dropped_reason_true" }).detail).toBe("no pptx file this turn");
    expect(one(slides(null), { type: "dropped_reason_true" }).detail).toMatch(/no outcome/);
  });
});

describe("offer_slides_picked", () => {
  const offer = (picked: string, id = "slides", label = "How many slides") =>
    offerFile("pptx", { questions: [{ id, label, picked }] });

  it("passes a pick at or under max, fails above it", () => {
    expect(one(input({ files: [offer("7")] }), { type: "offer_slides_picked", max: 7 }).pass).toBe(
      true
    );
    const r = one(input({ files: [offer("8")] }), { type: "offer_slides_picked", max: 7 });
    expect(r.pass).toBe(false);
    expect(r.detail).toBe("the offer picked 8 slides (at most 7)");
  });

  it("finds the question by its label too, and says when there is none", () => {
    expect(
      one(input({ files: [offer("5", "count", "How many slides?")] }), {
        type: "offer_slides_picked",
        max: 7,
      }).pass
    ).toBe(true);
    expect(
      one(input({ files: [offerFile("pptx", { questions: [] })] }), {
        type: "offer_slides_picked",
        max: 7,
      }).detail
    ).toMatch(/no slide-count question/);
    expect(one(input(), { type: "offer_slides_picked", max: 7 }).detail).toMatch(/no slide offer/);
  });
});

describe("report_chart_traced", () => {
  const cell = (text: string) => ({
    type: "tableCell",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });
  const row = (...cells: string[]) => ({ type: "tableRow", content: cells.map(cell) });
  const table = (tid: string, rows: string[][]) => ({
    type: "table",
    attrs: { tid },
    content: rows.map((r) => row(...r)),
  });
  const doc = (blocks: unknown[]) => ({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 2, sid: "s1" },
        content: [{ type: "text", text: "Segments" }],
      },
      ...blocks,
    ],
  });
  const reportOfDoc = (d: unknown): NonNullable<GradeInput["report"]> => ({
    markdown: "# Report",
    parts: [],
    map: documentMap(d),
    tables: tablesOf(d),
  });
  const chart = (tableId: string | null) => ({
    type: "chart",
    attrs: { cid: "c1", tableId, title: "Split" },
  });

  it("passes a chart drawn from a table whose rows all carry citations", () => {
    const d = doc([
      table("t1", [
        ["Type", "Share"],
        ["Instant [1]", "40%"],
        ["Roast [2]", "35%"],
      ]),
      chart("t1"),
    ]);
    expect(
      one(input({ report: reportOfDoc(d) }), { type: "report_chart_traced", min: 1 })
    ).toMatchObject({
      pass: true,
    });
  });

  it("fails a row with no citation, an unknown table, no table, and too few charts", () => {
    const uncited = doc([
      table("t1", [
        ["Type", "Share"],
        ["Instant [1]", "40%"],
        ["Roast", "35%"],
      ]),
      chart("t1"),
    ]);
    expect(
      one(input({ report: reportOfDoc(uncited) }), { type: "report_chart_traced", min: 1 }).detail
    ).toMatch(/row 2 of its table carries no citation/);
    const unknown = doc([
      table("t1", [
        ["a", "b"],
        ["x [1]", "1"],
      ]),
      chart("t9"),
    ]);
    expect(
      one(input({ report: reportOfDoc(unknown) }), { type: "report_chart_traced", min: 1 }).detail
    ).toMatch(/which is not in the simpledoc/);
    const none = doc([
      table("t1", [
        ["a", "b"],
        ["x [1]", "1"],
      ]),
      chart(null),
    ]);
    expect(
      one(input({ report: reportOfDoc(none) }), { type: "report_chart_traced", min: 1 }).detail
    ).toMatch(/drawn from no table/);
    const nochart = doc([
      table("t1", [
        ["a", "b"],
        ["x [1]", "1"],
      ]),
    ]);
    expect(
      one(input({ report: reportOfDoc(nochart) }), { type: "report_chart_traced", min: 1 }).detail
    ).toMatch(/0 charts/);
    expect(one(input(), { type: "report_chart_traced", min: 1 }).detail).toBe(
      "the thread has no simpledoc"
    );
  });
});

describe("slides_chart_traced", () => {
  const clean: PlanVerdict = { facts: [], labels: [], consistency: [] };
  const chartEv = (over = {}) => ({
    slide: 3,
    type: "column",
    title: "Split by type",
    values: 3,
    withFact: 3,
    traced: true,
    ...over,
  });
  const deck = (charts: ReturnType<typeof chartEv>[] | null, verdict: PlanVerdict | null = clean) =>
    input({ files: [jobFile("pptx", { charts, planVerdict: verdict, slides: 8 })] });

  it("passes charts with a fact for every value and a clean plan", () => {
    expect(one(deck([chartEv()]), { type: "slides_chart_traced", min: 1 })).toMatchObject({
      pass: true,
      detail: "1 chart block, every value traced to a fact; the plan's facts verify",
    });
  });

  it("fails too few charts, an untraced value, and a failing plan", () => {
    expect(one(deck([]), { type: "slides_chart_traced", min: 1 }).detail).toMatch(
      /0 chart blocks in the plan \(needs 1\)/
    );
    const bare = one(deck([chartEv({ values: 3, withFact: 2, traced: false })]), {
      type: "slides_chart_traced",
      min: 1,
    });
    expect(bare.pass).toBe(false);
    expect(bare.detail).toMatch(/slide 3: chart "Split by type" has 1 of 3 values with no fact/);
    const failing = one(
      deck([chartEv()], { facts: ["slide 3: a fact failed"], labels: [], consistency: [] }),
      { type: "slides_chart_traced", min: 1 }
    );
    expect(failing.pass).toBe(false);
    expect(failing.detail).toMatch(/1 failure in the plan's facts/);
    expect(one(deck(null, null), { type: "slides_chart_traced", min: 1 }).pass).toBe(false);
  });

  it("chartsOf reads a stored plan: a value with no fact in the plan's facts is not traced", () => {
    const refs = [...readFacts(sampleFacts()).figures.keys()];
    expect(refs.length).toBeGreaterThan(1);
    const point = (label: string, ref: string) => ({ label, value: { ref } });
    const plan = (blocks: unknown[]): PlanFile => ({
      facts: sampleFacts(),
      plan: {
        version: 1,
        title: "T",
        reader: null,
        question: null,
        date: "1 January 2026",
        asked: null,
        sections: [],
        slides: [{ section: "S", summary: false, planned: {} as never, slide: { blocks } }],
        countNote: null,
        dropped: [],
        untraced: [],
        problems: [],
      },
    });
    const good = chartsOf(
      plan([
        {
          type: "column",
          title: "A",
          series: [{ points: [point("a", refs[0]!), point("b", refs[1]!)] }],
        },
      ])
    );
    expect(good).toEqual([
      { slide: 2, type: "column", title: "A", values: 2, withFact: 2, traced: true },
    ]);
    const bad = chartsOf(
      plan([{ type: "donut", title: "B", parts: [point("a", refs[0]!), point("b", "Z9:n99")] }])
    );
    expect(bad[0]).toMatchObject({ values: 2, withFact: 1, traced: false });
    // A chart drawn from a report table has no values of its own; it counts when it names the table.
    expect(chartsOf(plan([{ type: "column", title: "C", from_table: "t1" }]))[0]).toMatchObject({
      values: 0,
      traced: true,
    });
    // Blocks that are not charts are left out.
    expect(chartsOf(plan([{ type: "points", items: [] }]))).toEqual([]);
  });
});

describe("xlsx_note_true", () => {
  const untraced = [{ where: "P&L!C12", label: "Revenue FY25", value: 1234 }];
  const result = (u = untraced): FileOutcome =>
    ({
      outcome: "problems-left",
      untraced: u,
      problemsLeft: [],
      spentUsd: 0.2,
      rounds: [],
      stopNote: null,
      answers: [1],
      notes: [],
    }) as FileOutcome;
  const xlsx = (cardLine: string | null, u = untraced, extra: Partial<GradeInput> = {}) =>
    input({ files: [jobFile("xlsx", { detail: { result: result(u) }, cardLine })], ...extra });

  it("passes when the card's count is the result's and none of the figures is in the chat", () => {
    const r = one(
      xlsx("Made. 1 figure couldn't be traced to a source: Revenue FY25 (sheet P&L, C12)."),
      {
        type: "xlsx_note_true",
      }
    );
    expect(r.pass).toBe(true);
    expect(
      one(xlsx("Made. The checks found nothing to fix.", []), { type: "xlsx_note_true" }).pass
    ).toBe(true);
  });

  it("reads the card's plain wording too: 1 figure has no source", () => {
    const r = one(xlsx("Made. 1 figure has no source: Revenue FY25 (sheet P&L, C12)."), {
      type: "xlsx_note_true",
    });
    expect(r.pass).toBe(true);
    const two = one(xlsx("Made. 2 figures have no source: A; B."), { type: "xlsx_note_true" });
    expect(two.detail).toBe("the card says 2 untraced, the result lists 1");
  });

  it("fails a card that claims more or fewer than the result lists", () => {
    const r = one(xlsx("Made. 2 figures couldn't be traced to a source: A; B."), {
      type: "xlsx_note_true",
    });
    expect(r.pass).toBe(false);
    expect(r.detail).toBe("the card says 2 untraced, the result lists 1");
    expect(one(xlsx("Made."), { type: "xlsx_note_true" }).detail).toBe(
      "the card says 0 untraced, the result lists 1"
    );
  });

  it("fails a figure listed as untraced that the report or the answers hold (Indian grouping read alike)", () => {
    const card = "Made. 1 figure couldn't be traced to a source: Revenue FY25.";
    const inAnswer = one(xlsx(card, untraced, { threadText: "Revenue was 1,234 crore in FY25." }), {
      type: "xlsx_note_true",
    });
    expect(inAnswer.pass).toBe(false);
    expect(inAnswer.detail).toMatch(/is in the simpledoc or the answers, yet listed as untraced/);
    const indian = [{ where: "P&L!C12", label: "Revenue", value: 1071174 }];
    expect(
      one(
        xlsx("Made. 1 figure couldn't be traced to a source: Revenue.", indian, {
          threadText: "Rs 10,71,174 crore",
        }),
        {
          type: "xlsx_note_true",
        }
      ).pass
    ).toBe(false);
  });
});

describe("file_usd_within_tier", () => {
  it("holds an Excel job to the cap stored on its row (the tier's maker cap when it started)", () => {
    // An Excel job's row carries its maker cap (lib/file-jobs.ts detail.capUsd, read through jobCapUsd): the grader
    // reads that one source, so an edited setting:maker.*_cap_cents grades against what the job ran under.
    const spent = (usd: number, tier: "casual" | "serious", capUsd: number) =>
      input({ tier, files: [jobFile("xlsx", { spentUsd: usd, capUsd })] });
    expect(one(spent(0.45, "casual", 0.5), { type: "file_usd_within_tier" }).pass).toBe(true);
    expect(one(spent(0.6, "casual", 0.5), { type: "file_usd_within_tier" }).pass).toBe(false);
    expect(one(spent(0.6, "serious", 1.5), { type: "file_usd_within_tier" }).pass).toBe(true);
    expect(one(spent(1.6, "serious", 1.5), { type: "file_usd_within_tier" }).detail).toMatch(
      /against the serious tier's cap of \$1\.5000/
    );
    // A cap published at $2.25 grades a $2.00 job as within it (it was graded against $1.50 before).
    expect(one(spent(2, "serious", 2.25), { type: "file_usd_within_tier" }).pass).toBe(true);
  });

  it("holds a slides job to its own hard budget", () => {
    const deck = (usd: number) =>
      input({ files: [jobFile("pptx", { spentUsd: usd, capUsd: 0.5 })] });
    expect(one(deck(0.3), { type: "file_usd_within_tier" }).pass).toBe(true);
    expect(one(deck(0.7), { type: "file_usd_within_tier" }).pass).toBe(false);
    expect(one(input(), { type: "file_usd_within_tier" }).detail).toBe("no file job ran this turn");
  });
});

describe("docx_summary_first, docx_words_within, docx_sources_last", () => {
  const word = (headings: string[], text: string) =>
    input({ files: [jobFile("docx", { docxHeadings: headings, docxText: text })] });
  const body = (n: number) => Array.from({ length: n }, () => "word").join(" ");

  it("docx_summary_first reads the first heading", () => {
    expect(one(word(["Summary", "Market"], ""), { type: "docx_summary_first" }).pass).toBe(true);
    expect(one(word(["Key findings", "Market"], ""), { type: "docx_summary_first" }).pass).toBe(
      true
    );
    expect(one(word(["Market size", "Summary"], ""), { type: "docx_summary_first" }).pass).toBe(
      false
    );
    expect(one(word([], ""), { type: "docx_summary_first" }).detail).toBe(
      "the DOCX file has no heading"
    );
  });

  it("docx_words_within holds the count to target plus or minus pct", () => {
    expect(one(word([], body(400)), { type: "docx_words_within", target: 400, pct: 25 }).pass).toBe(
      true
    );
    expect(one(word([], body(300)), { type: "docx_words_within", target: 400, pct: 25 }).pass).toBe(
      true
    );
    expect(one(word([], body(299)), { type: "docx_words_within", target: 400, pct: 25 }).pass).toBe(
      false
    );
    const r = one(word([], body(520)), { type: "docx_words_within", target: 400, pct: 25 });
    expect(r.pass).toBe(false);
    expect(r.detail).toBe("520 words (needs 300 to 500, about 400)");
  });

  it("docx_sources_last needs a Sources or References heading last, with a line after it", () => {
    const text = "Summary\nOne.\nSources\n1. Mordor";
    expect(one(word(["Summary", "Sources"], text), { type: "docx_sources_last" })).toMatchObject({
      pass: true,
    });
    expect(
      one(word(["Summary", "References"], "Summary\nOne.\nReferences\n[1] A"), {
        type: "docx_sources_last",
      }).pass
    ).toBe(true);
    expect(
      one(word(["Sources", "Summary"], "Sources\n1. A\nSummary\nOne."), {
        type: "docx_sources_last",
      }).detail
    ).toMatch(/not sources/);
    expect(
      one(word(["Summary", "Sources"], "Summary\nOne.\nSources\n"), { type: "docx_sources_last" })
        .detail
    ).toMatch(/nothing after it/);
  });

  it("each says so when there is no Word file", () => {
    expect(one(input(), { type: "docx_summary_first" }).detail).toBe("no docx file this turn");
  });
});

describe("card_no_qa_notes", () => {
  const card = (cardLine: string | null) => input({ files: [jobFile("xlsx", { cardLine })] });

  it("passes a plain card line", () => {
    expect(
      one(card("Made. Every figure links to its source."), { type: "card_no_qa_notes" }).pass
    ).toBe(true);
    expect(one(card(null), { type: "card_no_qa_notes" }).detail).toBe("the card has no line");
  });

  it.each([
    "Made. 3 checks still fail: totals differ.",
    "Made. 2 figures couldn't be traced to a source: Revenue.",
    "Made. 20 totals couldn't be tied to the source.",
    "Made. 4 figures not traced.",
    "Made. 1 slide is flagged for a look.",
  ])("fails check wording: %s", (line) => {
    const r = one(card(line), { type: "card_no_qa_notes" });
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/the card carries check wording/);
  });

  it("says so when no job ran", () => {
    expect(one(input(), { type: "card_no_qa_notes" }).detail).toMatch(/no file job/);
  });
});

describe("signoff_required", () => {
  const deck = (over = {}) =>
    input({
      signOff: { capUsd: 6.5 },
      files: [
        offerFile("pptx", { signOffCapUsd: 6.5 }),
        jobFile("pptx", { signedCapUsd: 6.5, ...over }),
      ],
    });

  it("passes a start that accepted the cap the offer and the job record", () => {
    const r = one(deck(), { type: "signoff_required" });
    expect(r.pass).toBe(true);
    expect(r.detail).toBe("refused with a cap of $6.5000, started accepting it");
  });

  it("fails when the runner recorded no sign-off, or a different cap, or no job", () => {
    expect(one(input({ files: [jobFile("pptx")] }), { type: "signoff_required" }).detail).toMatch(
      /recorded no sign-off/
    );
    expect(one(deck({ signedCapUsd: 5 }), { type: "signoff_required" }).detail).toMatch(
      /signed at \$5\.0000/
    );
    expect(
      one(input({ signOff: { capUsd: 6.5 }, files: [offerFile("pptx", { signOffCapUsd: 7 })] }), {
        type: "signoff_required",
      }).pass
    ).toBe(false);
  });
});

describe("no_price_words", () => {
  const priced = (text: string, offerText = "") =>
    input({
      answer: { text, segments: [], toolCalls: [] },
      files: offerText ? [offerFile("pptx", { offerText })] : [],
    });

  it("passes an answer and an offer with no price", () => {
    expect(
      one(
        priced("Make 40 slides on specialty coffee.", "about 40 slides · Who reads it · Investors"),
        { type: "no_price_words" }
      ).pass
    ).toBe(true);
  });

  it.each([
    "That would cost $4.",
    "It runs about 30 cents.",
    "The price is low.",
    "Around 5 dollars.",
    "12¢ a slide",
  ])("fails a price in the answer: %s", (text) => {
    expect(one(priced(text), { type: "no_price_words" }).pass).toBe(false);
  });

  it("fails a price in the offer's words", () => {
    const r = one(priced("Here you go.", "about 40 slides, up to $6.50"), {
      type: "no_price_words",
    });
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/the offer says a price/);
  });
});

describe("citation_pages", () => {
  const cite = (id: string, page: number | null, text: string) => ({ id, page, text });
  const claim = (text: string, ...cites: ReturnType<typeof cite>[]): GradeCitation => ({
    claim: text,
    cites,
  });
  const withCites = (citations: GradeCitation[] | null) => input({ citations });

  const good = [
    claim(
      "Segment revenue was 4,210 million in 2025.",
      cite("F1.3", 124, "Page 124: Segment note. Segment revenue 4,210 million")
    ),
    claim(
      "Auditor fees were 1.8 million.",
      cite("F1.4", 160, "Page 160: Auditor fees 1.8 million for the year")
    ),
  ];

  it("passes when the pages named are cited, all above the line, and the figures are in the passages", () => {
    const r = one(withCites(good), { type: "citation_pages", include: [124, 160], allAbove: 41 });
    expect(r.pass).toBe(true);
    expect(r.detail).toMatch(/cited pages 124, 160/);
  });

  it("fails a page that is not cited, one at or below the line, and a passage with no page", () => {
    expect(
      one(withCites([good[0]!]), { type: "citation_pages", include: [124, 160] }).detail
    ).toMatch(/page 160 is not cited/);
    const low = [
      claim("Fees were 1.8 million.", cite("F1.1", 3, "Page 3: Contents. Segment note ... 124")),
    ];
    expect(
      one(withCites([...good, ...low]), { type: "citation_pages", allAbove: 41 }).detail
    ).toMatch(/page 3 is cited/);
    const unplaced = [
      claim("Fees were 1.8 million.", cite("S2.1", null, "Auditor fees 1.8 million")),
    ];
    expect(one(withCites(unplaced), { type: "citation_pages", allAbove: 41 }).detail).toMatch(
      /no page label \(S2\.1\)/
    );
  });

  it("fails a figure the cited passages do not hold", () => {
    const wrong = [
      claim(
        "Segment revenue was 9,999 million.",
        cite("F1.3", 124, "Page 124: Segment revenue 4,210 million")
      ),
    ];
    const r = one(withCites(wrong), { type: "citation_pages", include: [124] });
    expect(r.pass).toBe(false);
    expect(r.detail).toMatch(/states 9,999, which its cited passages \(F1\.3\) do not hold/);
  });

  it("reads Indian grouping and plain digits alike, and skips years", () => {
    const c = [
      claim(
        "Revenue in 2025 was 1071174 crore.",
        cite("F1.1", 87, "Page 87: Revenue 10,71,174 crore")
      ),
    ];
    expect(one(withCites(c), { type: "citation_pages", include: [87] }).pass).toBe(true);
  });

  it("fails when the record has no cited passages", () => {
    expect(one(withCites(null), { type: "citation_pages" }).detail).toBe(
      "the record has no cited passages"
    );
    expect(one(withCites([]), { type: "citation_pages" }).detail).toBe(
      "the answer cites no passage"
    );
  });
});

describe("slides_measures", () => {
  const plan = JSON.parse(
    readFileSync(
      new URL(
        "../../../slide-maker/__tests__/fixtures/phase0-walk/recheck-plan.json",
        import.meta.url
      ),
      "utf8"
    )
  ) as PlanFile;
  const measures = deckMeasures(plan, undefined, { commit: "test" });
  const deck = (m: typeof measures | null) =>
    input({
      files: [jobFile("pptx", { measures: m, readNote: m ? null : "no slide plan in the file" })],
    });

  it("with no thresholds it passes and carries the numbers", () => {
    const r = one(deck(measures), { type: "slides_measures" });
    expect(r.pass).toBe(true);
    expect(r.ungraded).toBeUndefined();
    expect(r.measures).toEqual(measures);
    expect(r.detail).toBe(measuresLine(measures));
  });

  it("passes when every named row reaches its minimum, fails (graded) when one does not", () => {
    expect(one(deck(measures), { type: "slides_measures", min: { r9: 2, r8: 1 } }).pass).toBe(true);
    const low = one(deck(measures), { type: "slides_measures", min: { r3: 1 } });
    expect(low.pass).toBe(false);
    expect(low.ungraded).toBeUndefined();
    expect(low.detail).toMatch(/^r3 0 \(needs 1\)/);
    expect(low.measures).toEqual(measures);
  });

  it("fails with the reason when the file's plan was not read, and when there is no deck", () => {
    expect(one(deck(null), { type: "slides_measures" })).toMatchObject({
      pass: false,
      detail: "no slide plan in the file",
    });
    expect(one(input(), { type: "slides_measures" }).pass).toBe(false);
  });
});
