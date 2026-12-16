/**
 * The slide maker's settings, rules and words, from fixed fixtures (the files area): the offer's slide counts and notes
 * (document-agents/pptx.ts), the slide prompts' framing lines (slide-maker/prompts.ts), the cover's kicker
 * (slide-maker/make.ts pagesOf), the calculated-figures source line (slide-maker/checks.ts), the headline cap on an
 * outline title (slide-maker/make.ts headlineFor), the claim word lists (slide-maker/claims.ts) and the Word file's
 * minimum.
 * Taken on the code before these moved to the store.
 */
import { docxAgent } from "../../../document-agents/docx.js";
import {
  chatSlidesQuestions,
  clampSlides,
  pptxAgent,
  slidesLimitNote,
} from "../../../document-agents/pptx.js";
import {
  DECK_CHAT,
  DECK_SOURCES,
  REPORT_MD,
  snapshotOf,
} from "../../../document-agents/__tests__/helpers.js";
import { addMaterial, deckMaterial } from "../../../document-agents/deck-material.js";
import { changesCutNote } from "../../../document-agents/deck-edit.js";
import { offerLine } from "../../../document-agents/make-file.js";
import { layoutContext } from "../../../slide-maker/checks.js";
import { comparisonDoubts, verifyFacts } from "../../../slide-maker/claims.js";
import {
  readFacts,
  type FactItem,
  type Facts,
  type FactsInput,
} from "../../../slide-maker/facts.js";
import { headlineFor, pagesOf } from "../../../slide-maker/make.js";
import { fillMessages, outlineMessages, type PlannedSlide } from "../../../slide-maker/prompts.js";
import { designKit } from "../../../slide-maker/skills.js";
import type { SlidePlan } from "../../../slide-maker/types.js";
import { json } from "./harness.js";

const ITEMS: FactItem[] = [
  {
    id: "S1.p1",
    sourceId: "S1",
    heading: "Market",
    text: "S1.p1: The market reached USD 4.2 billion [S1:n1] in 2025, up from USD 3.1 billion [S1:n2] in 2022.",
    refs: ["S1:n1", "S1:n2"],
    plain: "the market reached usd 4.2 billion in 2025",
  },
];
const FACTS = {
  title: "India cold chain",
  question: "How big is India's cold chain market, and who leads it?",
  answer: "The market is USD 4.2 billion [1].",
  sources: [{ id: "S1", title: "Cold chain report", url: "https://example.com/a", text: "" }],
  items: ITEMS,
} as unknown as Facts;
const BARE = { ...FACTS, question: undefined, answer: undefined } as unknown as Facts;
const SLIDE: PlannedSlide = {
  skeleton: "panel",
  blocks: ["column"],
  headline: "The market grew to {S1:n1} by 2025",
  from: ["S1.p1"],
};

/** The user message of a call (the system prompts are pinned by golden/slides). */
const user = (msgs: { role: string; content: unknown }[]) =>
  msgs.find((m) => m.role === "user")!.content as string;

/** A small cited source: two per cents of one kind, and a sentence longer than a headline holds. */
const INPUT: FactsInput = {
  title: "Pods",
  sources: [
    {
      id: "S1",
      title: "Pod market note",
      url: "https://www.example.org/pods",
      text: "## Growth\n\nGrowth was 40% in 2024. Exports rose 20% in 2024.\n\n## Retail\n\nDiscounters across the whole of Germany now sell private label coffee pods in nearly every one of their stores, at prices well under the brands, and shoppers keep switching to them every single year.",
    },
  ],
};

