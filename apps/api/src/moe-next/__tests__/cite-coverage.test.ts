/**
 * The chat's claims under the coverage rule (sprint G; records-fb, research turn 41349496, message 5: "Checked 73
 * claims" were 38 table rows and 35 bare marks with empty text, 32 of which came back "claim text is empty"; no prose
 * sentence was checked). A mark after the full stop stays with its sentence; a sentence that states a figure is checked
 * against the mark that covers it; a unit that is only marks is no claim.
 */
import { describe, expect, it } from "vitest";
import { addPassage, newEvidence, webSource } from "../evidence.js";
import { coveringMark, extractClaims } from "../cite.js";

function store(text: string) {
  const ev = newEvidence();
  const s = webSource(ev, { url: "https://example.com/oil", title: "Reuters" });
  const p = addPassage(ev, s, text);
  return { ev, id: p.id };
}
const OIL =
  "OIL REVERSES COURSE Brent crude futures rose 3.88% to settle at $98.29 a barrel, as investors refocused on uncertainties about Middle East supply.";

describe("claims of a paragraph closed by one mark (records-fb msg 5, the Brent paragraph)", () => {
  it("gives each sentence its real text: none is empty, the figures are checked against the covering mark", () => {
    const { ev, id } = store(OIL);
    const claims = extractClaims(
      `Oil relief was also unstable: Brent settled at **$98.29 a barrel** on November 5 after rebounding **3.88%** that day. The election did not eliminate Middle East supply risk. [${id}]`,
      ev
    );
    expect(claims.map((c) => c.text)).toEqual([
      "Oil relief was also unstable: Brent settled at **$98.29 a barrel** on November 5 after rebounding **3.88%** that day.",
      "The election did not eliminate Middle East supply risk.",
    ]);
    expect(claims.every((c) => c.cites.length === 1 && c.cites[0] === id)).toBe(true);
    expect(claims[0]!.missingNumbers).toEqual([]);
    expect(claims[0]!.uncitedNumbers).toEqual([]);
  });

  it("a wrong figure in a covered sentence is still found missing", () => {
    const { ev, id } = store(OIL);
    const [c] = extractClaims(`Brent settled at $98.30 a barrel. Supply risk remains. [${id}]`, ev);
    expect(c!.cites).toEqual([id]);
    expect(c!.missingNumbers).toEqual(["$98.30"]);
  });

  it("a sentence with no figure takes no mark it does not carry (no new check, no new rewrite)", () => {
    const { ev, id } = store(OIL);
    const [first] = extractClaims(
      `Oil relief was unstable. Brent settled at $98.29 a barrel [${id}].`,
      ev
    );
    expect(first!.text).toBe("Oil relief was unstable.");
    expect(first!.cites).toEqual([]);
    expect(first!.uncitedNumbers).toEqual([]);
  });

  it("a mark never reaches back across a line break", () => {
    const { ev, id } = store(OIL);
    const [first] = extractClaims(
      `Brent settled at $98.29 a barrel.\nSupply risk remains [${id}].`,
      ev
    );
    expect(first!.cites).toEqual([]);
    expect(first!.uncitedNumbers).toEqual(["$98.29"]);
  });

  it("a line that is only marks is no claim: never checked, counted or labelled", () => {
    const { ev, id } = store(OIL);
    const claims = extractClaims(
      `| Measure | Value |\n| --- | --- |\n| Brent | $98.29 |\n[${id}]\n\nSupply risk remains. [${id}]`,
      ev
    );
    expect(claims.every((c) => c.text.length > 0)).toBe(true);
    expect(claims.map((c) => c.text)).toEqual(["| Brent | $98.29 |", "Supply risk remains."]);
  });

  it("a mark between sentences still belongs to the sentence before it", () => {
    const { ev, id } = store(OIL);
    const claims = extractClaims(`Brent rose 3.88% [${id}]. Supply risk remains.`, ev);
    expect(claims.map((c) => c.cites.length)).toEqual([1, 0]);
  });
});

describe("coveringMark", () => {
  const MARK = /\[\d+\]/g;
  it("is the first mark after a point on its line, else null", () => {
    expect(coveringMark("A 5%. B [2]. C [3].", 5, MARK)).toBe("[2]");
    expect(coveringMark("A 5%.\nB [2].", 5, MARK)).toBeNull();
    expect(coveringMark("A 5%.", 5, MARK)).toBeNull();
  });
  it("takes the whole run of marks written side by side, and stops at words", () => {
    expect(coveringMark("A 5%. B [1][2].", 5, MARK)).toBe("[1][2]");
    expect(coveringMark("A 5%. B [1], [2]; [3] and [4].", 5, MARK)).toBe("[1], [2]; [3]");
  });
});

describe("a paragraph closed by two marks (PR 1073 attack review)", () => {
  it("the covered sentence is read against both sources", () => {
    const ev = newEvidence();
    const a = webSource(ev, { url: "https://example.com/oil", title: "Reuters" });
    const pa = addPassage(ev, a, OIL);
    const g = webSource(ev, { url: "https://example.com/gartner", title: "Gartner" });
    const pg = addPassage(ev, g, "Worldwide IT spending will total $7.35 trillion in 2027.");
    const [brent] = extractClaims(
      `Brent settled at $98.29. Gartner sees $7.35 trillion [${pa.id}][${pg.id}].`,
      ev
    );
    expect(brent!.cites).toEqual([pa.id, pg.id]);
    expect(brent!.missingNumbers).toEqual([]);
  });
});
