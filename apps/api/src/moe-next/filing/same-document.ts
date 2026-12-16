/**
 * One document under two addresses (staging 12 Nov, thread a44793f8, step 3): the analyst uploaded the annual report
 * PDF Moe had read from the web, Moe read the upload, and the simpledoc's Sources list got the same report twice, [1] at
 * its web address and [3] at the workspace file's. Nothing in the record links the two (no origin URL on the upload,
 * no hash on the saved page); what does is the text: the reader got the same 785,489 characters from both. So two
 * sources are one document when their texts are the same, long enough that it is no coincidence. Pure.
 */
import type { SourceFigures } from "@simplesurface/shared/figures";

/** Shorter texts are never matched: a stub or an error page could repeat. */
const MIN_CHARS = 2_000;
/** How much of each text is compared, once their lengths agree. */
const COMPARED = 20_000;
/** How many figures of two ledgers are compared, once their lengths agree. */
const FIGURES = 40;

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Two bodies are the same document: the same length (whitespace aside) and the same opening text. */
export function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = norm(a);
  const y = norm(b);
  return (
    x.length >= MIN_CHARS && x.length === y.length && x.slice(0, COMPARED) === y.slice(0, COMPARED)
  );
}

/**
 * Two ledgers are of the same document: read from texts of the same length, with the same figures at the same places
 * (the evidence store keeps a page's ledger, not always its text, for a source of an earlier turn).
 */
export function sameLedger(a: SourceFigures | null, b: SourceFigures | null): boolean {
  if (!a || !b || a.chars < MIN_CHARS || a.chars !== b.chars) return false;
  // The same opening line (a page's figures are read in slices, so one side may not have them all yet).
  const lead = a.head.lead?.trim();
  if (lead && lead.length >= 20 && lead === b.head.lead?.trim()) return true;
  const fa = a.figures.filter((f) => f.id.includes("@")).slice(0, FIGURES);
  const fb = b.figures.filter((f) => f.id.includes("@")).slice(0, FIGURES);
  return (
    fa.length >= 5 &&
    fa.length === fb.length &&
    fa.every((f, i) => f.at === fb[i]!.at && f.value === fb[i]!.value)
  );
}