async function prompts(): Promise<Record<string, string>> {
  const kit = await designKit();
  const fill = (slide: PlannedSlide, more: Partial<Parameters<typeof fillMessages>[2]> = {}) =>
    user(
      fillMessages(FACTS, kit, {
        reader: "the board",
        slide,
        index: 1,
        total: 6,
        others: [],
        items: ITEMS,
        ...more,
      })
    );
  const rows = [
    { title: "Executive summary", sources: ["S1"] },
    { title: "The market doubled since 2022", sources: ["S1"], message: "change" as const },
    { title: "Two leaders hold half the market", sources: ["S1", "R2"] },
  ];
  return {
    outlineFirst: user(
      outlineMessages(FACTS, ITEMS, kit, { reader: "the board", rows, first: 1, last: 3 })
    ),
    outlineLater: user(
      outlineMessages(BARE, ITEMS, kit, { reader: null, rows, first: 2, last: 3 })
    ),
    fillPanel: fill(SLIDE, { others: ["1. Executive summary", "3. Leaders"] }),
    fillTwo: fill(
      { ...SLIDE, skeleton: "two", blocks: ["kpi_tiles", "points"] },
      { edit: "Make the headline shorter" }
    ),
    fillSummary: fill(
      { ...SLIDE, skeleton: "summary", blocks: ["kpi_tiles"] },
      { shown: ["S1:n1 = USD 4.2 billion"] }
    ),
    fillFull: user(
      fillMessages(BARE, kit, {
        reader: null,
        slide: { ...SLIDE, skeleton: "full", blocks: ["table"] },
        index: 0,
        total: 1,
        others: [],
        items: ITEMS,
      })
    ),
  };
}

const plan = (reader: string | null): SlidePlan => ({
  version: 1,
  title: "Coffee pods",
  reader,
  question: "Should we launch?",
  date: "13 October 2026",
  asked: null,
  sections: [],
  slides: [],
  countNote: null,
  dropped: [],
  untraced: [],
  problems: [],
});

/** Every text the cover prints. */
const coverTexts = (p: SlidePlan, facts: Facts) =>
  pagesOf(p, facts)[0]!.layout.elements.flatMap((e) =>
    e.kind === "text" ? e.lines.map((l) => l.runs.map((r) => r.text).join("")) : []
  );

