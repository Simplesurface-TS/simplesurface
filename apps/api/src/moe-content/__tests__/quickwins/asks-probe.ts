/**
 * The asks guards (moe-next/asks.ts) over a fixed set of phrases: what each test says, and the words that made it.
 * Taken on the code before its rules moved to the store; the rules' defaults must say the same to every phrase.
 */
import {
  askMatches,
  asksForNewSimpledoc,
  inTheirWords,
  moesAssumptionNote,
  offerArgs,
  splitAssumptions,
} from "../../../moe-next/asks.js";
import { json } from "./harness.js";

/** Phrases the guards read: asks, go-aheads, storylines and near misses. */
export const ASK_PHRASES = [
  "yes",
  "Yes, make them",
  "looks right, go",
  "sounds good",
  "ok",
  "okay go ahead",
  "let's go with your recommendations",
  "go with the second option please",
  "I approve",
  "make the deck",
  "start",
  "yes but first tell me more about the market size in India and its growth since 2019",
  // Nine words: a go-ahead only when the short-reply cap is above 8.
  "yes go ahead and make the deck for me",
  "no",
  "Put this in the report",
  "add it to section 3",
  "file the answer",
  "what's in the table of contents?",
  "update the simple doc",
  "save these numbers",
  "Make me a 5-slide deck",
  "Make slides from this",
  "Can I get an Excel model?",
  "export as csv",
  "put it in a word document",
  "a powerpoint please",
  "download the file",
  "How big is the market?",
  // A source document's name (rule:asks.SOURCE_DOCUMENT, 12 Nov): no ask for the simpledoc.
  "Using Atlas Copco's 2024 annual report, what was revenue?",
  // Where code files an answer written with no tools (rule:asks.NEW_SIMPLEDOC, 12 Nov).
  "put a short summary of this in a new simpledoc",
  "storyline: 4 slides",
  "Here is the storyline. 1. Market 2. Players",
  "4 slides",
  "4-slide",
  "four slides",
  "5-slide",
  "The deck has 6 slides: cover, market, players, prices, outlook, sources",
  "",
];

export function composeAsks(): Record<string, string> {
  const rows = ASK_PHRASES.map((p) => ({
    phrase: p,
    // The record's "held the ask words" (askMatches): a warning on the Bench, never a decision (11 Nov).
    report: askMatches(p).report !== null,
    reportWithQuestion: askMatches(p, "Shall I put this into the report?").report !== null,
    // C4b: make_file reads no word pattern (the file-word, go-ahead and storyline tests are retired).
    matches: askMatches(p, "Shall I put this into the report?"),
    // Code's filing of an answer written with no tools goes to a new simpledoc on these words (forcedInto).
    newSimpledoc: asksForNewSimpledoc(p),
  }));
  const said = "Use 8% growth for 2025 and a base of 1,200 stores; the reader is the board";
  const assumptions = [
    "8% growth for 2025",
    "1200 stores",
    "the reader is the board",
    "prices fall 3% a year",
    "the market is mostly urban",
    "growth stays at twelve percent",
    "board members read it",
    // Exactly half its words are the analyst's: theirs at a 50% threshold, Moe's above it.
    "board growth pricing margins",
  ];
  return {
    "asks.txt": json(rows),
    "assumptions.txt": json({
      inTheirWords: assumptions.map((a) => [a, inTheirWords(a, said)]),
      split: splitAssumptions(assumptions.join("; "), said),
      offer: offerArgs({ assumptions: assumptions.join("; "), slides: 6 }, said),
      note: moesAssumptionNote({
        extra: {
          moesAssumptions: [
            "2% churn.",
            "5% price rise",
            "10% margin",
            "3 new stores",
            "4% growth",
            "6% tax",
          ],
        },
      }),
      noteNone: moesAssumptionNote({ extra: { moesAssumptions: [] } }) ?? null,
    }),
  };
}
