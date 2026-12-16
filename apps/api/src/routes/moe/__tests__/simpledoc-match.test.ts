/** F1: which simpledoc of the workspace a filing or a DOCX goes into, by address or by title. */
import { describe, expect, it } from "vitest";
import {
  addressOf,
  sameTitleDoc,
  sameTitleKey,
  simpledocIdOf,
  titleMatches,
  titleOverlap,
} from "../simpledoc-match.js";

const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b2";
const DOCS = [
  { id: A, title: "Vacuum pumps — Europe" },
  { id: B, title: "Atlas Copco 5-year revenue model" },
];

describe("a simpledoc's address", () => {
  it("reads document://<id> or the id alone; anything else is no address", () => {
    expect(simpledocIdOf(addressOf(A))).toBe(A);
    expect(simpledocIdOf(` ${A.toUpperCase()} `)).toBe(A);
    expect(simpledocIdOf("document://my-notes")).toBeNull();
    expect(simpledocIdOf(42)).toBeNull();
  });
});

describe("the same title, and a close one", () => {
  it("case, spacing and punctuation aside, two titles are the same", () => {
    expect(sameTitleKey("Vacuum Pumps  –  EUROPE!")).toBe(sameTitleKey("vacuum pumps europe"));
    expect(sameTitleKey("Bombas de vacío, Europa")).toBe("bombas de vacío europa");
  });

  it("closeness is the share of words the titles have in common", () => {
    expect(titleOverlap("Atlas Copco revenue model", DOCS[1]!.title)).toBeCloseTo(4 / 6, 5);
    expect(titleOverlap("UK heat pump market", "Heat pumps UK")).toBeCloseTo(2 / 5, 5);
    expect(titleOverlap("", "x")).toBe(0);
  });

  it("finds the same title and the close ones, never the one the analyst chose not to use", () => {
    expect(titleMatches("vacuum pumps europe", DOCS, null, 60)).toEqual({
      same: [DOCS[0]],
      near: [],
    });
    expect(titleMatches("Atlas Copco revenue model", DOCS, null, 60)).toEqual({
      same: [],
      near: [DOCS[1]],
    });
    // The threshold is the Bench's: at 70% that title is not close.
    expect(titleMatches("Atlas Copco revenue model", DOCS, null, 70).near).toEqual([]);
    expect(titleMatches("Atlas Copco revenue model", DOCS, B, 60).near).toEqual([]);
    expect(titleMatches("Lithium prices", DOCS, null, 60)).toEqual({ same: [], near: [] });
  });

  it("a DOCX takes a simpledoc by title only when exactly one has it", () => {
    expect(sameTitleDoc("VACUUM PUMPS: Europe", DOCS)).toBe(A);
    expect(
      sameTitleDoc("Vacuum pumps Europe", [...DOCS, { id: "x", title: "Vacuum pumps Europe" }])
    ).toBe(null);
    expect(sameTitleDoc("Something else", DOCS)).toBeNull();
  });
});
