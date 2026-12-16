/**
 * The chat's coverage rule (moe-next/cite.ts coveringMark) decides only what the claim judge reads. A sentence with no
 * mark of its own never becomes slide or simpledoc material because a nearby mark's source holds the same number
 * (PR 1073 attack review, M1: the source's 3.88% is Brent's move, not Wipro's revenue). The deck's material path and
 * filing's figure check stay as on staging: the uncited sentence's figure goes, the marked sentence stays.
 */
import { describe, expect, it } from "vitest";
import type { SourceFigures } from "@simplesurface/shared/figures";
import { checkFigures } from "../../moe-next/filing/figure-check.js";
import { ledgerOf } from "../../moe-next/filing/__tests__/helpers.js";
import { citedOnly } from "../deck-material.js";

const OIL =
  "OIL REVERSES COURSE Brent crude futures rose 3.88% to settle at $98.29 a barrel, as investors refocused on uncertainties.";
const GARTNER =
  "Gartner Forecasts Worldwide IT Spending to Grow 15% in 2027, Totaling $7.35 Trillion. ORLANDO, Fla., October 21, 2026.";
const RATES =
  "The repo rate is 5.50 per cent. Inflation was 12% in 2022 and GDP grew 7% last year.";

const ledgers =
  (byN: Record<number, string>) =>
  (n: number): SourceFigures | null =>
    byN[n] ? ledgerOf(byN[n]!, `s${n}`) : null;
const filing = (md: string, byN: Record<number, string>) => checkFigures(md, ledgers(byN)).markdown;
const deck = (md: string, byN: Record<number, string>) => citedOnly(filing(md, byN));

// [case, answer text, sources, the figure that must not reach material, what stays]
const ATTACKS: [string, string, Record<number, string>, string, string][] = [
  [
    "another entity's number",
    "Wipro's revenue rose 3.88% in the quarter. Brent settled at $98.29 [1].",
    { 1: OIL },
    "3.88%",
    "Brent settled at $98.29 [1].",
  ],
  [
    "Moe's own estimate",
    "My read: TCS has about 15% upside from here. Gartner sees $7.35 trillion of IT spend [1].",
    { 1: GARTNER },
    "15%",
    "Gartner sees $7.35 trillion of IT spend [1].",
  ],
  [
    "a coinciding round number",
    "Infosys cut 7% of jobs. GDP grew [1].",
    { 1: RATES },
    "7%",
    "GDP grew [1].",
  ],
  [
    "a rounded value",
    "Brent was at about $98 a barrel. Risk remains [1].",
    { 1: OIL },
    "$98 ",
    "Risk remains [1].",
  ],
  [
    "a mark after the full stop",
    "Wipro rose 3.88%. Brent settled at $98.29. [1]",
    { 1: OIL },
    "3.88%",
    "[1]",
  ],
];

describe("a nearby mark never makes an uncited sentence material (deck and filing as on staging)", () => {
  for (const [name, md, src, figure, stays] of ATTACKS)
    it(name, () => {
      for (const out of [deck(md, src), filing(md, src)]) {
        expect(out).not.toContain(figure);
        expect(out).toContain(stays);
      }
    });
});
