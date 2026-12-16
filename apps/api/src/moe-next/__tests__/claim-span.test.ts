/**
 * A citation of a PDF page carries the part of the page that holds the claim's figures (staging, 11 Nov: Atlas Copco's
 * annual report). Page 3 was read as fixed-size slices: its first slice opens with chart axes, and the KPI tiles and
 * the key-figures table come later, partly in the next slice. Moe cited the first slice for three claims; every card
 * quoted the chart axes, and the two claims whose figures sit in the table (or are printed "38 166") were graded
 * "partly supported". Here: the card's passage, the judge's input and the code figure check all read the span of the
 * cited page that holds the claim's figures, however the page groups its digits.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallOpts } from "../llm.js";
import { judge } from "../check.js";
import { addPassage, fileSource, newEvidence, type EvidenceStore } from "../evidence.js";
import { extractClaims } from "../cite.js";
import { toPassages } from "../readers/passages.js";
import { claimSpan, digitsPattern, figureWindow, passageForClaim } from "../claim-span.js";
import { readFigures } from "../numbers.js";
import { answerToSegments, passageTextFrom } from "../../routes/moe/harness-turn.js";

const llm = vi.hoisted(() => ({ calls: [] as CallOpts[] }));
vi.mock("../llm.js", () => ({
  chatJSON: vi.fn(async (o: CallOpts) => {
    llm.calls.push(o);
    return { data: { results: [] }, calls: [] };
  }),
}));

/** Chart axes, as pdf-parse writes a page that opens with two charts: numbers and labels one per line. */
const AXES = [
  "Atlas Copco Group 2024",
  "Solid orders, record revenues, and stable profitability",
  "Orders received, revenues and operating margin",
  "0",
  "50 000",
  "100 000",
  "150 000",
  "200 000",
  "2024 2023 2022 2021 2020",
  "0",
  "10",
  "20",
  "30",
  "40",
  "MSEK %",
  "Operating cash flow and return on capital employed",
  "28",
  "35",
  "%",
  "0 7 14 21 28 35",
  "0",
  "7 000",
  "14 000",
  "21 000",
  "28 000",
  "35 000",
  "MSEK",
  "2024 2023 2022 2021 2020",
  "Orders received Revenues Operating margin",
  "Operating cash flow Return on capital employed",
  "0 25 000 50 000 75 000 100 000 125 000",
  "2024 2023 2022 2021 2020",
  "0 5 10 15 20 25 30",
  "MSEK %",
  "Basic earnings per share and dividend",
  "0 1 2 3 4 5 6 7",
  "SEK",
  "2024 2023 2022 2021 2020",
  "Earnings per share Dividend",
  "Revenues by business area",
  "Compressor Technique Vacuum Technique Industrial Technique Power Technique",
  "0 10 20 30 40 50 60 70 80 90 100",
  "%",
  "Orders received by customer category",
  "Process industry Manufacturing Service Construction Other",
  "0 5 000 10 000 15 000 20 000 25 000 30 000 35 000 40 000 45 000",
  "Q1 Q2 Q3 Q4 Q1 Q2 Q3 Q4",
  "2023 2024",
  "MSEK",
].join("\n");

/** The KPI tiles: the page prints thousands with a space ("176 771"). */
const TILES = [
  "Orders received",
  "MSEK 173 337",
  "-1%",
  "Revenues",
  "MSEK 176 771",
  "+2%",
  "Operating margin",
  "21.6% (21.5)",
  "Basic earnings per share",
  "SEK 6.10 (5.68)",
  "Return on capital employed",
  "27% (29)",
  "Operating cash flow",
  "MSEK 37 418 (37 113)",
].join("\n");

/** The key-figures table, as pdf-parse writes it (two spaces between cells). */
const TABLE = [
  "Key financial data",
  "MSEK  2024  2023  Change, %",
  "Orders received  173 337  174 703  -1",
  "Revenues  176 771  172 664  +2",
  "Operating profit  38 166  37 091  +3",
  "– as a percentage of revenues, %  21.6  21.5",
  "Adjusted operating profit  38 734  38 156  +2",
  "– as a percentage of revenues (adjusted operating margin), %  21.9  22.1",
  "Profit before tax  37 727  36 646  +3",
  "– as a percentage of revenues, %  21.3  21.2",
  "Profit for the period  29 769  27 556  +8",
  "Basic earnings per share, SEK  6.10  5.68  +7",
  "Diluted earnings per share, SEK  6.10  5.68  +7",
  "Dividend per share, SEK  3.00  2.80  +7",
  "Operating cash flow  37 418  37 113  +1",
  "Return on capital employed, %  27  29",
  "Return on equity, %  28  29",
  "Average number of employees  54 740  51 049  +7",
].join("\n");

