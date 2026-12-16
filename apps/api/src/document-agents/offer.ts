/**
 * What an offer says (LEAD-CONTRACT.md §2 "Offer", FileOffer in packages/shared/src/validation/moe-lead.ts): one
 * format, the price and the balance, the units, at most two questions with answers picked, how many parts have
 * material, "another format", and — when it cannot start — the plain reason. Pure: the job runner (lib/file-jobs.ts)
 * gathers the facts and stores the offer.
 */
import { suggestFileFormat, type FileFormat, type FileOffer } from "@simplesurface/shared";
import type { Tier } from "../moe-next/models.js";
import { briefingOf } from "./briefing.js";
import { agentFor, madeFormats } from "./index.js";
import type { DocumentAgent, FileHints, ReportSnapshot } from "./types.js";
import { defineTable, fill } from "../moe-content/store.js";

/** "20¢" under a dollar, "$4.10" from a dollar up. */
export function usdWords(usd: number): string {
  if (usd < 0.995) return `${Math.max(0, Math.round(usd * 100))}¢`;
  return `$${usd.toFixed(2)}`;
}

/**
 * The balance lines (copy:offer.BALANCE): `them` for "these slides", `it` for "this Word file", `plain` when the
 * balance can't be said (the start's 402). The balance, never the price (a file's cost is said once it is made).
 */
const BALANCE = {
  them: "Your balance is {{balance}}, not enough for {{what}}. Add funds to make them.",
  it: "Your balance is {{balance}}, not enough for {{what}}. Add funds to make it.",
  plain: "Your balance is too low for this file. Add funds to make it.",
};
const balanceLines = defineTable("copy:offer.BALANCE", BALANCE);

/** "Your balance is 5¢, not enough for these slides. Add funds to make them." */
export function lowBalance(balanceUsd: number, what: string): string {
  const lines = balanceLines();
  return fill(/^these\b/i.test(what) ? lines.them : lines.it, {
    balance: usdWords(balanceUsd),
    what,
  });
}

/** The start's 402 when the gate says no and the balance can't be said. */
export const balanceTooLow = (): string => balanceLines().plain;

/**
 * Why a report can't make a file (copy:offer.REPORT_LINES): too short (`noun` capitalised by code), empty, or not
 * found. `many` / `one` follow the noun ("Slides need", "Word file needs"; "make slides", "make a Word file").
 */
const REPORT_LINES = {
  too_short_many:
    "The simpledoc has {{words}} words. {{noun}} need at least {{min}}. Keep adding to it, then try again.",
  too_short_one:
    "The simpledoc has {{words}} words. {{noun}} needs at least {{min}}. Keep adding to it, then try again.",
  empty_many:
    "The simpledoc has nothing in it yet, so there is nothing to make {{noun}} from. Add something to it, then try again.",
  empty_one:
    "The simpledoc has nothing in it yet, so there is nothing to make a {{noun}} from. Add something to it, then try again.",
  not_found: "The simpledoc for this chat can't be found. Open one, then try again.",
};
const reportLines = defineTable("copy:offer.REPORT_LINES", REPORT_LINES);

/** The report for this chat can't be read (the offer, and the start). */
export const reportNotFound = (): string => reportLines().not_found;

/** "slides" → "these slides"; "Word file" → "this Word file". */
const thisFile = (agent: DocumentAgent) =>
  /s$/.test(agent.noun) ? `these ${agent.noun}` : `this ${agent.noun}`;

/** The format for this report: the one asked for, else the code rule (suggestFileFormat), else Word. */
export function offerFormat(snapshot: ReportSnapshot | null, requested?: FileFormat): FileFormat {
  if (requested) return requested;
  if (!snapshot) return "docx";
  const tableCount = snapshot.parts.reduce((t, p) => t + p.tables, 0);
  const suggested = suggestFileFormat({ aim: snapshot.aim, tableCount });
  return agentFor(suggested) ? suggested : "docx";
}

export type OfferFacts = {
  offerId: string;
  threadId: string;
  documentId: string;
  /** The report as it is now; null when it can't be found (deleted, or no access). */
  snapshot: ReportSnapshot | null;
  format: FileFormat;
  /** Provider cost → the price the analyst pays (the billing policy's margin). */
  price: (estimateUsd: number) => number;
  /** Null for an unmetered account. */
  balanceUsd: number | null;
  /** True when a low balance stops a start (billing enforced). */
  balanceEnforced: boolean;
  /** A job of this format is already being made from this report. */
  running: boolean;
  /** What the analyst said about the file in the chat (slides: reader, one slide to change). */
  hints?: FileHints;
  /** The chat's tier: the serious model costs more per slide, so its estimate (and the job's cap) is larger. */
  tier?: Tier;
};