export async function composeFiles(): Promise<Record<string, string>> {
  const snap = snapshotOf();
  // A part typed with no source behind it: the gate leaves it empty.
  const unsourced = snapshotOf(
    REPORT_MD.replace(
      "## 2 · Suppliers\n\nTo come",
      "## 2 · Our view\n\nWe think the market keeps growing."
    )
  );
  const facts = readFacts(INPUT);
  // The analyst's files (Phase 1 S3): a spreadsheet Moe read, stored as the chat's source, and a file he has not read.
  const FILES = [
    { documentId: "00000000-0000-4000-8000-0000000001b2", name: "Pod sales by brand.xlsx" },
    { documentId: "00000000-0000-4000-8000-0000000001c3", name: "Board pack.docx" },
  ];
  const withFiles = {
    messages: DECK_CHAT,
    report: null,
    sessionSources: [
      ...DECK_SOURCES,
      {
        sourceId: "s-sheet",
        url: "document://00000000-0000-4000-8000-0000000001b2",
        title: "Pod sales by brand.xlsx",
        bodyText:
          "| Brand | Units 2025 (m) |\n| --- | --- |\n| Nespresso | 412 |\n| Private label | 236 |",
        readStatus: "excerpt",
      },
    ],
  };

  const usd = {
    headline: "Growth stood at {S1:n1}",
    blocks: [{ type: "kpi_tiles", tiles: [{ value: { ref: "S1:n1" }, label: "Growth" }] }],
    facts: [{ ref: "S1:n1", label: "Growth", unit: "USD", period: "2024" }],
  };
  const less = {
    headline: "Growth was less than the {S1:n2} rise in exports",
    blocks: [{ type: "kpi_tiles", tiles: [{ value: { ref: "S1:n2" }, label: "Exports" }] }],
    facts: [{ ref: "S1:n1", label: "Growth rate" }],
  };
  const checks = readFacts(INPUT);

  return {
    // A deck's outline rows as the card shows them: what each is made from, and the flag on a row with nothing.
    "outline.txt": json(
      deckMaterial(
        { messages: DECK_CHAT, sessionSources: DECK_SOURCES, report: snap },
        [
          { title: "The market", from: { answers: [1], parts: ["Pricing"] } },
          { title: "Decisions", from: { answers: [9], parts: ["90-day decisions"] } },
          // A row in words (it names nothing): no flag, it is made from its title.
          { title: "Nothing", from: {} },
          // A row naming a file the workspace has none of: nothing to draw on.
          { title: "A lost file", from: { files: ["Nowhere.pdf"] } },
        ],
        "Coffee pods"
      ).rows.map((r) => ({ fromLabel: r.fromLabel, flag: r.flag }))
    ),
    // Phase 1 S2: a simpledoc part with words but no source behind any of them (the gate leaves it empty), on both cards.
    "outline-unsourced.txt": json([
      deckMaterial(
        { messages: DECK_CHAT, sessionSources: DECK_SOURCES, report: unsourced },
        [{ title: "Our view", from: { parts: ["Our view"] } }],
        "Coffee pods"
      ).rows[0]!.flag,
      addMaterial(
        { messages: DECK_CHAT, sessionSources: DECK_SOURCES, report: unsourced },
        [{ kind: "add", slide: 2, change: "Our view", from: { parts: ["Our view"] } }],
        "Coffee pods"
      ).rows.get(0)!.flag,
    ]),
    // Phase 1 S3: rows naming the analyst's files: one Moe read (stored), one he has not, on both cards.
    "outline-files.txt": json([
      ...deckMaterial(
        { ...withFiles, files: FILES },
        [
          { title: "Brands", from: { files: ["Pod sales by brand.xlsx"] } },
          { title: "The board", from: { files: ["Board pack.docx"] } },
        ],
        "Coffee pods"
      ).rows.map((r) => ({ fromLabel: r.fromLabel, flag: r.flag })),
      addMaterial(
        { ...withFiles, files: FILES },
        [{ kind: "add", slide: 2, change: "The board", from: { files: ["Board pack.docx"] } }],
        "Coffee pods"
      ).rows.get(0)!.flag,
    ]),
    // Write, then offer: a row naming the answer this turn is still writing (answer 4, its number-to-be).
    "outline-to-come.txt": json(
      deckMaterial(
        { messages: DECK_CHAT, sessionSources: DECK_SOURCES, report: null, answerToCome: 4 },
        [{ title: "The players", from: { answers: [4] } }],
        "Coffee pods"
      ).rows.map((r) => ({ fromLabel: r.fromLabel, flag: r.flag }))
    ),
    // Rows naming parts of answers by their headings (walk 5 Nov): one stored, one the turn is still writing.
    "outline-answer-parts.txt": json(
      deckMaterial(
        { messages: DECK_CHAT, sessionSources: DECK_SOURCES, report: null, answerToCome: 4 },
        [
          { title: "The market", from: { answerParts: [{ answer: 1, part: "The market" }] } },
          { title: "The players", from: { answerParts: [{ answer: 4, part: "The players" }] } },
        ],
        "Coffee pods"
      ).rows.map((r) => ({ fromLabel: r.fromLabel, flag: r.flag }))
    ),
    // make_file's result for a 6-row card (C3): the card as it renders, every row's From label and flag (an empty
    // simpledoc part and a row naming nothing are flags), and the change card's line when changes were left off.
    "offer-rows.txt": json({
      card: offerLine(
        {
          offerId: "00000000-0000-4000-8000-0000000000f1",
          threadId: "00000000-0000-4000-8000-0000000000a1",
          format: "pptx",
          documentId: null,
          documentTitle: "Coffee pods, Germany",
          title: "Coffee pods, Germany",
          units: "7 slides",
          balanceUsd: 4,
          questions: [],
          partsWithMaterial: 0,
          partsTotal: 0,
          alternatives: [],
          blocked: null,
          status: "open",
          jobId: null,
          outline: deckMaterial(
            { messages: DECK_CHAT, sessionSources: DECK_SOURCES, report: snap },
            [
              { title: "The German pod market reached €1.9B in 2025", from: { answers: [1] } },
              {
                title: "Private label holds a fifth of pod sales",
                from: { parts: ["Market size"] },
              },
              { title: "Discounters sell far below the leading brand", from: { answers: [2] } },
              { title: "Who supplies the discounters", from: { parts: ["2 · Suppliers"] } },
              { title: "Launch with one discounter first", from: { answers: [3] } },
              { title: "What the board asked", from: {} },
            ],
            "Coffee pods"
          ).rows.map((r, i) => ({
            id: `r${i + 1}`,
            title: r.title,
            from: r.from,
            fromLabel: r.fromLabel,
            ...(r.flag ? { flag: r.flag } : {}),
          })),
        },
        { reader: "The category director" }
      ),
      changesCut: changesCutNote(),
    }),
    // Walk 5 Dec: make_file's result for a long deck in sections (20 rows, 24 slides): the count with the pages the
    // maker adds, which they are and where, and each row by its page.
    "offer-added.txt": offerLine({
      offerId: "00000000-0000-4000-8000-0000000000f2",
      threadId: "00000000-0000-4000-8000-0000000000a1",
      format: "pptx",
      documentId: null,
      documentTitle: "Coffee pods, Germany",
      title: "Coffee pods, Germany",
      units: "24 slides",
      balanceUsd: 4,
      questions: [],
      partsWithMaterial: 0,
      partsTotal: 0,
      alternatives: [],
      blocked: null,
      status: "open",
      jobId: null,
      deckMax: 40,
      outline: Array.from({ length: 20 }, (_, i) => ({
        id: `r${i + 1}`,
        title: `Point ${i + 1} of the pod market`,
        from: { answers: [1] },
        fromLabel: "From: answer 1",
        section: i < 10 ? "The market" : "Where we win",
      })),
    }),
    "offer-limit.txt": json({
      over: slidesLimitNote({ slidesAsked: 41 }),
      at: slidesLimitNote({ slidesAsked: 40 }),
      clamp: [0, 1, 39, 40, 41, 100].map(clampSlides),
    }),
    "offer-questions.txt": json({
      report: pptxAgent.questions(snap, undefined),
      reportAsked: pptxAgent.questions(snap, { reader: "The board" }),
      chat: chatSlidesQuestions(undefined),
      chatAsked: chatSlidesQuestions({ reader: "The board" }),
      minWords: { pptx: pptxAgent.minWords, docx: docxAgent.minWords },
    }),
    "prompts.txt": json(await prompts()),
    "cover.txt": json({
      reader: coverTexts(plan("The board"), facts),
      none: coverTexts(plan(null), facts),
    }),
    "source-line.txt": json(
      [["calc:growth S1:n1 S1:n2", "S1:n1"], ["S1:n1"], ["calc:sum S1:n1 S1:n2"]].map((keys) =>
        layoutContext(facts, { section: "Market", page: 2, summary: false }).sourceFor!(keys)
      )
    ),
    // An outline title is the headline as written when it fits the slide wrapped; one too long even wrapped takes a
    // clause, else the planner's tightening, else its first words (at most the setting's, then fewer until it fits).
    "headline.txt": json(
      [
        ["Growth was 40% in 2024", undefined],
        ["Growth was 40% in 2024", "Growth was {S1:n1} in 2024"],
        [
          "Discounters across the whole of Germany now sell private label coffee pods in nearly every one of their stores at prices well under the brands",
          "German discounters sell private label pods in nearly every store, well under the brands",
        ],
        [
          "Discounters across the whole of Germany now sell private label coffee pods in nearly every one of their stores at prices well under the brands",
          undefined,
        ],
        [
          "Discounters across the whole of Germany now sell private label coffee pods in nearly every one of their stores at prices well under the brands that roast their own beans in large plants near Hamburg Bremen Munich Berlin Cologne Frankfurt Stuttgart Leipzig Dresden Hanover Nuremberg Bonn",
          undefined,
        ],
      ].map(([title, planned]) => headlineFor(title!, planned, facts))
    ),
    "claims.txt": json({
      figures: [...checks.figures.values()].map((f) => `${f.key} ${f.written}`),
      usd: verifyFacts(usd, checks).failures,
      doubts: comparisonDoubts(less, checks),
    }),
  };
}
