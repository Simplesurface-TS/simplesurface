/**
 * The Word file as a brief (item 15): a Summary first, about the length asked (±25%), no "To come", Sources last.
 */
import { describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import { briefingOf } from "../briefing.js";
import { plainWords, shapeBrief, wordsAsked } from "../brief.js";
import { docxAgent } from "../docx.js";
import { snapshotOf } from "./helpers.js";

const para = (topic: string, n: number, cite: number) =>
  Array.from(
    { length: n },
    (_, i) =>
      `${topic} sentence ${i + 1} describes how the segment developed during the year and what drove the change in volume and price [${cite}].`
  ).join(" ");

const REPORT = [
  "# Coffee in India",
  "",
  "For the strategy team. How big is the market and where is it going.",
  "",
  "## 1 · Market size",
  "",
  para("Size", 8, 1),
  "",
  para("Size growth", 6, 2),
  "",
  "## 2 · Segments",
  "",
  para("Segments", 9, 2),
  "",
  "## 3 · Suppliers",
  "",
  "To come",
  "",
  "## 4 · Outlook",
  "",
  para("Outlook", 8, 3),
  "",
  "### 4.1 · Risks",
  "",
  "To come",
  "",
  "## Sources",
  "",
  "1. [Euromonitor: coffee in India](https://example.com/euromonitor)",
  "2. [Coffee Board annual report](https://example.com/board)",
  "3. [Retail price check](https://example.com/prices)",
  "4. [An unused source](https://example.com/unused)",
  "",
].join("\n");

const briefing = () => briefingOf(snapshotOf(REPORT), { skipEmptyParts: false });
const headingsOf = (md: string) => [...md.matchAll(/^#{1,3} (.+)$/gm)].map((m) => m[1]!.trim());

describe("how many words were asked", () => {
  it("reads the analyst's own number", () => {
    expect(wordsAsked("make a Word file, a brief of about 400 words")).toBe(400);
    expect(wordsAsked("a 600-word summary for the board")).toBe(600);
    expect(wordsAsked("make a Word file")).toBeNull();
    expect(wordsAsked(null)).toBeNull();
  });
});

describe("a brief of about 400 words", () => {
  const brief = shapeBrief(briefing(), 400);

  it("opens with a Summary, then the parts that have material in order, then Sources last", () => {
    const heads = headingsOf(brief.markdown);
    expect(heads[0]).toBe("Coffee in India");
    expect(heads[1]).toMatch(/^Summary$/);
    expect(heads.slice(2, -1)).toEqual(["1 · Market size", "2 · Segments", "4 · Outlook"]);
    expect(heads.at(-1)).toBe("Sources");
    // Something follows the Sources heading.
    expect(brief.markdown.trimEnd().split("\n").at(-1)).toMatch(/^\d+\. \[/);
  });

  it("is within 25% of the length asked", () => {
    expect(brief.words).toBeGreaterThanOrEqual(300);
    expect(brief.words).toBeLessThanOrEqual(500);
  });

  it("has no 'To come', says which parts it left out, and lists only the sources it cites, renumbered", () => {
    expect(brief.markdown).not.toMatch(/to come/i);
    expect(brief.notes).toEqual([`Left out, still "To come": 3 · Suppliers.`]);
    expect(brief.markdown).not.toContain("An unused source");
    const sources = brief.markdown.split("## Sources")[1]!;
    expect(sources).toContain("1. [Euromonitor: coffee in India]");
    for (const n of brief.markdown.split("## Sources")[0]!.matchAll(/\[(\d)\]/g))
      expect(Number(n[1])).toBeLessThanOrEqual(3);
  });

  it("a short ask is shorter, a long one longer", () => {
    const small = shapeBrief(briefing(), 200);
    const big = shapeBrief(briefing(), 800);
    expect(small.words).toBeGreaterThanOrEqual(150);
    expect(small.words).toBeLessThanOrEqual(250);
    expect(big.words).toBeGreaterThan(brief.words);
    expect(big.words).toBeGreaterThanOrEqual(600);
    expect(big.words).toBeLessThanOrEqual(1000);
  });
});

describe("a Word file with no length asked", () => {
  it("keeps the whole report, with no placeholders and no Summary that would only repeat it (11 Nov)", () => {
    const brief = shapeBrief(briefing(), null);
    const heads = headingsOf(brief.markdown);
    expect(heads.slice(0, 2)).toEqual(["Coffee in India", "1 · Market size"]);
    expect(heads).not.toContain("Summary");
    // Each part's lead sentence is said once.
    expect(brief.markdown.match(/Size sentence 1 describes/g)).toHaveLength(1);
    expect(heads.at(-1)).toBe("Sources");
    expect(brief.markdown).not.toMatch(/to come/i);
    expect(brief.markdown).not.toContain("4.1 · Risks");
    // The whole of each part is there.
    expect(brief.markdown).toContain("Size sentence 8 describes");
  });

  it("a simpledoc of one part has no Summary: it would only repeat the part's first sentence (11 Nov)", () => {
    const md = [
      "# The IVF market in Bangladesh",
      "",
      "## 1 · Market size",
      "",
      "The IVF market in Bangladesh is small but growing [1]. Clinics are mostly in Dhaka [1].",
      "",
      "## Sources",
      "",
      "1. [A clinic survey](https://example.com/ivf)",
      "",
    ].join("\n");
    for (const words of [null, 400]) {
      const b = shapeBrief(briefingOf(snapshotOf(md), { skipEmptyParts: false }), words);
      expect(headingsOf(b.markdown)).toEqual([
        "The IVF market in Bangladesh",
        "1 · Market size",
        "Sources",
      ]);
      // The first sentence is said once, under its part.
      expect(b.markdown.match(/is small but growing/g)).toHaveLength(1);
    }
  });

  it("does not add a second summary when the report's first part is one", () => {
    const md = REPORT.replace("## 1 · Market size", "## 1 · Summary");
    const b = shapeBrief(briefingOf(snapshotOf(md), { skipEmptyParts: false }), null);
    expect(headingsOf(b.markdown).filter((h) => /summary/i.test(h))).toEqual(["1 · Summary"]);
  });
});

describe("the Word file made by the agent", () => {
  it("reads the length from the answers and writes a .docx of about that size", async () => {
    const made = await docxAgent.make(briefing(), { words: "400" }, {
      onStep: () => undefined,
      onSpend: () => undefined,
      signal: new AbortController().signal,
    } as never);
    const zip = unzipSync(new Uint8Array(made.bytes));
    const xml = Buffer.from(zip["word/document.xml"]!).toString("utf8");
    const text = xml
      .replace(/<\/w:p>/g, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&");
    const words = plainWords(text);
    expect(words).toBeGreaterThanOrEqual(300);
    expect(words).toBeLessThanOrEqual(500);
    expect(text).not.toMatch(/to come/i);
    expect(made.flags.join(" ")).toContain('Left out, still "To come": 3 · Suppliers.');
    // First heading after the title is the summary; the last is Sources.
    const heads = [...xml.matchAll(/<w:pStyle w:val="Heading\d"\/>.*?<\/w:p>/g)].map((m) =>
      m[0].replace(/<[^>]+>/g, "")
    );
    expect(heads[0]).toBe("Summary");
    expect(heads.at(-1)).toBe("Sources");
  });
});
