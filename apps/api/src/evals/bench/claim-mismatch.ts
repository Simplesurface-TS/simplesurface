// Warn-only claim mismatch (H6, Check a run's "What Moe did"): where Moe's prose says it did something the ledger does
// not hold as done, or says it did not do something the ledger holds as done. Read on the Bench only: it never changes
// the answer and Moe never sees it.
//
// The facts are check-claims.ts's typed ones (DoneFact), built here from the ledger alone, and an item is
// tested with the same `coveringFact` the answer check uses. Only sentences in Moe's own voice ("I placed…", "I
// couldn't…") that name something the ledger can hold (the canvas, a picture, the simpledoc, a file) are read.
import { FILING_SHAPES, isDone, type ClaimMismatch, type LedgerEntry } from "@simplesurface/shared";
import {
  coveringFact,
  type DoneFact,
  type FactShape,
  type TurnFacts,
} from "../../moe-next/check-claims.js";

/** Moe saying it did something. */
const CLAIM =
  /\b(?:I|I've|I have|I’ve)\s+(?:also\s+|now\s+|just\s+|already\s+)?(?:placed|put|added|drawn|drew|made|created|filed|moved|removed|deleted|changed|updated|edited|generated|inserted|shortened|rewrote|rewritten|sent)\b|\b(?:is|are)\s+now\s+(?:on|in)\s+(?:the|your)\s+(?:canvas|simple ?doc)\b/i;
/** Moe saying it did not, or could not. */
const DENIAL =
  /\b(?:I|I've|I have)\s+(?:can't|cannot|couldn't|could not|wasn't able to|was unable to|haven't|have not|didn't|did not|never)\b|\bI'm (?:not able|unable) to\b/i;

type Family = "canvas" | "image" | "simpledoc" | "file";

const FAMILY_TOOLS: Record<Family, readonly string[]> = {
  canvas: ["place_on_canvas", "change_on_canvas"],
  image: ["generate_image", "place_on_canvas"],
  simpledoc: ["put_in_report", "edit_simpledoc"],
  file: ["make_file"],
};

/** What a sentence is about, as the ledger can hold it; null for anything else. */
function familyOf(s: string): Family | null {
  if (/\b(images?|pictures?|illustrations?|drawings?)\b/i.test(s)) return "image";
  if (/\bcanvas\b/i.test(s)) return "canvas";
  if (/\b(simple ?doc|report)\b/i.test(s)) return "simpledoc";
  if (/\b(spreadsheet|excel|workbook|xlsx|slides?|deck|pptx|docx|word file)\b/i.test(s))
    return "file";
  return null;
}

/** A filing as the ledger holds it: of every shape (the ledger does not say which), so any shape named is covered. */
const ALL_SHAPES: ReadonlySet<FactShape> = new Set<FactShape>([...FILING_SHAPES, "text", "parts"]);

/** The turn's typed facts (check-claims.ts DoneFact), from what the ledger holds as done. */
function factsOfLedger(entries: readonly LedgerEntry[]): TurnFacts {
  const done = entries.filter(isDone);
  const facts: DoneFact[] = [];
  const blocks = done.filter((e) => FAMILY_TOOLS.canvas.includes(e.tool));
  if (blocks.length)
    facts.push({ of: "canvas", line: "canvas", kinds: blocks.map((e) => e.kind ?? "block") });
  const drawn = done.filter((e) => e.tool === "generate_image");
  const placed = blocks.filter((e) => e.kind === "image");
  if (drawn.length || placed.length)
    facts.push({
      of: "image",
      line: "image",
      onCanvas: placed.length > 0 || drawn.some((e) => e.onCanvas === true),
    });
  if (drawn.some((e) => e.onCanvas === true))
    facts.push({ of: "canvas", line: "canvas", kinds: ["image"] });
  for (const e of done.filter((x) => FAMILY_TOOLS.simpledoc.includes(x.tool)))
    facts.push({ of: "filing", line: e.tool, shapes: ALL_SHAPES, parts: [] });
  for (const e of done.filter((x) => x.tool === "make_file"))
    facts.push({ of: "file", line: "make_file", format: e.kind ?? null });
  return { lines: [], done: facts };
}

const sentencesOf = (answer: string): string[] =>
  answer
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * The warnings for one turn: each sentence that claims an action the ledger does not hold as done (on the row of that
 * action when there is one that did not land, else on no row), and each that denies one the ledger holds as done.
 */
export function claimMismatches(answer: string, entries: readonly LedgerEntry[]): ClaimMismatch[] {
  const facts = factsOfLedger(entries);
  const out: ClaimMismatch[] = [];
  for (const quote of sentencesOf(answer)) {
    const family = familyOf(quote);
    if (!family) continue;
    // A part number the ledger cannot name is left out of the test (filings keep no part in the ledger).
    const item = quote.replace(/\b(?:part|section)\s+\d{1,3}\b/gi, "");
    const ofFamily = entries.filter((e) => FAMILY_TOOLS[family].includes(e.tool));
    const covered = coveringFact(item, facts) !== null;
    if (DENIAL.test(quote)) {
      const row = ofFamily.filter(isDone).at(-1);
      if (covered && row) out.push({ seq: row.seq, kind: "denies_done", quote });
    } else if (CLAIM.test(quote) && !covered) {
      const row = ofFamily.filter((e) => !isDone(e)).at(-1);
      out.push({ seq: row?.seq ?? null, kind: "claims_done", quote });
    }
  }
  return out;
}
