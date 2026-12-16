// Where an answer's citations point: for each claim, the passages it cites with the page each sits on. Kept on the
// turn's record (the `answer` write step) so the bench can check that a citation of a long PDF names the page the figure
// is on. Pure over the claims and the evidence store; nothing here reaches a prompt.
import type { Claim } from "./cite.js";
import { resolveCitation, type EvidenceStore } from "./evidence.js";
import { placeOf } from "./readers/page.js";

/** One claim of the answer and the passages it cites; `page` is the passage's "Page N:" label, null when it has none. */
export type CitedClaim = {
  claim: string;
  cites: { id: string; page: number | null; text: string }[];
};

/** Claims kept on the record, and how much of a claim and of a passage. */
const MAX_CLAIMS = 40;
const CLAIM_CHARS = 300;
const PASSAGE_CHARS = 1_200;

const PASSAGE_ID = /^[SFI]\d+\.\d+$/;

/** The answer's cited passages by claim (claims that cite no passage are left out). */
export function citedPlaces(claims: Claim[], ev: EvidenceStore): CitedClaim[] {
  const out: CitedClaim[] = [];
  for (const c of claims) {
    const cites: CitedClaim["cites"] = [];
    for (const id of c.cites) {
      if (!PASSAGE_ID.test(id)) continue;
      const hit = resolveCitation(ev, id);
      const p = hit?.passages[0];
      if (p) cites.push({ id, page: placeOf(p.text), text: p.text.slice(0, PASSAGE_CHARS) });
    }
    if (cites.length) out.push({ claim: c.text.slice(0, CLAIM_CHARS), cites });
    if (out.length >= MAX_CLAIMS) break;
  }
  return out;
}
