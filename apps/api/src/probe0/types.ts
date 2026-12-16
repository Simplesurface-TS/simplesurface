// Data shapes for probe-0 (PROBE-0-BRIEF-2026-09-24.md §6). Written once, in full, so every
// later step imports from one place. Not every type here is consumed by steps 0-3 — the plan
// types (Plan, PlanField, Target) are; the rest (Source, Passage, Bound, Candidate, Pick,
// CheckResult, FieldResult, LedgerEntry, CallLog) are declared now because the brief specifies
// their exact shape and later steps (4-9) import them without needing to touch this file again.

import type { SourceGroup } from "./sources.js";

export type Dim = "period" | "region" | "entity" | "measure" | "sign" | "unit" | "currency";
export type DimState = "ok" | "absent" | "ambiguous" | "mismatch" | "n/a";

export type PlanField = {
  id: string;
  exhibitId: string;
  targetId: string;
  label: string;
  concept: string;
  measure: "level" | "share" | "growth" | "price";
  units: string[];
  currencies: string[]; // [] = no currency
  region: string;
  period: string;
  /** "fiscal_year": a fiscal year named by the year it ends in ("FY2025"; lang.ts en-in). */
  granularity: "year" | "quarter" | "fiscal_year";
  forecast: boolean;
  currentPeriod: boolean;
  entity: null | { from: string; to: string };
  signed: boolean;
  /** One plain sentence: exactly what the number measures -- its base and scope (gross or net,
   *  all or reimbursable, the aggregate), period type and unit. Resolved by plan.ts's loadPlan()
   *  from the plan's `definitions` (concept or concept:measure) unless the field carries its own. */
  definition: string;
  /** Short phrases naming the known look-alikes (another base, scope or aggregate) that are not
   *  this field's number -- what the checkers found delivered or near-missed in its place. */
  notThis: string[];
};

/** A definition shared by every field of a concept ("market_sales") or of a concept and measure
 *  ("pharma_trade_exports:growth"): the plan's `definitions` map, keyed that way. */
export type FieldDefinition = { definition: string; notThis: string[] };

export type Target = {
  id: string;
  fieldIds: string[];
  queries: [string, string];
  highlightQuery: string;
};

export type Plan = {
  asOf: "2026-09-24";
  /** A short, human name for the plan-picker seam (plan.ts listPlans()), e.g. "Containerboard market". */
  title: string;
  section: "market";
  fields: PlanField[];
  targets: Target[];
  exhibits: string[];
  /** Shared field definitions, keyed by concept or `concept:measure` (see FieldDefinition). */
  definitions?: Record<string, FieldDefinition>;
};

export type Source = {
  id: string /* "S3" */;
  url: string /* full URL, query string kept */;
  title: string;
  host: string;
  tier: 1 | 2 | 3 | 4;
  format: "html" | "pdf";
  exaPublished: string | null;
  textDate: string | null;
  pageDate: string | null;
  pageDateFrom: "exa" | "text" | "none";
  chars: number;
  readInFull: boolean;
  convention: "dot-decimal" | "comma-decimal" | "unknown";
  contentSha256: string;
  via: "known" | "lap1" | "lap2a" | "chase";
  readMs: number;
  fetchedAt: string;
};

export type Passage = {
  id: string /* "S3-p2" */;
  sourceId: string;
  kind: "sentence" | "table_row";
  text: string;
  start: number;
  end: number;
  locator: string /* "paragraph 4" | "table 2, row Europe" */;
  caption?: string;
  headers?: string[];
  rowLabel?: string;
  /** The last markdown heading line ("## ...", "#" marks stripped) above this passage on the
   *  page (cut.ts). A heading inside the passage itself is found by bind.ts at the candidate. */
  heading?: string;
};

export type Bound = {
  state: "bound" | "ambiguous" | "absent";
  token?: string;
  via?:
    | "pattern"
    | "clause"
    | "sentence"
    | "cell"
    | "header"
    | "caption"
    | "heading"
    | "page"
    | "relative";
};

export type Candidate = {
  id: string /* "S3-p2#n1" */;
  passageId: string;
  raw: string /* "more than 42.1 million tonnes" */;
  value: number;
  start: number;
  end: number;
  qualifier: "none" | "approx" | "lower" | "upper" | "estimate";
  scaleWord?: string;
  unit?: string;
  currency?: string;
  ambiguousNumber: boolean;
  bind: {
    period: Bound;
    region: Bound;
    entityFrom: Bound;
    entityTo: Bound;
    measure: Bound & { subType?: string };
    sign: Bound & { dir?: 1 | -1 };
    unit: Bound;
    currency: Bound;
    forecast: "forecast" | "actual" | "none";
    /** A scale word between the number and a bare mass unit ("192 million tons") or in front of
     *  the unit in its column header ("(Mn Tonnes)"); `factor` is absolute (million = 1e6), from
     *  registry.scaleWords. check.ts applies it only to a bare mass unit, never twice. */
    scale?: { word: string; factor: number };
    range?: boolean;
    /** Rolling or part-year wording around the number (bind.ts, fix 4). */
    partYear?: string;
  };
};