/** A line of prose between the tiles and the table. */
const PROSE =
  "The Group achieved record revenues and stable profitability in a year of mixed demand. All business areas " +
  "contributed, and the service business continued to grow. See the board of directors' report for definitions.";

/** Page 3 as one paragraph of lines (pdf-parse puts no blank line in it), so the reader cuts it in fixed slices. */
const PAGE3 = `${AXES}\n${TILES}\n${PROSE}\n${TABLE}`;

const CLAIMS = {
  margin: "Atlas Copco's operating margin in 2024 was 21.6%, up slightly from 21.5% in 2023",
  profit: "Operating profit reached MSEK 38,166 (37,091), on revenues of MSEK 176,771 (172,664)",
  adjusted: "The adjusted operating margin was 21.9% in 2024, down from 22.1% in 2023",
};

/** The figures each claim states, as the page prints them. */
const ON_PAGE: Record<keyof typeof CLAIMS, string[]> = {
  margin: ["21.6", "21.5"],
  profit: ["38 166", "37 091", "176 771", "172 664"],
  adjusted: ["21.9", "22.1"],
};

/** The words the judge's call `k` was given (its user message). */
function userText(k: number): string {
  const content = llm.calls[k]!.messages.find((m) => m.role === "user")?.content;
  return typeof content === "string" ? content : "";
}

/**
 * The 169-page PDF read in full and kept whole (setPage); the model was shown page 3's first slice, as F1.1. Page 2's
 * and page 4's slices are there so the page is told apart from its neighbours.
 */
function atlasStore(page3 = PAGE3): { ev: EvidenceStore; cited: string; slices: string[] } {
  const ev = newEvidence();
  const src = fileSource(ev, "doc-atlas", "Atlas Copco Annual Report 2024.pdf", "document://d1");
  const slices = toPassages(page3, "Page 3");
  const all = [
    ...toPassages("Contents\nThis is Atlas Copco 2\nOur strategy 4", "Page 2"),
    ...slices,
    ...toPassages(
      "Our strategy\nRevenues grew by 176 per cent over a decade, to 999 999.",
      "Page 4"
    ),
  ];
  ev.setPage(src.id, all.join("\n\n"), { state: "full", how: "file" });
  const p = addPassage(ev, src, slices[0]!, { keepLines: true });
  return { ev, cited: p.id, slices };
}

const answerOf = (id: string) =>
  `${CLAIMS.margin} [${id}]. ${CLAIMS.profit} [${id}]. ${CLAIMS.adjusted} [${id}].`;

beforeEach(() => {
  llm.calls.length = 0;
});

describe("the fixture is the staging page", () => {
  it("page 3's first slice opens with the chart axes and lacks the table's figures", () => {
    const { slices } = atlasStore();
    expect(slices.length).toBeGreaterThan(1);
    expect(slices[0]).toMatch(/^Page 3: Atlas Copco Group 2024\nSolid orders/);
    expect(slices[0]).toContain("21.6% (21.5)");
    expect(slices[0]).not.toContain("38 166");
    expect(slices[0]).not.toContain("21.9");
  });
});

describe("a claim's figures, however the page groups its digits", () => {
  const finds = (claim: string, text: string) =>
    readFigures(claim).every((f) => digitsPattern(f)?.test(text));

  it("176,771 is found as 176 771, 176 771, 176 771, 176,771 and 176771", () => {
    for (const page of [
      "Revenues 176 771",
      "Revenues 176 771",
      "Revenues 176 771",
      "Revenues 176,771",
      "Revenues 176771",
    ])
      expect(finds("revenues of MSEK 176,771", page), page).toBe(true);
  });

  it("21.6% is found as 21.6 % and 21.6%, and not inside 121.6 or 21.65", () => {
    expect(finds("21.6%", "Operating margin 21.6 %")).toBe(true);
    expect(finds("21.6%", "Operating margin 21.6%")).toBe(true);
    expect(finds("21.6%", "Operating margin 121.6")).toBe(false);
    expect(finds("21.6%", "Operating margin 21.65")).toBe(false);
  });

  it("a number is never found inside a longer one", () => {
    expect(finds("38,166", "Profit 138 166")).toBe(false);
    expect(finds("38,166", "Profit 38 1660")).toBe(false);
    expect(finds("38,166", "Profit 38 166.5")).toBe(false);
  });

  it("the window holds the most of the claim's figures, then the claim's words", () => {
    const w = figureWindow(PAGE3, CLAIMS.profit, 400)!;
    const text = PAGE3.slice(w.start, w.end);
    expect(text.length).toBeLessThanOrEqual(400);
    for (const n of ON_PAGE.profit) expect(text).toContain(n);
    expect(text).toContain("Operating profit");
    expect(figureWindow(PAGE3, "Nothing here is 4,321,987 big", 400)).toBeNull();
  });
});

