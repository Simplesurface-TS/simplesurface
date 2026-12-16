// The citation check (catalogue id `citation`): Moe's own (moe-next/cite.ts), run over one section. Citation ids that
// resolve to nothing are removed (never shown as a chip); every figure in a cited sentence must appear in a passage it
// cites, or in a calculation it cites. A sentence with a figure and no citation is counted too.
import { defineNumber } from "../../moe-content/store.js";
import { cleanCitations, extractClaims, type Claim } from "../../moe-next/cite.js";
import type { EvidenceStore } from "../../moe-next/evidence.js";

/** In gate mode, a section is held back when fewer than this share of its figure claims are backed. */
const gateBackedPct = defineNumber("setting:check.citation.gate_backed_pct", 80);

/** The check's settings as they stand in the request's scope. */
export const citationSettings = () => ({ gateBackedPct: gateBackedPct() });

export type CitationResult = {
  /** The section with unknown citation ids removed. */
  markdown: string;
  /** The ids removed. */
  dropped: string[];
  /** Claims that state a figure: backed (cited, every figure in its passages) or not. */
  figureClaims: number;
  backed: number;
  /** The claims with a figure no cited passage holds, or a figure with no citation. */
  flagged: Claim[];
  holds: boolean;
};

export async function citationCheck(
  markdown: string,
  ev: EvidenceStore,
  opts: { gateBackedPct?: number } = {}
): Promise<CitationResult> {
  // The figures of every page read are in the record before any claim is checked against them.
  await ev.settled();
  const { answer, dropped } = cleanCitations(markdown, ev);
  const claims = extractClaims(answer, ev);
  const withFigures = claims.filter(
    (c) =>
      c.missingNumbers.length || c.uncitedNumbers.length || (c.cites.length && /\d/.test(c.text))
  );
  const flagged = withFigures.filter((c) => c.missingNumbers.length || c.uncitedNumbers.length);
  const backed = withFigures.length - flagged.length;
  const holds =
    withFigures.length > 0 &&
    (backed / withFigures.length) * 100 < (opts.gateBackedPct ?? gateBackedPct());
  return { markdown: answer, dropped, figureClaims: withFigures.length, backed, flagged, holds };
}