export type Pick = {
  callId: string;
  stage: "lap1" | "repick" | "lap2a" | "chase";
  model: string;
  fieldId: string;
  candidateId: string | null;
  alsoSeen: string[];
  note: string;
  valid: boolean /* id was shown in this call */;
};

export type CheckResult = {
  fieldId: string;
  candidateId: string;
  stage: Pick["stage"];
  dims: Record<Dim, DimState>;
  outcome: "confirmed" | "amber" | "rejected";
  reasons: string[];
  value?: number;
  unit?: string;
  currency?: string;
  sourceValueText?: string;
  conversion?: string /* "2,140 kt = 2.14 Mt, converted by code" */;
  stickyBlocked?: boolean;
};

export type FieldResult = {
  fieldId: string;
  final: "confirmed" | "amber" | "gap" | "not_researched";
  filledAt: "lap1" | "repick" | "lap2a" | "chase" | null;
  acceptedOnRetry: boolean;
  attemptsUsed: number;
  value?: number;
  unit?: string;
  currency?: string;
  sourceValueText?: string;
  /** F1: the unit as the source wrote it ("2,140 kt", "US$/MMBtu"), beside value/unit (what the
   *  value is recorded in) -- and the conversion line when code converted within a unit family. */
  sourceUnit?: string;
  conversion?: string;
  passageId?: string;
  url?: string;
  nearest?: { candidateId: string; reason: string };
  ledgerRefused?: string;
  /** Only for a confirmed/amber value: the accepted pick's own per-dimension states
   *  (check.ts's CheckResult.dims) -- audit.ts's review.html turns these into "what code
   *  checked, in plain words" (§11) without ever persisting the pick's note, model or prompt. */
  dims?: Record<Dim, DimState>;
  /** Only for a confirmed/amber value: the trust group of the page it came from (sources.ts, CEO
   *  ruling 2026-09-25) -- official, trusted, unknown or seller. */
  sourceGroup?: SourceGroup;
  /** A report seller's value: delivered and labelled as that publisher's estimate, and waiting for
   *  a suggested method to arrive at it from official data (a later sprint builds the method). */
  needsMethod?: true;
  /** Only for a confirmed/amber value, when the meaning check ran (labeller.ts): its verdict on the
   *  delivered value -- "yes", "unclear" (the value is amber) or "unchecked" (refused or failed). */
  label?: { verdict: "yes" | "no" | "unclear" | "unchecked"; reason: string };
};

export type LedgerEntry = {
  seq: number;
  callId: string;
  kind: "exa_search" | "exa_read" | "model";
  stage: string;
  reservedUsd: number;
  actualUsd: number | null;
  status: "reserved" | "settled" | "refused" | "failed_settled_at_reserve";
  capUsd: number;
  committedAfterUsd: number;
  /** When this reservation was made. */
  at: string;
  /** F5e (2026-09-25): when this reservation was settled (settle() or settleAtReserve()) --
   *  unset for "reserved" (still in flight when the run stopped) and "refused" (never sent). */
  settledAt?: string;
};

export type CallLogEntry = {
  callId: string;
  seq: number;
  mode: "dry" | "live";
  stage: string;
  kind: LedgerEntry["kind"];
  host: string;
  model?: string;
  startedAt: string;
  ms: number;
  inTok?: number;
  cachedTok?: number;
  outTok?: number;
  thinkTok?: number;
  usd: number;
  // "replay": an Exa call served from a saved run's own data (run --replay), never sent over the
  // network and never charged (§ replay wire; see replay/wire.ts). "loop_reported": the research
  // loop's section call, priced from what its model host charged (free-form/section.ts loopUsd).
  usdSource: "exa_costDollars" | "tokens_x_models.ts" | "reserve" | "replay" | "loop_reported";
  finish?: string;
  attempts: number;
  error?: string;
  query?: string;
  urls?: string[];
  fieldIds?: string[];
  resultCount?: number;
  reservedUsd: number;
};

/** replies.jsonl (2026-09-24 reply-room fix, batch 2): one line per RAW model reply -- lap1,
 *  repick, lap2a and chase all funnel through run.ts's own logModelCall(), which is the one place
 *  that sees every CallResult a stage produced (1 on success, up to 2 on chatJSON's own JSON
 *  repair retry, and still whatever `e.calls` carried when chatJSON threw JSONReplyError). The
 *  first paid run threw away the model's own reply/reasoning the moment a call finished, so a
 *  starved-output failure (chatJSON's own "the model used its whole output allowance" error)
 *  could only be diagnosed by re-paying for the same call. `seq` is the SAME number as the
 *  calls.jsonl entry this reply belongs to (that entry is one row per logical call, aggregating
 *  every attempt) -- so 2 replies.jsonl lines can share one seq when there was a JSON retry. */
export type ReplyLogEntry = {
  callId: string;
  seq: number;
  stage: string;
  model: string;
  host: string;
  finish: string;
  content: string; // "" when the reply was empty (the starved-output case this exists to catch)
  reasoningChars: number;
  reasoning: string; // full reasoning_content, "" when the model/reply carried none
  toolCalls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
};
