/**
 * PRD 3.5.19 (28 Nov): a DOCX brief from the simpledoc that reads as finished. Seen 3 Nov: it ran 3 pages for 2,
 * Sources listed only the file name with no pages, and no Summary came first without a length. These pin the page ask,
 * the page estimate on the writer's own page, Summary first, and a Sources page with titles and pages.
 */
import { describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import { briefingOf } from "../briefing.js";
import { sourceLine, pagesText, withSources } from "../brief.js";
import { asksBrief, lengthAsked, pagesAsked, pagesOf } from "../brief-pages.js";
import { withSourcePages } from "../brief-sources.js";
import { docxAgent, fitPages } from "../docx.js";
import { snapshotOf } from "./helpers.js";
import type { ThreadMessage } from "../../moe-next/update/material.js";

const sentence = (topic: string, i: number, cite: number) =>
  `${topic} sentence ${i + 1} describes how the segment developed during the year and what drove the change in volume and price [${cite}].`;
const para = (topic: string, n: number, cite: number) =>
  Array.from({ length: n }, (_, i) => sentence(topic, i, cite)).join(" ");

/** A long simpledoc: six parts of about 300 words each, three sources (one an uploaded PDF). */
const LONG = [
  "# Heat pumps in Germany",
  "",
  "For the investment committee. Should we back the installer roll-up.",
  "",
  ...["Why now", "Market size", "Who sells what", "Prices", "Risks", "What we recommend"].flatMap(
    (h, i) => [
      `## ${i + 1} · ${h}`,
      "",
      para(h, 6, (i % 3) + 1),
      "",
      para(`${h} more`, 6, (i % 3) + 1),
      "",
    ]
  ),
  "## Sources",
  "",
  "1. [BWP market statistics 2025](https://example.com/bwp)",
  "2. [Installer survey.pdf](document://doc-survey)",
  "3. [Price index](https://example.com/prices)",
  "",
].join("\n");

const long = () => briefingOf(snapshotOf(LONG), { skipEmptyParts: false });
const headingsOf = (md: string) => [...md.matchAll(/^#{1,3} (.+)$/gm)].map((m) => m[1]!.trim());

describe("a length asked in pages", () => {
  it("reads the analyst's page count", () => {
    expect(pagesAsked("a 2-page brief for the board")).toBe(2);
    expect(pagesAsked("two pages, summary first")).toBe(2);
    expect(pagesAsked("keep it to one page")).toBe(1);
    expect(pagesAsked("a one-pager")).toBe(1);
    expect(pagesAsked("a 3 page DOCX")).toBe(3);
    expect(pagesAsked("make a DOCX of it")).toBeNull();
    expect(pagesAsked("see page 3 of the report")).toBeNull();
  });

  it("is that many pages' words, the pages kept for the check; words asked win", () => {
    expect(lengthAsked("a 2-page brief")).toEqual({ words: 800, pages: 2 });
    expect(lengthAsked("a 500-word brief")).toEqual({ words: 500, pages: null });
    expect(lengthAsked("a DOCX of the simpledoc")).toBeNull();
  });

  it("knows a brief is asked for, with or without a length", () => {
    expect(asksBrief("a short brief for the board")).toBe(true);
    expect(asksBrief("summarise it in a DOCX")).toBe(true);
    expect(asksBrief("a DOCX of the simpledoc")).toBe(false);
  });
});

describe("the page estimate, on the DOCX writer's page (A4, Calibri 11pt)", () => {
  const prose = (words: number) =>
    Array.from({ length: Math.ceil(words / 20) }, (_, i) => sentence("Prose", i, 1)).join(" ");

  it("a title and about 400 words of prose fill one page; about 1,000 two; about 1,300 run past two", () => {
    expect(pagesOf(`# A title\n\n${prose(400)}`)).toBe(1);
    expect(pagesOf(`# A title\n\n${prose(1_000)}`)).toBe(2);
    expect(pagesOf(`# A title\n\n${prose(1_300)}`)).toBe(3);
  });

  it("counts headings, lists and tables as taller than their words", () => {
    const words = `# T\n\n${prose(300)}`;
    const heads = `${words}\n\n${Array.from({ length: 30 }, (_, i) => `## Heading ${i}\n\nOne line.`).join("\n\n")}`;
    expect(pagesOf(heads)).toBeGreaterThan(pagesOf(words));
    const table = `| A | B |\n|---|---|\n${Array.from({ length: 80 }, (_, i) => `| row ${i} | ${i} |`).join("\n")}`;
    expect(pagesOf(table)).toBeGreaterThanOrEqual(2);
  });
});

describe("a 2-page brief of a long simpledoc (seen 3 Nov: it ran to 3)", () => {
  it("fits on 2 pages, Sources included, opens on its Summary and keeps every part's heading", () => {
    const b = long();
    expect(
      pagesOf(withSources(b.parts.map((p) => p.markdown).join("\n\n"), b.sources))
    ).toBeGreaterThan(2);
    const brief = fitPages(b, 800, 2);
    expect(pagesOf(brief.markdown)).toBeLessThanOrEqual(2);
    const heads = headingsOf(brief.markdown);
    expect(heads[0]).toBe("Heat pumps in Germany");
    expect(heads[1]).toBe("Summary");
    expect(heads.at(-1)).toBe("Sources");
    for (const h of [
      "Why now",
      "Market size",
      "Who sells what",
      "Prices",
      "Risks",
      "What we recommend",
    ])
      expect(heads.some((x) => x.endsWith(h))).toBe(true);
    expect(brief.markdown).not.toMatch(/to come/i);
    expect(brief.notes.join(" ")).not.toMatch(/may run past/);
  });

  it("the made DOCX file says the same, and flags nothing about its length", async () => {
    const made = await docxAgent.make(long(), { words: "800", pages: "2", summary: "1" }, {
      onStep: () => {},
      signal: new AbortController().signal,
      onSpend: () => {},
    } as never);
    const xml = new TextDecoder().decode(
      unzipSync(new Uint8Array(made.bytes))["word/document.xml"]!
    );
    expect(xml.indexOf("Summary")).toBeLessThan(xml.indexOf("Why now"));
    expect(xml).toContain("Sources");
    expect(made.flags.join(" ")).not.toMatch(/may run past/);
  });

  it("a brief that cannot fit says so: a flag, never a silent miss", () => {
    const brief = fitPages(long(), 400, 1);
    if (pagesOf(brief.markdown) > 1)
      expect(brief.notes.join(" ")).toMatch(/may run past the 1 page asked/);
  });
});

describe("a brief asked for with no length", () => {
  it("still opens on its Summary, with every part whole", () => {
    const brief = fitPages(long(), null, null, { summary: true });
    const heads = headingsOf(brief.markdown);
    expect(heads[1]).toBe("Summary");
    expect(heads).toContain("6 · What we recommend");
  });

  it("a DOCX of the simpledoc (no brief asked) is the simpledoc as written, no Summary (11 Nov kept)", () => {
    expect(headingsOf(fitPages(long(), null, null).markdown)).not.toContain("Summary");
  });
});

describe("the Sources page: titles and pages, not only file names", () => {
  it("prints the title, the file it was read from, and the pages cited; an upload is named, not linked", () => {
    expect(pagesText([7, 3, 3, 12])).toBe("pp. 3, 7, 12");
    expect(pagesText([4])).toBe("p. 4");
    expect(pagesText([])).toBe("");
    expect(
      sourceLine({
        n: 2,
        title: "Heat pump installer survey 2025",
        file: "Installer survey.pdf",
        url: "document://doc-survey",
        pages: [3, 7],
      })
    ).toBe("Heat pump installer survey 2025 (Installer survey.pdf), pp. 3, 7");
    expect(
      sourceLine({ n: 1, title: "BWP market statistics 2025", url: "https://example.com/bwp" })
    ).toBe("[BWP market statistics 2025](https://example.com/bwp)");
  });

  it("reads the pages and the upload's title from the chat the simpledoc was written in", () => {
    const messages = [
      {
        sequenceNum: 2,
        role: "assistant",
        toolCalls: [],
        segments: [
          { type: "text", text: "Installers report a backlog." },
          {
            type: "cite",
            toolUseId: "t1",
            sourceIds: ["S2", "S9"],
            passages: [
              { sourceId: "S2", page: 7 },
              { sourceId: "S9", page: 40 },
            ],
          },
          { type: "cite", toolUseId: "t2", sourceIds: ["S2"], page: 3, pages: [3] },
          { type: "cite", toolUseId: "t3", sourceIds: ["S1"] },
        ],
      },
    ] as unknown as ThreadMessage[];
    const rows = [
      { sourceId: "S1", url: "https://example.com/bwp", title: "BWP market statistics 2025" },
      {
        sourceId: "S2",
        url: "document://doc-survey",
        title: "Installer survey.pdf",
        bodyText: "Page 1: Heat pump installer survey 2025\nPage 2: Method …",
      },
    ];
    const out = withSourcePages(long().sources, messages, rows);
    expect(out.find((s) => s.n === 2)).toMatchObject({
      title: "Heat pump installer survey 2025",
      file: "Installer survey.pdf",
      pages: [3, 7],
    });
    // A web page keeps its title and gets no page it was never cited at.
    expect(out.find((s) => s.n === 1)).toEqual({
      n: 1,
      title: "BWP market statistics 2025",
      url: "https://example.com/bwp",
    });
    // A source the chat has no row for stays as the simpledoc has it.
    expect(out.find((s) => s.n === 3)).toEqual(long().sources.find((s) => s.n === 3));
  });

  it("an upload whose text names no title keeps its file name, still with its pages", () => {
    const out = withSourcePages(
      long().sources,
      [
        {
          sequenceNum: 1,
          role: "assistant",
          toolCalls: [],
          segments: [{ type: "cite", toolUseId: "t", sourceIds: ["S2"], page: 5 }],
        },
      ] as unknown as ThreadMessage[],
      [
        {
          sourceId: "S2",
          url: "document://doc-survey",
          title: "Installer survey.pdf",
          bodyText: "Page 1: 12",
        },
      ]
    );
    expect(sourceLine(out.find((s) => s.n === 2)!)).toBe("Installer survey.pdf, p. 5");
  });
});
