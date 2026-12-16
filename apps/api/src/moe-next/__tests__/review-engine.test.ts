/**
 * The report-review engine's pure parts (no model or network): reading a deck, splitting a review answer into
 * comments, settling quotes of the reviewed slide by code, and the calculator. Model-driven behaviour was measured in
 * the deck POC (two Ammonia runs, 2026-09-12); these pin the code around it.
 */
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { readDeck, slidePassages, slideWords } from "../deck.js";
import { findingsFrom } from "../review.js";
import { settleQuotes } from "../check.js";
import { extractClaims } from "../cite.js";
import { evaluate } from "../calc.js";
import { newEvidence, fileSource, addPassage, webSource } from "../evidence.js";

const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const C = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"';

const shape = (text: string, ph?: string) =>
  `<p:sp>${ph ? `<p:nvSpPr><p:nvPr><p:ph type="${ph}"/></p:nvPr></p:nvSpPr>` : ""}<p:txBody>${text
    .split("\n")
    .map((l) => `<a:p><a:r><a:t>${l}</a:t></a:r></a:p>`)
    .join("")}</p:txBody></p:sp>`;

/** A two-slide deck whose file names run opposite to presentation order, with a table and a date chart. */
function sampleDeck(): Uint8Array {
  const slide = (body: string) =>
    `<p:sld ${P} ${A} ${R}><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
  const chart = `<c:chartSpace ${C} ${A}><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>$/MT</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:lineChart><c:ser>
    <c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>US</c:v></c:pt></c:strCache></c:strRef></c:tx>
    <c:cat><c:numRef><c:numCache><c:formatCode>mmm-yy</c:formatCode><c:pt idx="0"><c:v>45597</c:v></c:pt><c:pt idx="1"><c:v>45627</c:v></c:pt></c:numCache></c:numRef></c:cat>
    <c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>581</c:v></c:pt><c:pt idx="1"><c:v>0.14000000000000001</c:v></c:pt></c:numCache></c:numRef></c:val>
  </c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>`;
  return zipSync({
    "ppt/presentation.xml": strToU8(
      `<p:presentation ${P} ${R}><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>`
    ),
    "ppt/_rels/presentation.xml.rels": strToU8(
      `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>`
    ),
    // Shown first: a market snapshot with a table.
    "ppt/slides/slide2.xml": strToU8(
      slide(
        shape("Market Snapshot", "title") +
          shape("Global Capacity: 237 MMT (2023)\nEU: 20 percent") +
          shape("7", "sldNum") +
          `<p:graphicFrame><a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Year Founded:1976</a:t></a:r></a:p></a:txBody></a:tc><a:tc/></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
      )
    ),
    // Shown second: a price chart.
    "ppt/slides/slide1.xml": strToU8(
      slide(
        shape("Price Forecast", "title") +
          `<p:graphicFrame><a:graphic><a:graphicData><c:chart ${C} r:id="rId5"/></a:graphicData></a:graphic></p:graphicFrame>`
      )
    ),
    "ppt/slides/_rels/slide1.xml.rels": strToU8(
      `<Relationships><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart3.xml"/></Relationships>`
    ),
    "ppt/charts/chart3.xml": strToU8(chart),
  });
}

describe("readDeck", () => {
  it("reads slides in presentation order with text, tables and chart numbers", () => {
    const slides = readDeck(sampleDeck());
    expect(slides.map((s) => s.title)).toEqual(["Market Snapshot", "Price Forecast"]);
    expect(slides[0].path).toBe("ppt/slides/slide2.xml");
    expect(slides[0].texts).toEqual(["Global Capacity: 237 MMT (2023)\nEU: 20 percent"]); // slide number skipped
    expect(slides[0].tables[0][0]).toEqual(["Year Founded:1976", ""]);
    const chart = slides[1].charts[0];
    expect(chart.title).toBe("$/MT");
    // Excel date serials become months; float noise is trimmed.
    expect(chart.series[0].points).toEqual([
      ["2024-11", "581"],
      ["2024-12", "0.14"],
    ]);
    expect(slidePassages(slides[1]).join("\n")).toContain(
      'Chart "$/MT" (line): US: 2024-11 581; 2024-12 0.14'
    );
    expect(slideWords(slides[0])).toBeGreaterThan(5);
  });
});

describe("findingsFrom", () => {
  const ev = newEvidence();
  const slideSrc = fileSource(ev, "context-1", "Slide 56");
  addPassage(ev, slideSrc, "Year Founded:1976");
  const web = webSource(ev, {
    url: "https://www.yara.com/this-is-yara/our-history/",
    title: "Our history",
    published: "2025-01-01",
  });
  addPassage(ev, web, "Yara traces its origins to 1905.");

  it("makes one comment per finding, bullets or bold-label paragraphs, with sources listed", () => {
    const answer = [
      "The slide has an outdated founding year [F1.1].",
      "",
      '**Incorrect** — "Year Founded:1976" [F1.1]. Yara traces its origins to 1905 [S1.1]. Suggested update: "1905" [S1.1].',
      "",
      "- **Could not verify** — the ratios are the firm's own analysis.",
      "Checked and current: nothing else [S1.1].",
    ].join("\n");
    const { verdict, findings } = findingsFrom(answer, [], ev);
    expect(verdict).toBe("The slide has an outdated founding year.");
    expect(findings.map((f) => f.label)).toEqual(["Incorrect", "Could not verify", "Checked"]);
    // Slide ids vanish, web sources become numbered references with their link.
    expect(findings[0].text).toContain('"Year Founded:1976". Yara traces its origins to 1905 [1].');
    expect(findings[0].text).toContain(
      "[1] Our history (yara.com, 2025-01-01) https://www.yara.com/this-is-yara/our-history/"
    );
    expect(findings[0].text).not.toContain("**");
  });
});

describe("settleQuotes", () => {
  it("checks quotes of the reviewed slide by code and excuses figures the slide itself states", () => {
    const ev = newEvidence();
    const slide = fileSource(ev, "context-2", "Slide 12");
    addPassage(
      ev,
      slide,
      "Global Capacity: 237 MMT (2023)\nGeographical Presence North America, Asia, and Europe"
    );
    const iea = webSource(ev, { url: "https://www.iea.org/x", title: "IEA" });
    addPassage(ev, iea, "The EU accounts for 8-10% of global ammonia production.");
    const answer = [
      '"Geographical Presence: North America, Asia, and Europe" [F1.1].',
      '"Global Capacity: 999 MMT" [F1.1].',
      "The IEA puts the EU at 8-10%, not 237 MMT [S1.1].",
    ].join("\n");
    const claims = extractClaims(answer, ev);
    const settled = settleQuotes(claims, ev);
    expect(settled).toHaveLength(2);
    expect(settled[0].verdict).toBe("supported"); // punctuation differences are not misquotes
    expect(settled[1].verdict).toBe("partial"); // a figure the slide never said
    // 237 is the slide's own number, so it is not "missing" from the web passage.
    expect(claims[2].missingNumbers).toEqual([]);
  });
});

describe("calculator", () => {
  it("does compounding and refuses what it cannot parse", () => {
    expect(evaluate("(69/64)^(1/7)-1")).toBeCloseTo(0.01077, 4);
    expect(evaluate("64,000 * 2")).toBe(128000);
    expect(() => evaluate("process.exit()")).toThrow();
  });
});
