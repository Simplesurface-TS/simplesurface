/** Doubts the figure records let code log about an answer (wave 1 batch 1, C9). No model call. */
import { describe, expect, it } from "vitest";
import { addPassage, calcSource, newEvidence, webSource } from "../evidence.js";
import { extractClaims } from "../cite.js";
import { claimDoubts, ratioDoubts } from "../doubts.js";

const ERICSSON =
  "## Ericsson full-year 2025 results\n\n| SEK million | 2025 | 2024 |\n| --- | --- | --- |\n| Net sales | 235,000 | 247,000 |\n| Operating income | 27,000 | 24,000 |";

function store(text: string, title = "Ericsson results") {
  const ev = newEvidence();
  const s = webSource(ev, { url: "https://example.com/r", title });
  const p = addPassage(ev, s, text, { keepLines: true });
  return { ev, id: p.id };
}

/** The claim as the checker model returns it: what it is about, and for when. */
function claimsOf(answer: string, ev: ReturnType<typeof newEvidence>, about: string, period = "") {
  const claims = extractClaims(answer, ev);
  for (const c of claims) {
    c.about = about;
    if (period) c.period = period;
  }
  return claims;
}

describe("doubts from the figure records", () => {
  it("entity_in_source: a figure of another company's table is doubted", () => {
    const { ev, id } = store(ERICSSON);
    const claims = claimsOf(
      `Atlas Copco's revenue was SEK 235,000 million in 2025 [${id}].`,
      ev,
      "Atlas Copco"
    );
    const d = claimDoubts(claims, "", ev);
    expect(d.map((x) => x.kind)).toEqual(["entity_in_source"]);
    // The entity the table is about passes.
    const ok = claimsOf(
      `Ericsson's revenue was SEK 235,000 million in 2025 [${id}].`,
      ev,
      "Ericsson"
    );
    expect(claimDoubts(ok, "", ev)).toEqual([]);
  });

  it("period_matches: a claim for another year than the figure's", () => {
    const { ev, id } = store(ERICSSON);
    const claims = claimsOf(
      `Ericsson's net sales were SEK 247,000 million [${id}].`,
      ev,
      "Ericsson",
      "2025"
    );
    const d = claimDoubts(claims, "", ev);
    expect(d.map((x) => x.kind)).toEqual(["period_matches"]);
    const right = claimsOf(
      `Ericsson's net sales were SEK 235,000 million [${id}].`,
      ev,
      "Ericsson",
      "2025"
    );
    expect(claimDoubts(right, "", ev)).toEqual([]);
  });

  it("derived_unbacked: a figure no record, calculation or written sum has", () => {
    const { ev, id } = store("Sales were 400 USD million in 2024 and 500 USD million in 2025.");
    calcSource(ev, {
      expression: "500 / 400 - 1",
      result: "0.25",
      label: "growth",
      percent: "25%",
    });
    const answer = `Sales grew 25% [${id}]. Margin was 31.4% in 2025.`;
    const d = claimDoubts(extractClaims(answer, ev), answer, ev);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ kind: "derived_unbacked" });
    expect(d[0]!.why).toContain("31.4%");
  });

  it("a figure that is the answer's own written sum is backed", () => {
    const { ev, id } = store("Sales were 400 USD million.");
    const answer = `Sales were 400 USD million [${id}], which is 400 × 2 = 800 USD million.`;
    expect(claimDoubts(extractClaims(answer, ev), answer, ev)).toEqual([]);
  });

  it("ratio_word: 'doubled' that the figures do not bear out", () => {
    expect(ratioDoubts("Sales tripled from 100 to 150 million.")).toHaveLength(1);
    expect(ratioDoubts("Sales doubled from 100 to 205 million.")).toEqual([]);
    expect(ratioDoubts("Sales doubled [S1.1].")[0]!.why).toContain("no two figures");
  });
});