describe("a citation of a PDF page: the span that holds the claim's figures", () => {
  it("each claim's span on the cited page holds its figures, whatever slice was cited", () => {
    const { ev, cited } = atlasStore();
    const passage = ev.passages.find((p) => p.id === cited)!;
    // The margin's figures are in the cited slice: it is read as it is. The others widen to page 3's table.
    expect(claimSpan(ev, cited, CLAIMS.margin, 1_200)).toBeNull();
    for (const k of ["profit", "adjusted"] as const)
      expect(claimSpan(ev, cited, CLAIMS[k], 1_200)?.page, k).toBe(3);
    for (const [k, claim] of Object.entries(CLAIMS) as [keyof typeof CLAIMS, string][]) {
      const text = passageForClaim(ev, passage, claim, 1_200);
      expect(text.startsWith("Page 3: "), k).toBe(true);
      expect(text.length).toBeLessThanOrEqual(1_200);
      for (const n of ON_PAGE[k]) expect(text, `${k}: ${n}`).toContain(n);
      // Never a neighbouring page's text.
      expect(text).not.toContain("999 999");
    }
  });

  it("the code figure check finds every figure: no claim is downgraded for a figure the page holds", () => {
    const { ev, cited } = atlasStore();
    const claims = extractClaims(answerOf(cited), ev);
    expect(claims).toHaveLength(3);
    for (const c of claims) expect(c.missingNumbers, c.text).toEqual([]);
  });

  it("a figure the page does not hold is still missing", () => {
    const { ev, cited } = atlasStore();
    const [c] = extractClaims(
      `Operating profit reached 39,166, on revenues of 176,771 [${cited}].`,
      ev
    );
    expect(c!.missingNumbers).toEqual(["39,166"]);
  });

  it("the judge reads each claim against the span of the page that holds its figures", async () => {
    const { ev, cited } = atlasStore();
    const claims = extractClaims(answerOf(cited), ev);
    await judge(claims, ev, "everyday" as never, () => undefined);
    expect(llm.calls).toHaveLength(1);
    const input = userText(0);
    const blocks = input.split(/### Claim \d+\n/).slice(1);
    expect(blocks).toHaveLength(3);
    const keys = Object.keys(CLAIMS) as (keyof typeof CLAIMS)[];
    blocks.forEach((b, i) => {
      // Cited under the id Moe wrote, labelled with its page, no longer than a passage.
      const evidence = b.split("Cited passages:\n")[1]!;
      expect(evidence.startsWith(`[${cited}] Page 3: `)).toBe(true);
      expect(evidence.length).toBeLessThanOrEqual(`[${cited}] `.length + 1_200 + 2);
      for (const n of ON_PAGE[keys[i]!]) expect(evidence, `${keys[i]}: ${n}`).toContain(n);
    });
  });

  it("the judge reads the cited passage as before when it holds the claim's figures", async () => {
    const { ev, cited, slices } = atlasStore();
    const claims = extractClaims(`${CLAIMS.margin} [${cited}].`, ev);
    await judge(claims, ev, "everyday" as never, () => undefined);
    const input = userText(0);
    expect(input).toContain(`[${cited}] ${ev.passages[0]!.text}`);
    expect(slices[0]).toContain("21.6% (21.5)");
  });

  it("each card quotes the part of page 3 that holds its claim's figures, on page 3", () => {
    const { ev, cited } = atlasStore();
    const claims = extractClaims(answerOf(cited), ev);
    const idMap = new Map([[cited.split(".")[0]!, "s1"]]);
    const pages = new Map([[cited, 3]]);
    const { segments } = answerToSegments(
      answerOf(cited),
      claims,
      idMap,
      "cite-t",
      pages,
      passageTextFrom(ev)
    );
    const cites = segments.filter((s) => s.type === "cite");
    expect(cites).toHaveLength(3);
    const keys = Object.keys(CLAIMS) as (keyof typeof CLAIMS)[];
    cites.forEach((c, i) => {
      const passage = (c as { passages?: { page?: number; excerpt?: string }[] }).passages?.[0];
      expect(passage?.page).toBe(3);
      expect(passage!.excerpt!.length).toBeLessThanOrEqual(400);
      expect(passage!.excerpt).not.toMatch(/^Atlas Copco Group 2024 Solid orders/);
      for (const n of ON_PAGE[keys[i]!]) expect(passage!.excerpt, `${keys[i]}: ${n}`).toContain(n);
      // The figures come early in the quote, after a little context: never after a screen of chart axes.
      expect(passage!.excerpt!.indexOf(ON_PAGE[keys[i]!][0]!), keys[i]).toBeLessThan(140);
    });
  });

  it("a page with all its text in one slice: the card still quotes the figures, not the slice's head", () => {
    // A short page: the axes and the tiles fit one slice; the excerpt is a 400-character window of it.
    const short = `${AXES}\n${TILES}`;
    const { ev, cited, slices } = atlasStore(short);
    expect(slices).toHaveLength(1);
    const claims = extractClaims(`${CLAIMS.margin} [${cited}].`, ev);
    const { segments } = answerToSegments(
      `${CLAIMS.margin} [${cited}].`,
      claims,
      new Map([[cited.split(".")[0]!, "s1"]]),
      "cite-t",
      new Map([[cited, 3]]),
      passageTextFrom(ev)
    );
    const passage = (
      segments.find((s) => s.type === "cite") as { passages?: { excerpt?: string }[] }
    ).passages![0]!;
    expect(passage.excerpt).toContain("21.6% (21.5)");
  });

  it("a figure the number reader does not read (MSEK 38,166) still places the span", async () => {
    const { ev, cited } = atlasStore();
    const claim = "Operating profit reached MSEK 38,166";
    const passage = ev.passages.find((p) => p.id === cited)!;
    expect(passageForClaim(ev, passage, claim, 1_200)).toContain("Operating profit  38 166");
    expect(passageForClaim(ev, passage, claim, 400, { narrow: true })).toContain("38 166");
    const claims = extractClaims(`${claim} [${cited}].`, ev);
    await judge(claims, ev, "everyday" as never, () => undefined);
    expect(userText(0)).toContain("Operating profit  38 166");
  });

  it("a figure the cited passage backs by value is not traded for a page's axis tick", () => {
    // The passage says 19.8%; the page also carries a chart axis "0 10 20 30 40". "About 20%" stays on the passage.
    const ev = newEvidence();
    const src = fileSource(ev, "doc-m", "m.pdf", "document://m");
    const axis = toPassages(`Margin trend\n0 10 20 30 40\n${"x ".repeat(700)}`, "Page 5");
    const said = "Page 5: The operating margin was 19.8% for the year, after a weaker first half.";
    ev.setPage(src.id, [...axis, said].join("\n\n"), { state: "full", how: "file" });
    const p = addPassage(ev, src, said, { keepLines: true });
    const claim = "The operating margin was about 20%";
    expect(claimSpan(ev, p.id, claim, 1_200)).toBeNull();
    expect(passageForClaim(ev, p, claim, 400, { narrow: true })).toContain("19.8%");
    expect(extractClaims(`${claim} [${p.id}].`, ev)[0]!.missingNumbers).toEqual([]);
  });

  it("a number cut in two by the reader's slice boundary is found whole on the page", () => {
    // Page 7's text runs one paragraph past a slice: "38 166" falls across the 1,192-character cut.
    const head = "y".repeat(1_192 - "Operating profit 38".length);
    const page7 = `${head}Operating profit 38 166 for the year.`;
    const slices = toPassages(page7, "Page 7");
    expect(slices[0]!.endsWith("Operating profit 38")).toBe(true);
    const ev = newEvidence();
    const src = fileSource(ev, "doc-c", "c.pdf", "document://c");
    ev.setPage(src.id, slices.join("\n\n"), { state: "full", how: "file" });
    const p = addPassage(ev, src, slices[0]!, { keepLines: true });
    const span = claimSpan(ev, p.id, "Operating profit was 38,166", 1_200);
    expect(span?.text).toContain("Operating profit 38 166");
    expect(extractClaims(`Operating profit was 38,166 [${p.id}].`, ev)[0]!.missingNumbers).toEqual(
      []
    );
  });

  it("a passage with no page keeps its head when the claim's figures are not in it", () => {
    const ev = newEvidence();
    const src = fileSource(ev, "doc-x", "notes.txt");
    const p = addPassage(ev, src, "Our view on margins is cautious. Nothing more here.");
    const read = passageTextFrom(ev);
    expect(read(p.id, "Margins were 21.6%")).toBe(p.text);
    expect(read(p.id)).toBe(p.text);
  });
});
