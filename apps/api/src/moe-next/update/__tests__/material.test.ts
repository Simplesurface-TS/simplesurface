import { describe, expect, it } from "vitest";
import {
  buildMaterial,
  lastUpdateSeq,
  stateOfSource,
  textOf,
  shortTitle,
  titleFromMaterial,
  titleOfText,
  type ThreadMessage,
} from "../material.js";
import { SOURCES, THREAD } from "./fixtures.js";
import { checkFigures } from "../../filing/figure-check.js";
import { FLAG_RE } from "../../filing/check-notes.js";

const DOC = "00000000-0000-4000-8000-0000000000d1";

const answer = (seq: number, text: string, sourceIds: string[] = []): ThreadMessage => ({
  sequenceNum: seq,
  role: "assistant",
  segments: [{ type: "text", text }, ...(sourceIds.length ? [{ type: "cite", sourceIds }] : [])],
  toolCalls: [],
});
const applied = (seq: number, throughSeq: number, appliedIds: string[]): ThreadMessage => ({
  sequenceNum: seq,
  role: "assistant",
  segments: [{ type: "update_proposal", proposalId: "p" }],
  toolCalls: [
    {
      tool_use_id: "p",
      name: "moe_update",
      output: {
        status: "applied",
        materialThroughSeq: throughSeq,
        proposal: { documentId: DOC },
        result: { documentId: DOC, applied: appliedIds },
      },
    },
  ],
});