export type BuiltOffer = Omit<FileOffer, "status" | "jobId"> & {
  /** What the start charges (kept on the stored offer, never sent with it). */
  quoteUsd: number;
  /** Provider cost the quote was priced from; the job's hard stop is 1.5× this. */
  estimateUsd: number;
};

/**
 * The words the minimum is held against. A file that leaves out parts still saying "To come" (slides) counts only the
 * parts it is made from, so a report with an aim line and no material is empty for it; a file that keeps the whole
 * report counts what the briefing holds (the aim included).
 */
export function floorWords(
  agent: DocumentAgent,
  briefing: { words: number; parts: { words: number }[] }
): number {
  return agent.skipsEmptyParts ? briefing.parts.reduce((n, p) => n + p.words, 0) : briefing.words;
}

/** Why a file can't start, in plain words; null when it can. Shared by the offer and the start. */
export function blockedReason(
  agent: DocumentAgent,
  facts: {
    words: number;
    quoteUsd: number;
    balanceUsd: number | null;
    balanceEnforced: boolean;
    running: boolean;
  }
): FileOffer["blocked"] {
  if (facts.running)
    return {
      reason: "running",
      text: `${agent.noun.charAt(0).toUpperCase()}${agent.noun.slice(1)} ${/s$/.test(agent.noun) ? "are" : "is"} already being made from this simpledoc.`,
    };
  if (facts.words < agent.minWords) {
    const lines = reportLines();
    const many = /s$/.test(agent.noun);
    return {
      reason: "too_short",
      text:
        agent.minWords > 1
          ? fill(many ? lines.too_short_many : lines.too_short_one, {
              words: String(facts.words),
              noun: `${agent.noun.charAt(0).toUpperCase()}${agent.noun.slice(1)}`,
              min: String(agent.minWords),
            })
          : fill(many ? lines.empty_many : lines.empty_one, { noun: agent.noun }),
    };
  }
  if (
    facts.balanceEnforced &&
    facts.balanceUsd !== null &&
    facts.quoteUsd > 0 &&
    facts.balanceUsd < facts.quoteUsd
  )
    return {
      reason: "balance_low",
      text: lowBalance(facts.balanceUsd, thisFile(agent)),
    };
  return null;
}

export function buildOffer(facts: OfferFacts): BuiltOffer {
  const agent = agentFor(facts.format);
  if (!agent) throw new Error(`No document agent for ${facts.format}`);
  const alternatives = madeFormats()
    .filter((f) => f !== facts.format)
    .slice(0, 3);
  const base = {
    offerId: facts.offerId,
    threadId: facts.threadId,
    format: facts.format,
    documentId: facts.documentId,
    alternatives,
    balanceUsd: facts.balanceUsd,
  };
  const s = facts.snapshot;
  if (!s) {
    return {
      ...base,
      documentTitle: "",
      units: "",
      quoteUsd: 0,
      estimateUsd: 0,
      questions: [],
      partsWithMaterial: 0,
      partsTotal: 0,
      blocked: {
        reason: "no_report",
        text: reportNotFound(),
      },
    };
  }
  const briefing = briefingOf(s, { skipEmptyParts: agent.skipsEmptyParts });
  const quote = agent.quote(s, facts.hints, facts.tier);
  const quoteUsd = quote.usd > 0 ? facts.price(quote.usd) : 0;
  return {
    ...base,
    documentTitle: s.title,
    units: quote.units.slice(0, 80),
    quoteUsd,
    estimateUsd: quote.usd,
    questions: agent.questions(s, facts.hints).slice(0, 2),
    partsWithMaterial: s.parts.filter((p) => p.hasMaterial).length,
    partsTotal: s.parts.length,
    blocked: blockedReason(agent, {
      words: floorWords(agent, briefing),
      quoteUsd,
      balanceUsd: facts.balanceUsd,
      balanceEnforced: facts.balanceEnforced,
      running: facts.running,
    }),
  };
}

/** "3 of 6 parts still say "To come". Make slides from the 3 parts that have material, or keep working first." */
export function partsToComeText(agent: DocumentAgent, withMaterial: number, total: number): string {
  const missing = total - withMaterial;
  return `${missing} of ${total} part${total === 1 ? "" : "s"} still say${missing === 1 ? "s" : ""} "To come". Make ${agent.noun} from the ${withMaterial} part${withMaterial === 1 ? "" : "s"} that ha${withMaterial === 1 ? "s" : "ve"} material, or keep working first.`;
}