describe("buildMaterial", () => {
  it("numbers cited sources once, exa.ai library summaries included (#53)", () => {
    const m = buildMaterial({ messages: THREAD, sources: SOURCES, documentId: DOC });
    expect(m.sources).toEqual([
      {
        localN: 1,
        title: "IEA Outlook 2025",
        url: "https://www.iea.org/reports/global-ev-outlook-2025",
      },
      { localN: 2, title: "BYD annual results", url: "https://example.com/byd-results" },
      { localN: 3, title: "Stub page", url: "https://exa.ai/library/abc123" },
    ]);
    expect(m.answers[0]).toMatchObject({
      id: "A1",
      question: "How big is the EV market in 2025?",
      sourceNs: [1, 2, 3],
    });
    expect(m.answers[0]!.markdown).toContain("4.3 million cars [2, 3].");
  });

  it("reads Moe's answer, never a note code wrote under it (the check's “Not done”)", () => {
    const m: ThreadMessage = {
      sequenceNum: 2,
      role: "assistant",
      segments: [
        { type: "text", text: "The market reached €1.9B in 2025." },
        { type: "text", text: "\n\n*Not done: the slides you asked for.*", note: "check" },
      ],
      toolCalls: [],
    };
    const material = buildMaterial({ messages: [m], sources: [], documentId: null });
    expect(material.answers[0]!.markdown).toBe("The market reached €1.9B in 2025.");
    // The message's words, as files and briefings read them (textOf), leave a stored note out too (11 Nov).
    expect(textOf(m)).toBe("The market reached €1.9B in 2025.");
  });

  it("cuts an answer into parts at its headings", () => {
    const md = [
      "Opening [1].",
      "## Part 2 — Suppliers",
      "Four groups [2].",
      "### Revised 1.1 Market size",
      "$44.9B in 2027 [3].",
    ].join("\n\n");
    const m = buildMaterial({ messages: [answer(2, md)], sources: [], documentId: DOC });
    expect(m.answers[0]!.parts.map((p) => [p.id, p.heading, p.sourceNs])).toEqual([
      ["A1.1", null, [1]],
      ["A1.2", "Part 2 — Suppliers", [2]],
      ["A1.3", "Revised 1.1 Market size", [3]],
    ]);
  });

  it("numbers the newest answer first so its numbers match the chat", () => {
    const msgs = [answer(2, "Old fact", ["s2"]), answer(4, "New fact", ["s1"])];
    const m = buildMaterial({ messages: msgs, sources: SOURCES, documentId: DOC });
    expect(m.answers.map((a) => a.markdown)).toEqual(["Old fact [2]", "New fact [1]"]);
  });

  it("takes only answers after the last update that changed this document", () => {
    const msgs = [
      answer(2, "First", ["s1"]),
      applied(3, 2, ["c1"]),
      answer(4, "Second", ["s2"]),
      applied(5, 4, []), // nothing went in: does not move the marker
    ];
    expect(lastUpdateSeq(msgs, DOC)).toBe(2);
    const m = buildMaterial({ messages: msgs, sources: SOURCES, documentId: DOC });
    expect(m.answers.map((a) => a.markdown)).toEqual(["Second [1]"]);
    expect(m.throughSeq).toBe(4);
  });

  it("falls back to the newest answer when nothing is new", () => {
    const msgs = [answer(2, "First", ["s1"]), applied(3, 2, ["c1"])];
    const m = buildMaterial({ messages: msgs, sources: SOURCES, documentId: DOC });
    expect(m.reused).toBe(true);
    expect(m.answers).toHaveLength(1);
  });

  it("titles a new document from the answer's heading, else its first sentence, never the raw question", () => {
    const m = buildMaterial({ messages: THREAD, sources: SOURCES, documentId: null });
    expect(titleFromMaterial(m, "")).toBe("EV market 2025");
    const plain = buildMaterial({
      messages: [THREAD[0]!, answer(2, "No heading here.")],
      sources: [],
      documentId: null,
    });
    expect(titleFromMaterial(plain, "")).toBe("No heading here");
  });

  it("11 Nov: an answer with no heading is not named by the analyst's question (short, no question mark)", () => {
    const md =
      "Atlas Copco's operating margin was 21.6% in 2024 [1], slightly above the 21.0% it reported for 2023 [1]. " +
      "The gain came from the compressor segment.";
    const title = titleOfText(
      md,
      "What was Atlas Copco's operating margin in 2024, and how did it compare with 2023?"
    );
    expect(title).not.toMatch(/\?/);
    expect(title).not.toMatch(/^What was/);
    expect(title.length).toBeLessThanOrEqual(70);
    expect(title).toMatch(/^Atlas Copco's operating margin was 21\.6% in 2024/);
    // The question is the last resort only (no text), and then without its question mark, cut short.
    expect(
      titleOfText(
        "",
        "What was Atlas Copco's operating margin in 2024, and how did it compare with 2023?"
      )
    ).toBe("What was Atlas Copco's operating margin in 2024, and how did it");
    // A heading is cut short at a word.
    expect(
      shortTitle(
        "The vacuum pump market in Europe: size, growth, the main suppliers and what drives demand in 2025"
      )
    ).toBe("The vacuum pump market in Europe: size, growth, the main suppliers");
  });
});

describe("figureText — what a figure may come from", () => {
  it("holds every answer in full and the excerpts of cited sources, whatever the material clipped", () => {
    const long = `Opening.\n\n${"Padding paragraph. ".repeat(3_000)}\n\nLate figure: $77.7B in 2027.`;
    const messages: ThreadMessage[] = [
      answer(2, "An older answer says $12.5B.", ["s1"]),
      {
        sequenceNum: 3,
        role: "assistant",
        segments: [{ type: "text", text: "Applied." }],
        toolCalls: [
          {
            tool_use_id: "u1",
            name: "moe_update",
            output: {
              status: "applied",
              materialThroughSeq: 2,
              result: { documentId: DOC, applied: ["c1"] },
            },
          },
        ],
      },
      answer(4, long, ["s2"]),
    ];
    const sources = [
      { ...SOURCES[0]!, excerpt: "Excerpt of a cited source: 41% in 2026." },
      { ...SOURCES[1]!, excerpt: "" },
      { ...SOURCES[2]!, excerpt: "Never cited: $5.5B." },
    ];
    const m = buildMaterial({ messages, sources, documentId: DOC });
    expect(m.answers).toHaveLength(1);
    expect(m.answers[0]!.markdown).not.toContain("$77.7B"); // clipped for the writers
    expect(m.figureText).toContain("$77.7B in 2027");
    expect(m.figureText).toContain("$12.5B"); // an answer before the last update
    expect(m.figureText).toContain("41% in 2026");
    expect(m.figureText).not.toContain("$5.5B");
  });
});

/**
 * Wave 1.2 A1: calculation results reach the filing on the POST /moe/file path. The cold chain answer (b22d7c70, seq 2)
 * as saved, with the run summary's calcs; buildMaterial returns them, and the figure check counts the rupee cells
 * Moe worked out as backed (they were three of the eight false notes).
 */
describe("calcText — the answers' calculations back their figures (wave 1.2 A1)", () => {
  const MORDOR = "s14";
  const ET = "s24";
  const coldChain = (calcs?: string[], written = true): ThreadMessage[] => [
    {
      sequenceNum: 1,
      role: "user",
      segments: [
        {
          type: "text",
          text: "How big is India's cold chain logistics market today in INR crore, and what is that in USD million? Show the conversion.",
        },
      ],
      toolCalls: [],
    },
    {
      sequenceNum: 2,
      role: "assistant",
      segments: [
        {
          type: "text",
          text: "India's cold chain logistics market is estimated at **USD 23.28 billion in 2025** (Mordor Intelligence's most recent base year), which converts to **INR 2,21,509 crore (≈ INR 2.22 lakh crore)** at today's rate of 95.15 INR/USD",
        },
        { type: "cite", sourceIds: [MORDOR, ET] },
        {
          type: "text",
          text: `.\n\n**The conversion**\n\n| Step | Value | Source |\n| --- | --- | --- |\n| Market size (2025) | USD 23.28 billion | [1] |\n| In USD million | 23,280 million |  |\n| Exchange rate (15 Oct 2026) | 95.15 INR/USD | [2] |\n| × rate | ${written ? "23.28 × 95.15 = " : ""}INR 2,215.1 billion |  |\n| **In INR crore** | **2,21,509 crore** |  |\n`,
        },
        { type: "cite", sourceIds: [MORDOR, ET] },
        {
          type: "run_summary",
          summary: {
            elapsedMs: 33889,
            searches: 5,
            reads: 1,
            sources: 28,
            claims: 12,
            priceUsd: 0.09,
            charged: false,
            steps: [],
            ...(calcs ? { calcs } : {}),
          },
        },
      ],
      toolCalls: [],
    },
  ];
  const sources = [
    {
      sourceId: MORDOR,
      url: "https://www.mordorintelligence.com/industry-reports/india-cold-chain-logistics-market",
      title: "India Cold Chain Logistics Market",
      bodyText:
        "Market Overview\nBase Year Market Size (2025) | USD 23.28 Billion\nCAGR (2026 - 2031) | 13.71%",
    },
    {
      sourceId: ET,
      url: "https://economictimes.indiatimes.com/markets/forex/rupee-closes",
      title: "Rupee closes at 95.15",
      bodyText: "The rupee closed at 95.15 against the US dollar on Wednesday.",
    },
  ];
  const CALCS = [
    "23.28 USD billion = 23,280 USD million",
    "2,215.1 INR billion = 221,509.2 INR crore",
  ];
  /** The answer as filing reads it (buildMaterial), checked: which prose figures and table rows carry a note. */
  const notesOn = (calcs?: string[], written = true) => {
    const m = buildMaterial({
      messages: coldChain(calcs, written),
      sources,
      documentId: null,
      noReuse: true,
    });
    const checked = checkFigures(
      m.answers[0]!.markdown,
      (n) => m.sourceFigures?.[n] ?? null,
      m.calcText
    ).markdown;
    const row = (label: string) => checked.split("\n").find((l) => l.includes(`| ${label}`)) ?? "";
    return {
      calcText: m.calcText,
      // A figure with no source is left out of the report; a noted one is marked. Either way it is not backed.
      prose: ["INR 2,21,509 crore", "INR 2.22 lakh crore"].filter(
        (figure) =>
          !checked.includes(figure) ||
          [" (to check", " (estimate)"].some((note) => checked.includes(figure + note))
      ),
      rows: ["In USD million", "× rate", "**In INR crore"].filter(
        (label) => !row(label) || new RegExp(FLAG_RE.source).test(row(label))
      ),
      notes: checked.match(FLAG_RE)?.length ?? 0,
    };
  };

  it("says which cited source Moe only saw as a search result (read_status 'snippet', wave 1.2 A5)", () => {
    const m = buildMaterial({
      messages: coldChain(),
      sources: [{ ...sources[0]!, readStatus: "snippet" }, sources[1]!],
      documentId: null,
      noReuse: true,
    });
    expect(m.sourceFigures?.[1]).toMatchObject({ state: "search" });
    expect(m.sourceFigures?.[2]).not.toMatchObject({ state: "search" });
  });

  it("reads the source's state from its read_status: only a cut page or an excerpt is partial (wave 1 batch 1, C4)", () => {
    const partialOf = (row: object) => {
      const m = buildMaterial({
        messages: coldChain(),
        sources: [{ ...sources[0]!, ...row }, sources[1]!],
        documentId: null,
        noReuse: true,
      });
      const state = m.sourceFigures?.[1]?.state;
      return state === "cut" || state === "excerpt";
    };
    const long = `${"The market grew. ".repeat(3_500)}Base Year Market Size (2025) | USD 23.28 Billion`;
    expect(long.length).toBeGreaterThan(12_000);
    // A page kept whole is not partial, however long: the figure at 40,000 characters is on it.
    expect(partialOf({ bodyText: long, readStatus: "full" })).toBe(false);
    expect(partialOf({ bodyText: long, readStatus: "cut" })).toBe(true);
    // A row from before the status: a body as long as the old storage limit was cut; a shorter one was not.
    expect(partialOf({ bodyText: "x".repeat(12_000), readStatus: null })).toBe(true);
    expect(
      partialOf({ bodyText: "Base Year Market Size (2025) | USD 23.28 Billion", readStatus: null })
    ).toBe(false);
    // No body at all: the excerpt is only the start of the page.
    expect(partialOf({ bodyText: null, excerpt: "Market Overview" })).toBe(true);
    expect(stateOfSource({ bodyText: "x", readStatus: "snippet" })).toBe("search");
    expect(partialOf({ readStatus: "snippet" })).toBe(false);
    // The passages Moe was shown of a page it read: the start of the page, never the page (a legacy row with no
    // status read as "full" below the old limit).
    expect(stateOfSource({ bodyText: "Revenue was $10bn.", readStatus: "excerpt" })).toBe(
      "excerpt"
    );
    expect(partialOf({ bodyText: "Revenue was $10bn.", readStatus: "excerpt" })).toBe(true);
    expect(stateOfSource({ bodyText: "Revenue was $10bn.", readStatus: null })).toBe("full");
  });

  it("returns the calculations saved on the answer's run summary", () => {
    expect(notesOn(CALCS, false).calcText).toBe(CALCS.join("\n"));
    expect(notesOn(undefined, false).calcText).toBeUndefined();
    // The sum the table writes out ("23.28 × 95.15") is worked out too (F2): USD billion times INR/USD is INR billion.
    expect(notesOn(CALCS).calcText).toBe([...CALCS, "2215.092 INR billion"].join("\n"));
  });

  it("backs the cold chain's worked-out cells with the calculations that made them", () => {
    // Without the calculations: each rupee figure is left out (no source), and its row. ("23,280
    // million" is Mordor's USD 23.28 billion, and the table's rows cite Mordor: A3.)
    expect(notesOn(undefined, false)).toMatchObject({
      prose: ["INR 2,21,509 crore", "INR 2.22 lakh crore"],
      rows: ["× rate", "**In INR crore"],
    });
    // With them: "INR 2,21,509 crore", "2.22 lakh crore", "2,215.1 billion" and "2,21,509 crore" are backed, and the
    // "23.28 × 95.15" operands are the numbers of the table's sources (A3). No note at all.
    expect(notesOn(CALCS, false)).toMatchObject({ prose: [], rows: [], notes: 0 });
    // With no calculate call at all, the sum the table writes out backs them too (F2).
    expect(notesOn()).toMatchObject({ prose: [], rows: [], notes: 0 });
  });
});

/**
 * Wave 1.2 F2: the cold chain answer of run 54799dc8 as saved, with no calculation on its run summary. Its table
 * writes the sums out ("92,500 ÷ 95.15"); buildMaterial works them out into calcText, and the filed table's USD cells
 * are backed by them.
 */
describe("calcText — the sums an answer writes out (wave 1.2 F2)", () => {
  const thread: ThreadMessage[] = [
    {
      sequenceNum: 2,
      role: "assistant",
      segments: [
        {
          type: "text",
          text: "India's cold chain logistics market (the transport/logistics portion) was about **Rs 92,500 crore (INR 925 billion)** in 2024, which the same source puts at **USD 10.5 billion**",
        },
        { type: "cite", sourceIds: ["s16"] },
        {
          type: "text",
          text: ". The broader cold chain sector is larger — the government (DPIIT) pegs current turnover at about **₹2 lakh crore (Rs 2,00,000 crore)**",
        },
        { type: "cite", sourceIds: ["s17"] },
        { type: "text", text: ".\n\n**Conversion at today's rate (95.15 INR/USD, 15 Oct 2026):**" },
        { type: "cite", sourceIds: ["s22"] },
        {
          type: "text",
          text: "\n\n| Figure | INR crore | ÷ 95.15 | USD million |\n|---|---|---|---|\n| Cold chain logistics segment (2024) | 92,500 | 92,500 ÷ 95.15 | **9,721** |\n| Overall cold chain sector (DPIIT) | 2,00,000 | 2,00,000 ÷ 95.15 | **21,019** |\n",
        },
      ],
      toolCalls: [],
    },
  ];
  const sources = [
    {
      sourceId: "s16",
      url: "https://www.itln.in/logistics/beyond-vaccines",
      title: "Beyond vaccines, what's next for India's cold chain?",
      bodyText:
        "Within this, the cold-chain logistics segment is expected to expand from USD 10.5 billion (INR 925 billion) in 2024.",
    },
    {
      sourceId: "s17",
      url: "https://www.thehindubusinessline.com/cold-chain-dpiit",
      title:
        "India's cold chain Industry, will grow to ₹5 lakh crore by 2030 from ₹2 lakh crore now: DPIIT",
      bodyText:
        "India's cold chain Industry, will grow to ₹5 lakh crore by 2030 from ₹2 lakh crore now: DPIIT ... The cold chain sector currently boasts a turnover of about ₹2 lakh crore.",
      readStatus: "snippet",
    },
    {
      sourceId: "s22",
      url: "https://economictimes.indiatimes.com/rupee-closes-at-95-15",
      title: "Rupee rises for fourth straight day, closes at 95.15",
      bodyText: "The Indian rupee closed at 95.15 against the US dollar.",
      readStatus: "snippet",
    },
  ];

  it("works out the written sums and backs the filed table with them: no note", () => {
    const m = buildMaterial({ messages: thread, sources, documentId: null, noReuse: true });
    expect(m.calcText).toBe("972.149238045 USD crore\n2101.94429848 USD crore");
    const filed =
      "| Figure | INR crore | USD million | Source |\n| --- | --- | --- | --- |\n" +
      "| Cold chain logistics segment (2024) | 92,500 | 9,721 | [1] |\n" +
      "| Overall cold chain sector (DPIIT) | 2,00,000 | 21,019 | [2] |";
    const out = checkFigures(filed, (n) => m.sourceFigures?.[n] ?? null, m.calcText);
    expect(out).toMatchObject({ flagged: 0, noSource: 0, markdown: filed });
  });
});

describe("a simpledoc is never its own source (staging 12 Nov, thread 152cf6dd)", () => {
  const REPORT =
    "https://www.atlascopcogroup.com/content/dam/atlas-copco/group/documents/investors/annual-report-2024.pdf";
  const SELF = "00000000-0000-4000-8000-0000000005d0";
  /** Seq 2 as stored: Moe read the simpledoc (s1) and cited its passage, which cites the report. */
  const thread: ThreadMessage[] = [
    {
      sequenceNum: 1,
      role: "user",
      segments: [{ type: "text", text: "Make a table of revenue and put it into the simpledoc." }],
      toolCalls: [],
    },
    {
      sequenceNum: 2,
      role: "assistant",
      segments: [
        { type: "text", text: "Reported 2024 revenue was MSEK 78,259" },
        {
          type: "cite",
          sourceIds: ["s1"],
          passages: [
            {
              sourceId: "s1",
              excerpt: `| Metric | 2024 result | Source | | Revenue | MSEK 78,259 | [1] | Organic revenue growth could not be verified.[[1]](${REPORT})`,
            },
          ],
        },
        { type: "text", text: "." },
      ],
      toolCalls: [],
    },
  ];
  const rows = [
    {
      sourceId: "s1",
      url: `document://${SELF}`,
      title: "Atlas Copco’s 2024 Annual Report reports the following for Compressor",
      bodyText:
        "## Compressor Technique: 2024 results\n\n| Metric | 2024 result | Source |\n| --- | --- | --- |\n| Revenue | MSEK 78,259 | [1] |",
      readStatus: "full",
    },
  ];

  it("filed into that simpledoc, its passage stands for the report it cites", () => {
    const m = buildMaterial({
      messages: thread,
      sources: rows,
      documentId: SELF,
      onlySeqs: new Set([2]),
    });
    expect(m.sources).toEqual([expect.objectContaining({ localN: 1, url: REPORT })]);
    expect(m.answers[0]!.markdown).toBe("Reported 2024 revenue was MSEK 78,259 [1].");
    expect(m.sourceFigures![1]!.figures.map((f) => f.value)).toContain(78_259);
  });

  it("filed into another simpledoc, the first one is a source like any workspace file", () => {
    const m = buildMaterial({
      messages: thread,
      sources: rows,
      documentId: DOC,
      onlySeqs: new Set([2]),
    });
    expect(m.sources).toEqual([expect.objectContaining({ url: `document://${SELF}` })]);
  });

  it("a passage of it that cites nothing stands for nothing", () => {
    const bare: ThreadMessage[] = thread.map((t) =>
      t.sequenceNum === 2
        ? {
            ...t,
            segments: t.segments.map((s) =>
              s.type === "cite"
                ? { ...s, passages: [{ sourceId: "s1", excerpt: "Revenue was MSEK 78,259." }] }
                : s
            ),
          }
        : t
    );
    const m = buildMaterial({
      messages: bare,
      sources: rows,
      documentId: SELF,
      onlySeqs: new Set([2]),
    });
    expect(m.sources).toEqual([]);
    expect(m.answers[0]!.markdown).toBe("Reported 2024 revenue was MSEK 78,259.");
  });
});

describe("the record's own chip (152cf6dd seq 2): an excerpt clipped mid-link", () => {
  const REPORT =
    "https://www.atlascopcogroup.com/content/dam/atlas-copco/group/documents/investors/financial-publications/english/20250320-annual-report-2024-incl-sustainability-report-and-corporate-governance-report-copy-of-the-official-ESEF-format.pdf";
  const SELF = "5926dab6-030b-4a62-9ad1-07d994f70520";
  /** The chip's passage as stored: it opens inside one link and stops before the next one closes. */
  const CLIPPED =
    "he-official-ESEF-format.pdf) | Metric | 2024 result | Source | | --- | --- | --- | | Revenue | MSEK 78,259 | [1] | | Operating margin | 25.2% | [1] | Organic revenue growth could not be verified from the evidence retrieved.[[1]](https://www.atlascopcogroup.com/content/dam/atlas-copco/group/documents/investors/financial-publications/english/20250320-annual-report-2024-incl-sustainability-report-and";
  /** What Moe read of the simpledoc, as the chat stored it (moe_sources s1), its first section. */
  const BODY = `Section: Compressor Technique: 2024 results: Atlas Copco’s 2024 Annual Report reports the following results for Compressor Technique.[[1]](${REPORT})\n\n| Metric | 2024 result | Source |\n| --- | --- | --- |\n| Revenue | MSEK 78,259 | [1] |\n| Operating margin | 25.2% | [1] |\n\nOrganic revenue growth could not be verified from the evidence retrieved.[[1]](${REPORT})\n\nSection: Vacuum Technique: 2024 results and growth drivers: Revenue was MSEK 40 441.[[2]](https://example.com/other-source)`;
  const thread: ThreadMessage[] = [
    {
      sequenceNum: 2,
      role: "assistant",
      segments: [
        {
          type: "text",
          text: "Starting from reported 2024 revenue of **MSEK 78,259**, the table applies your **6% annual growth assumption**",
        },
        { type: "cite", sourceIds: ["s1"], passages: [{ sourceId: "s1", excerpt: CLIPPED }] },
        {
          type: "text",
          text: ".\n\n| Year | Status | Revenue (MSEK) | Source |\n| --- | --- | ---: | --- |\n| 2024 | Reported | 78,259 | [1] |\n| 2025 | Forecast | 82,954.5 |  |\n",
        },
        { type: "cite", sourceIds: ["s1"], passages: [{ sourceId: "s1", excerpt: CLIPPED }] },
      ],
      toolCalls: [],
    },
  ];
  const rows = [
    {
      sourceId: "s1",
      url: `document://${SELF}`,
      title: "Atlas Copco’s 2024 Annual Report reports the following for Compressor",
      bodyText: BODY,
      readStatus: "full",
    },
  ];

  it("reads the passage's links in the simpledoc's text: the report, only the section's own source", () => {
    const m = buildMaterial({
      messages: thread,
      sources: rows,
      documentId: SELF,
      onlySeqs: new Set([2]),
    });
    expect(m.sources).toEqual([expect.objectContaining({ localN: 1, url: REPORT })]);
    expect(JSON.stringify(m.sources)).not.toContain("document://");
    // The prose mark and the table's Source column both name the report.
    expect(m.answers[0]!.markdown).toContain("6% annual growth assumption** [1].");
    expect(m.answers[0]!.markdown).toContain("| 2024 | Reported | 78,259 | [1] |");
    expect(m.sourceFigures![1]!.figures.map((f) => f.value)).toContain(78_259);
  });

  it("before: the clipped chip alone held no whole link, so the citation stood for nothing", () => {
    const bare = rows.map((r) => ({ ...r, bodyText: null }));
    const m = buildMaterial({
      messages: thread,
      sources: bare,
      documentId: SELF,
      onlySeqs: new Set([2]),
    });
    expect(m.sources).toEqual([]);
  });
});
