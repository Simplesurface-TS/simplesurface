// P6 check (PROBE-0-BRIEF-2026-09-24.md §8 "The identity check for probe-0", §12 step 6).
//
// Compares one candidate's bind (bind.ts, field-agnostic) against one field's identity to get
// each dimension's state, then the outcome (confirmed/rejected/amber) per §8's rules.
import type { PlanField } from "./types.js";
import type { Passage, Dim, DimState, Source } from "./types.js";
import type { NumberCandidateDraft } from "./numbers.js";
import type { CandidateBind, TokenSpan } from "./bind.js";
import {
  classifyPeriodToken,
  normalizeQuarter,
  type PeriodKind,
  regionCanonical,
  contextFor,
  conceptClauseAt,
  findConceptSpans,
  findConceptTokens,
  scanFallback,
  columnHeaderFor,
} from "./bind.js";
import type { Registry } from "./plan.js";
import { fiscalYearEnd, fiscalYearLabel } from "./lang.js";
import {
  allConceptWords,
  conceptOf,
  conceptWordsFor,
  cueRolesFor,
  unitFamilyFor,
  vocabOf,
  fillReason,
  caseUnclearToken,
  type Concept,
} from "./vocab.js";
// 2026-09-25 (topic-independent check layer): concepts, components, units, currencies and their
// refusal reasons all come from the registry (vocab.ts); nothing here names a topic.
export { conceptWordsFor };

export type CheckOutcome = "confirmed" | "rejected" | "amber";
export type DimCheck = { state: DimState; reason?: string };
/** Richer than §6's CheckResult (which wants dims: Record<Dim, DimState> only) -- this keeps
 *  each dimension's reason alongside its state. run.ts (step 9) maps CheckOutput down to
 *  CheckResult when it assembles the real output files, adding candidateId/stage/value/etc. */
export type CheckOutput = {
  dims: Record<Dim, DimCheck>;
  outcome: CheckOutcome;
  reasons: string[];
  convertedValue?: number;
  conversionText?: string;
  /** F1 (2026-09-25): the unit convertedValue is ACTUALLY in, in the source's own terms -- "%", the
   *  field's mass unit after a same-family conversion (kt -> Mt, no FX), or for a price the matched
   *  currency and physical unit ("USD/MMBtu" for FocusEconomics' US$/MMBtu row, never relabelled
   *  "EUR/MWh"). Set only when the unit dimension is ok. */
  valueUnit?: string;
  valueCurrency?: string;
  /** The unit exactly as the source wrote it, with its scale word ("million tons", "MBtu", "kt"). */
  statedUnit?: string;
};

/** F1: the unit and currency a value is recorded in -- what was matched, never the field's first
 *  unit. A price is recorded in its matched currency and per-unit ("USD/MMBtu" for FocusEconomics'
 *  US$/MMBtu row, never relabelled "EUR/MWh"); a mass or currency amount in the field's unit after
 *  a same-family conversion (no FX); a percent as "%". */
function recordedUnit(
  field: PlanField,
  bind: CandidateBind,
  registry: Registry
): Pick<CheckOutput, "valueUnit" | "valueCurrency" | "statedUnit"> {
  const vocab = vocabOf(registry);
  const token = bind.unit.token!;
  const statedUnit =
    bind.scale && vocab.scalable.has(token) ? `${bind.scale.word} ${token}` : token;
  const canonical = field.units[0]!;
  const family = unitFamilyFor(field, registry);
  if (family?.kind === "percent") return { valueUnit: "%", statedUnit };
  const bound =
    bind.currency.state === "bound" ? vocab.currencyCode(bind.currency.token!) : undefined;
  if (family?.kind === "price") {
    const cur = vocab.currencyInToken(token) ?? bound;
    const per = String(family.accept?.[token] ?? token);
    return {
      valueUnit: cur ? `${cur}/${per}` : per,
      ...(cur ? { valueCurrency: cur } : {}),
      statedUnit,
    };
  }
  if (family?.kind === "amount")
    return { valueUnit: canonical, ...(bound ? { valueCurrency: bound } : {}), statedUnit };
  return { valueUnit: canonical, statedUnit }; // mass: converted within its family (no FX)
}

/* ── Period (+ forecast, which is "part of period", §8) ─────────────────────────────────── */

export function periodsEqual(a: string, b: string): boolean {
  return (
    a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase()
  );
}

/** Whether a bound period token of `kind` names the field's own period: the same kind as the
 *  field's granularity, and the same year, quarter or fiscal year by meaning. One test for
 *  checkPeriod and rank.ts mayFit, so the two cannot drift apart. */
export function samePeriod(field: PlanField, token: string, kind: PeriodKind): boolean {
  if (kind !== field.granularity) return false;
  if (kind === "quarter") return normalizeQuarter(token) === normalizeQuarter(field.period);
  if (kind === "fiscal_year") {
    const want = fiscalYearLabel(field.period);
    return want !== undefined && fiscalYearLabel(token) === want;
  }
  return periodsEqual(token, field.period);
}

/** 31 Dec for a year field; the quarter's own last day for a quarter field ("Q3 2026" ->
 *  2026-09-30); the fiscal year's last day for a fiscal-year field ("FY2025" -> 2025-03-31 in
 *  India, lang.ts). Null when field.period does not parse (should not happen for a real field). */
function periodEndDate(field: PlanField): Date | null {
  if (field.granularity === "fiscal_year") return fiscalYearEnd(field.period);
  if (field.granularity === "year") {
    const y = Number(field.period.trim());
    return Number.isFinite(y) ? new Date(Date.UTC(y, 11, 31)) : null;
  }
  const m = /^Q([1-4])\s?(\d{4})$/.exec(field.period.trim());
  if (!m) return null;
  const q = Number(m[1]);
  const y = Number(m[2]);
  return new Date(Date.UTC(y, q * 3, 0)); // day 0 of the month after the quarter = its last day
}

function checkPeriod(field: PlanField, bind: CandidateBind, source: Source): DimCheck {
  // F5a (2026-09-25): forecast wording on an ACTUAL field is a period mismatch only when the
  // page is dated before the field's period ends -- a Goldman Sachs "TTF forecasts raised to 60
  // EUR/MWh for Bal3Q26", on a page dated 21 July 2026, is a real forecast for Q3 2026 (which
  // ends 30 September). But the same wording on a page dated AFTER the period already ended (the
  // Ken Research table's "Forecast" period column, present on every row 2020-2032 alike, on a
  // page dated 2026-08-17) does not make a past year's own realized value into a forecast one --
  // that combination is left to fall through unchanged below, exactly as if no marker were bound.
  // A forecast FIELD is unaffected either way (checkForecast, not here, decides its own outcome).
  if (!field.forecast && bind.forecast === "forecast" && source.pageDate) {
    const end = periodEndDate(field);
    const pageDate = new Date(source.pageDate);
    if (end && !Number.isNaN(pageDate.getTime()) && pageDate.getTime() < end.getTime()) {
      return {
        state: "mismatch",
        reason: `forecast wording bound on an actual field, page dated ${source.pageDate} before ${field.period} ends (F5a)`,
      };
    }
  }
  // Fix 4 (CTPO 2026-09-25): rolling or part-year wording ("sur les douze derniers mois", "the
  // first eight months", "year to date") makes a number not a full year's, whatever year it binds
  // ("... 25,3 milliards d'euros en 2025" after "Sur les huit premiers mois").
  if (field.granularity !== "quarter" && bind.partYear) {
    return {
      state: "mismatch",
      reason: `'${bind.partYear}' is rolling or part-year wording, not a full year (fix 4)`,
    };
  }
  if (bind.period.state === "ambiguous")
    return { state: "ambiguous", reason: "period ambiguous in context" };
  if (bind.period.state === "absent") return { state: "absent", reason: "no period bound" };
  const token = bind.period.token!;
  const kind = classifyPeriodToken(token);
  if (kind === "other") {
    return {
      state: "mismatch",
      reason: `'${token}' is not a ${field.granularity} period (H1/YTD/month/LTM/range)`,
    };
  }
  // A calendar year never fits a fiscal-year field, nor the reverse (FY2025 ends 31 March 2025).
  if (kind !== field.granularity) {
    return {
      state: "mismatch",
      reason: `'${token}' is a ${kind}, field wants a ${field.granularity}`,
    };
  }
  if (!samePeriod(field, token, kind))
    return { state: "mismatch", reason: `period '${token}' != field period '${field.period}'` };

  // A known page date before the period ends, on an actual field that is not current-period
  // (§8's Period mismatch column). Current-period and forecast fields are exempt; a null
  // pageDate changes nothing. pages.ts's pageDate is a date string (ISO from Exa, or the
  // day-month-year/month-year/ISO text pattern numbers.ts finds) -- Date() parses it directly,
  // this is a comparison, not new date parsing.
  if (!field.forecast && !field.currentPeriod && source.pageDate) {
    const end = periodEndDate(field);
    const pageDate = new Date(source.pageDate);
    if (end && !Number.isNaN(pageDate.getTime()) && pageDate.getTime() < end.getTime()) {
      return {
        state: "mismatch",
        reason: `page dated ${source.pageDate}, before ${field.period} ended`,
      };
    }
  }
  return { state: "ok" };
}

function checkForecast(field: PlanField, bind: CandidateBind, source: Source): DimCheck {
  if (field.forecast) {
    if (bind.forecast === "forecast") return { state: "ok" };
    return { state: "absent", reason: "forecast field with no bound forecast marker" };
  }
  // F5a: an actual field with forecast wording bound, but no page date to weigh it against
  // (checkPeriod's own date rule needs one) -- amber, not a silent pass and not a rejection,
  // since the value might really be a forecast the page date could not rule out.
  if (bind.forecast === "forecast" && !source.pageDate) {
    return {
      state: "absent",
      reason:
        "forecast wording bound and the page date is unknown -- cannot rule out a period mismatch (F5a)",
    };
  }
  return { state: "n/a" };
}

/* ── Region ───────────────────────────────────────────────────────────────────────────────── */

function checkRegion(field: PlanField, bind: CandidateBind, registry: Registry): DimCheck {
  if (bind.region.state === "ambiguous")
    return { state: "ambiguous", reason: "region ambiguous in context" };
  if (bind.region.state === "absent") return { state: "absent", reason: "no region word" };
  const canonical = regionCanonical(bind.region.token!, registry);
  if (field.region === "global") {
    if (canonical === "global") return { state: "ok" };
    return { state: "mismatch", reason: `bound region '${bind.region.token}' is not global` };
  }
  if (canonical === field.region) return { state: "ok" };
  return {
    state: "mismatch",
    reason: `bound region '${bind.region.token}' (${canonical}) != field region '${field.region}'`,
  };
}

/* ── Entity (trade lanes only) ────────────────────────────────────────────────────────────── */

function checkEntity(field: PlanField, bind: CandidateBind, registry: Registry): DimCheck {
  if (!field.entity) return { state: "n/a" };
  if (bind.entityFrom.state === "ambiguous" || bind.entityTo.state === "ambiguous") {
    return {
      state: "ambiguous",
      reason: "trade direction ambiguous (no direction word, or a matrix)",
    };
  }
  if (bind.entityFrom.state === "absent" || bind.entityTo.state === "absent") {
    return { state: "absent", reason: "no lane direction bound" };
  }
  const from = regionCanonical(bind.entityFrom.token!, registry);
  const to = regionCanonical(bind.entityTo.token!, registry);
  const wantFrom = regionCanonical(field.entity.from, registry);
  const wantTo = regionCanonical(field.entity.to, registry);
  if (from === wantFrom && to === wantTo) return { state: "ok" };
  if (from === wantTo && to === wantFrom) return { state: "mismatch", reason: "reverse direction" };
  return {
    state: "mismatch",
    reason: `bound lane ${bind.entityFrom.token} -> ${bind.entityTo.token} != field's ${field.entity.from} -> ${field.entity.to}`,
  };
}

/* ── Sign (signed fields only) ────────────────────────────────────────────────────────────── */
// Self-consistency, not a comparison to a field property (PlanField carries no expected
// direction): a bound sign word sets an otherwise-unsigned number's direction ("fell 3%" -> -3,
// "un déficit de 1,2 milliard" -> -1.2, applied by signedValue below); it is a mismatch only when
// it contradicts a sign the text itself wrote on the number ("progresse de -2,3 %": the minus says
// down, the verb says up; "recule de +1,8 %": the plus says up, the verb says down).

/** The sign the number itself is written with: -1 for a minus or accounting parens (the value is
 *  already negative, numbers.ts), +1 for an explicit "+" right before it, 0 for none. */
function writtenSign(candidate: NumberCandidateDraft, passageText: string): -1 | 0 | 1 {
  if (candidate.value < 0) return -1;
  return passageText[candidate.start - 1] === "+" ? 1 : 0;
}

function checkSign(
  field: PlanField,
  candidate: NumberCandidateDraft,
  bind: CandidateBind,
  passageText: string
): DimCheck {
  if (!field.signed) return { state: "n/a" };
  if (bind.sign.state !== "bound") return { state: "ok" }; // unsigned number, no word -> counts as + (§8 note)
  const own = writtenSign(candidate, passageText);
  if (own !== 0 && own !== bind.sign.dir) {
    return {
      state: "mismatch",
      reason: "the bound sign word disagrees with the number's own sign",
    };
  }
  return { state: "ok" };
}

/** Fix 1 (CTPO 2026-09-25): on a signed field (a growth rate, a trade balance) a bound down word
 *  makes the stored value negative: "recule de 1,8 %" is -1.8, "un déficit de 1,2 milliard" is
 *  -1.2. A number that already carries its own minus keeps it ("recule de -1,8 %" stays -1.8, never
 *  +1.8); one whose own sign disagrees with the word is a sign mismatch (checkSign), not flipped. */
function signedValue(
  field: PlanField,
  candidate: NumberCandidateDraft,
  bind: CandidateBind,
  sign: DimCheck,
  passageText: string,
  unit: { convertedValue?: number; conversionText?: string }
): { convertedValue?: number; conversionText?: string } {
  const value = unit.convertedValue;
  const down =
    field.signed && sign.state === "ok" && bind.sign.state === "bound" && bind.sign.dir === -1;
  if (!down || value === undefined || value <= 0 || writtenSign(candidate, passageText) !== 0)
    return unit;
  const negative = -value;
  return {
    convertedValue: negative,
    conversionText: [unit.conversionText, `sign from the down word: ${negative}`]
      .filter(Boolean)
      .join("; "),
  };
}

/* ── Measure: a concept cue word bound (field-specific -- looked up here, not in bind.ts, since
 *  which words apply depends on the field's own concept), and the sub-type matches. ────────── */

// conceptWordsFor (vocab.ts): the registry concept a field's concept names -- a key, or
// `<key>_<component>` -- gives the cue words (family + component) and the confusables.

const NO_CUE = "no concept cue word bound";

function checkMeasure(
  field: PlanField,
  bind: CandidateBind,
  clauseText: string,
  sentenceText: string,
  caption: string | undefined,
  registry: Registry,
  passage?: Passage,
  heading?: string
): DimCheck {
  const { cue, confusable } = conceptWordsFor(field, registry);
  const concept = conceptOf(field.concept, registry);
  const otherStated =
    concept?.component?.entry.residual !== undefined &&
    passage !== undefined &&
    residualStated(
      concept,
      passage,
      [clauseText, sentenceText, caption ?? ""].join(" | "),
      registry
    );
  // Every cue word in this list names the SAME concept (alias group), so several of them are one
  // meaning, not an ambiguity: "European TTF Natural Gas" (S17-p4), "containerboard consumption
  // ... demand" (S22-p1). The cue step can therefore never come out ambiguous.
  // F5c: findConceptTokens, not findTokens -- "gas prices" must still bind the registry's "gas price".
  const cueBind = scanFallback(cue, clauseText, sentenceText, caption, {
    canon: () => field.concept,
    find: (t) => findConceptTokens(t, cue),
  });
  if (cueBind.state === "ambiguous")
    return { state: "ambiguous", reason: "two concept cue words in context" };

  if (cueBind.state === "absent" && !otherStated) {
    // A confusable with no concept cue at all is an explicit mismatch (§8), not just absent.
    // F2: the heading above the number counts too ("#### Global paper & board" over "422.2 million
    // tonnes in 2022" -- the paid replay accepted that 422.2 as containerboard demand).
    const confusableFound = [clauseText, sentenceText, heading ?? ""].some(
      (t) => findConceptTokens(t, confusable).length > 0
    );
    if (confusableFound)
      return { state: "mismatch", reason: "a confusable word with no concept cue" };
    return { state: "absent", reason: NO_CUE };
  }

  if (bind.measure.state === "ambiguous")
    return { state: "ambiguous", reason: "measure sub-type ambiguous" };
  if (bind.measure.state === "absent" || !bind.measure.subType) {
    return { state: "absent", reason: "concept cue bound, but no measure sub-type pattern" };
  }
  const subType = bind.measure.subType;
  const wantSub = field.measure === "price" ? ["level", "price"] : [field.measure];
  if (wantSub.includes(subType)) return { state: "ok" };
  return {
    state: "mismatch",
    reason: `bound sub-type '${subType}' != field measure '${field.measure}'`,
  };
}

/* ── Unit and scale, currency: the field's unit family (registry.units, vocab.ts unitFamilyFor)
 *  says which tokens it accepts, at what factor, which it refuses and why. By kind:
 *  percent and price accept a token as is; mass converts within its family ("2,140 kt" = 2.14 Mt)
 *  and applies a bound scale word to a scalable token ("192 million tons"); a currency amount's
 *  token is its scale word ("11,1 milliards" = 11.1 EUR bn). ─────────────────────────────── */

function isUSPage(source: Source, registry: Registry): boolean {
  const host = source.host.toLowerCase();
  if (registry.usPageRule.hostSuffixes.some((s) => host.endsWith(s))) return true;
  return false; // "the page says 'short ton'" needs the page text, checked by the caller when available
}

type UnitOutcome = { check: DimCheck; convertedValue?: number; conversionText?: string };

function checkUnit(
  field: PlanField,
  candidate: NumberCandidateDraft,
  bind: CandidateBind,
  source: Source,
  registry: Registry,
  pageText: string
): UnitOutcome {
  if (candidate.ambiguousNumber) {
    return { check: { state: "mismatch", reason: "ambiguousNumber -- not accepted (§7 P4)" } };
  }
  if (bind.unit.state === "ambiguous")
    return { check: { state: "ambiguous", reason: "unit ambiguous in context" } };
  if (bind.unit.state === "absent") {
    return { check: { state: "mismatch", reason: "unit absent -- not accepted (§8)" } };
  }
  const token = bind.unit.token!;
  for (const [word, rule] of Object.entries(registry.unitCase ?? {})) {
    if (token === caseUnclearToken(word))
      return { check: { state: "ambiguous", reason: rule.reason } };
  }
  const canonical = field.units[0]!;
  const family = unitFamilyFor(field, registry);
  const noConvert: DimCheck = {
    state: "mismatch",
    reason: `'${token}' does not convert to the field unit '${canonical}'`,
  };
  if (!family) return { check: noConvert };
  const refused = family.refuse?.[token];
  if (refused !== undefined)
    return { check: { state: "mismatch", reason: fillReason(refused, token, canonical) } };
  const otherwise = {
    check: { state: "mismatch" as const, reason: fillReason(family.otherwise, token, canonical) },
  };

  if (family.kind === "percent" || family.kind === "price") {
    return family.accept?.[token] !== undefined
      ? { check: { state: "ok" }, convertedValue: candidate.value }
      : otherwise;
  }
  if (family.kind === "amount") {
    const scales = vocabOf(registry).amountScale;
    const from = scales[token];
    const to = family.scale === undefined ? undefined : scales[family.scale];
    if (from === undefined || to === undefined) return otherwise;
    return convertWithin(candidate.value, 1, from, to, canonical, `${candidate.value} ${token}`);
  }
  // Mass: a bound scale word multiplies a scalable token ("192 million tons", "(Mn Tonnes)"),
  // never a unit that already carries its scale ("Mt", "million tonnes") -- bind.ts bindScale.
  const accept = family.accept ?? {};
  const scale = bind.scale && vocabOf(registry).scalable.has(token) ? bind.scale : undefined;
  const stated = scale ? `${candidate.value} ${scale.word}` : `${candidate.value}`;
  const toFactor = Number(accept[canonical]);
  if (family.shortTons?.words.includes(token)) {
    const usPage =
      isUSPage(source, registry) ||
      registry.usPageRule.textMarkers.some((m) => pageText.toLowerCase().includes(m));
    if (usPage) return { check: { state: "mismatch", reason: family.shortTons.reason } };
    // Outside the US, bare "tons" is read as the family's `readAs` (metric tons).
    const readAs = family.shortTons.readAs;
    return convertWithin(
      candidate.value,
      scale?.factor ?? 1,
      Number(accept[readAs]),
      toFactor,
      canonical,
      `${stated} ${readAs}`
    );
  }
  if (accept[token] !== undefined && accept[canonical] !== undefined) {
    return convertWithin(
      candidate.value,
      scale?.factor ?? 1,
      Number(accept[token]),
      toFactor,
      canonical,
      `${stated} ${token}`
    );
  }
  return otherwise;
}

/** One combined factor, applied once, then binary noise rounded off: "204.4 Mn tonnes" is 204.4
 *  Mt, never 204.39999999999998. No conversion line when nothing was converted. */
function convertWithin(
  value: number,
  scaleFactor: number,
  fromFactor: number,
  toFactor: number,
  canonical: string,
  stated: string
): UnitOutcome {
  const factor = (scaleFactor * fromFactor) / toFactor;
  const converted = Number((value * factor).toPrecision(12));
  if (factor === 1 && scaleFactor === 1)
    return { check: { state: "ok" }, convertedValue: converted };
  return {
    check: { state: "ok" },
    convertedValue: converted,
    conversionText: `${stated} = ${converted} ${canonical}, converted by code`,
  };
}

function checkCurrency(field: PlanField, bind: CandidateBind, registry: Registry): DimCheck {
  if (field.currencies.length === 0) return { state: "n/a" };
  if (bind.currency.state === "ambiguous")
    return { state: "ambiguous", reason: "currency ambiguous in context" };
  if (bind.currency.state === "absent")
    return { state: "mismatch", reason: "currency absent -- not accepted (§8)" };
  const code = vocabOf(registry).currencyCode(bind.currency.token!);
  if (field.currencies.includes(code)) return { state: "ok" };
  return {
    state: "mismatch",
    reason: `currency '${bind.currency.token}' not in ${field.currencies.join("/")}`,
  };
}

/** A residual component (registry `residual`, section A's cost-share "other") is stated when its
 *  context has one of its own cue words ("other costs"), a table row labelled with one of its
 *  `rowLabels`, or a bare "other(s)" used as a list ITEM ("other was 9.0% share", "other: 9%",
 *  "others (9%)", lang.ts residualAsItem) in a sentence that names the family ("cost") -- never
 *  "other European countries" (IDENT ruling). */
function residualStated(
  concept: Concept,
  passage: Passage,
  context: string,
  registry: Registry
): boolean {
  const component = concept.component!.entry;
  if (findConceptTokens(context, component.cueWords).length > 0) return true;
  const label = (passage.rowLabel ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  if (passage.kind === "table_row" && (component.residual?.rowLabels ?? []).includes(label))
    return true;
  const asItem = vocabOf(registry).packs.some((p) => p.residualAsItem?.test(context));
  return asItem && findConceptTokens(context, concept.entry.cueWords).length > 0;
}

/** IDENT (CTPO 2026-09-25): the reason a candidate cannot fill `field` because the dimension that
 *  tells the target's fields apart is not stated, or null. An entity field: the lane (entity
 *  absent -- section A's eight trade fields differ only by lane). A component field: the
 *  component's OWN word in the number's sentence or cell context (row label, column header,
 *  caption) -- a family word alone ("cost") could be any component; a residual component needs
 *  its own phrase or row label (residualStated), never "other European countries". */
function missingIdentity(
  field: PlanField,
  entity: DimCheck,
  passage: Passage,
  clauseText: string,
  sentenceText: string,
  registry: Registry
): string | null {
  if (field.entity && entity.state === "absent")
    return "entity: no lane stated -- the lane is what tells trade fields apart (IDENT)";
  const concept = conceptOf(field.concept, registry);
  if (!concept?.component) return null;
  const { name, entry } = concept.component;
  const context = [clauseText, sentenceText, passage.caption ?? ""].join(" | ");
  if (
    entry.residual
      ? residualStated(concept, passage, context, registry)
      : findConceptTokens(context, entry.cueWords).length > 0
  )
    return null;
  return `measure: no '${name}' component word stated -- it is what tells the ${concept.key.replace(/_/g, "-")} fields apart (IDENT)`;
}

/** S3 (CTPO 2026-09-25): a table cell's own column header is that candidate's concept text. If it
 *  names a different product (registry otherProducts: "Sack & Other Kraft Volume (Mn Tonnes)" for
 *  a containerboard field) or a confusable ("Production" for demand), the value is not the field's.
 *  (A cue word in the header already counts: bind.ts's table "sentence" is row label + header.) */
function productClash(
  field: PlanField,
  passage: Passage,
  candidateStart: number,
  clauseText: string,
  sentenceText: string,
  registry: Registry
): DimCheck | null {
  const concept = conceptOf(field.concept, registry);
  const other = concept?.entry.otherProducts ?? [];
  if (passage.kind === "table_row") {
    const words = [...other, ...conceptWordsFor(field, registry).confusable];
    // The row label says what a row is where the rows are products (customs' "Chimie", "Pharmacie"
    // rows under one "Exportations" header, 2026-09-25): another product's row is not this field's.
    const rowClash = findConceptTokens(passage.rowLabel ?? "", words);
    if (rowClash.length)
      return {
        state: "mismatch",
        reason: `row label '${passage.rowLabel}' names a different product or a confusable ('${rowClash[0]}') (S3)`,
      };
    const header = columnHeaderFor(passage, candidateStart) ?? "";
    if (!header) return null;
    const clash = findConceptTokens(header, words);
    return clash.length
      ? {
          state: "mismatch",
          reason: `column header '${header}' names a different product or a confusable ('${clash[0]}') (S3)`,
        }
      : null;
  }
  // F2: the number's own sentence -- its own clause always; the rest of the sentence unless the
  // number's clause itself names the concept's own product (registry ownProduct: "containerboard
  // demand rose 2%, while cartonboard ..." keeps the containerboard figure).
  const inClause = findConceptTokens(clauseText, other);
  const ownNamed = (concept?.entry.ownProduct ?? []).some((p) =>
    clauseText.toLowerCase().includes(p.toLowerCase())
  );
  const inSentence = ownNamed ? [] : findConceptTokens(sentenceText, other);
  const clash = inClause[0] ?? inSentence[0];
  return clash
    ? { state: "mismatch", reason: `its sentence names a different product ('${clash}') (F2)` }
    : null;
}

/** Fix 3 (CTPO 2026-09-25): in a sentence, the concept cue nearest the number within its concept
 *  clause (bind.ts conceptClauseAt: cut at ";", "while", "tandis que", ", and" + a new subject ...)
 *  must be the field's own. "exportations ... 4,2 %, tandis que les importations ... 1,1 %" gave
 *  4.2 to imports, and "fibre accounted for a 40% share ..., while energy ... 25%" gave 40 to
 *  energy, because the field's word only had to appear somewhere in the sentence.
 *  "Nearest" is read in the order a sentence names what a number measures: before the number in
 *  its own comma clause (contextFor's clause), then after it there, then before and after it in
 *  the rest of the concept clause -- the nearest cue in the first of those four that has one. A
 *  subject comes before its number; what follows is often the whole a share is taken of ("73,4 %
 *  de la consommation de médicaments"), a cause ("5% on strong demand") or the next list item's
 *  subject ("exports rose 4.2% and imports fell 1.1%"), none of which says what THIS number is.
 *  Only "other" cues can reject: neutral words (vocab.ts cueRolesFor: family words, product
 *  words) never count, nor does the number's own text. Tables are unaffected: a cell's concept is
 *  its row label and column header (§8.4). */
const cueSpanCache = new WeakMap<Registry, Map<string, TokenSpan[]>>();
function cueSpans(text: string, registry: Registry): TokenSpan[] {
  let byText = cueSpanCache.get(registry);
  if (!byText) cueSpanCache.set(registry, (byText = new Map()));
  let spans = byText.get(text);
  if (!spans) {
    if (byText.size > 20000) byText.clear(); // a run checks every field against one clause in a row
    spans = findConceptSpans(text, allConceptWords(registry));
    byText.set(text, spans);
  }
  return spans;
}
function nearestCueClash(
  field: PlanField,
  passage: Passage,
  candidate: NumberCandidateDraft,
  commaClause: { start: number; end: number },
  registry: Registry
): DimCheck | null {
  if (passage.kind === "table_row") return null;
  const roles = cueRolesFor(field, registry);
  if (!roles.hasOwn) return null;
  const clause = conceptClauseAt(passage, candidate.start, vocabOf(registry).packs);
  const cues = cueSpans(clause.text, registry)
    .map((s) => ({
      ...s,
      start: s.start + clause.start,
      end: s.end + clause.start,
      role: roles.role.get(s.word)!,
    }))
    .filter((s) => s.role !== "neutral" && (s.end <= candidate.start || s.start >= candidate.end));
  const inComma = (s: { start: number; end: number }) =>
    s.start >= commaClause.start && s.end <= commaClause.end;
  const before = (s: { end: number }) => s.end <= candidate.start;
  const distance = (s: { start: number; end: number }) =>
    before(s) ? candidate.start - s.end : s.start - candidate.end;
  const tiers = [
    cues.filter((s) => inComma(s) && before(s)),
    cues.filter((s) => inComma(s) && !before(s)),
    cues.filter((s) => !inComma(s) && before(s)),
    cues.filter((s) => !inComma(s) && !before(s)),
  ];
  const tier = tiers.find((t) => t.length);
  if (!tier) return null;
  const nearest = tier.sort(
    (a, b) => distance(a) - distance(b) || Number(a.role !== "own") - Number(b.role !== "own")
  )[0]!;
  if (nearest.role === "own") return null;
  return {
    state: "mismatch",
    reason: `'${nearest.surface}' is a cue for a different concept, nearer the number than the field's own (fix 3)`,
  };
}

/* ── The combiner ─────────────────────────────────────────────────────────────────────────── */

export function checkCandidate(
  field: PlanField,
  candidate: NumberCandidateDraft,
  bind: CandidateBind,
  passage: Passage,
  source: Source,
  registry: Registry,
  pageText: string
): CheckOutput {
  // The candidate's own sentence (or own table cell + its row label/column header), the same
  // context bind.ts bound it in -- never the whole passage window (bind.ts contextFor).
  const { clause, sentenceText, heading } = contextFor(
    passage,
    candidate.start,
    vocabOf(registry).packs
  );

  const period = checkPeriod(field, bind, source);
  const forecast = checkForecast(field, bind, source);
  const region = checkRegion(field, bind, registry);
  const entity = checkEntity(field, bind, registry);
  const measure =
    productClash(field, passage, candidate.start, clause.text, sentenceText, registry) ??
    nearestCueClash(field, passage, candidate, clause, registry) ??
    checkMeasure(
      field,
      bind,
      clause.text,
      sentenceText,
      passage.caption,
      registry,
      passage,
      heading
    );
  const sign = checkSign(field, candidate, bind, passage.text);
  const unitOutcome = checkUnit(field, candidate, bind, source, registry, pageText);
  const unit = unitOutcome.check;
  const { convertedValue, conversionText } = signedValue(
    field,
    candidate,
    bind,
    sign,
    passage.text,
    unitOutcome
  );
  const currency = checkCurrency(field, bind, registry);
  // Price basis (§8): "not implemented", no section-A field declares a basis -- there is no
  // dims[] slot for it at all (below), unlike period/forecast which at least fold into reasons.

  const dims: Record<Dim, DimCheck> = { period, region, entity, measure, sign, unit, currency };
  // "forecast" and "priceBasis" are not in the Dim union (§6 lists 7 dims); they are folded into
  // reasons/outcome below without a dims[] slot of their own, per §8's "Forecast (part of
  // period)" framing and the explicit "not implemented" note for price basis.

  const reasons: string[] = [];
  let outcome: CheckOutcome = "confirmed";
  const identMissing = missingIdentity(field, entity, passage, clause.text, sentenceText, registry);

  const isBad = (d: DimCheck) => d.state === "mismatch" || d.state === "ambiguous";
  const definedDims = [period, region, entity, measure, sign, unit, currency, forecast].filter(
    (d) => d.state !== "n/a"
  );

  if (definedDims.some(isBad)) {
    outcome = "rejected";
    for (const [name, d] of Object.entries({
      period,
      forecast,
      region,
      entity,
      measure,
      sign,
      unit,
      currency,
    })) {
      if (isBad(d)) reasons.push(`${name}: ${d.reason ?? d.state}`);
    }
  } else if (unit.state === "absent" || currency.state === "absent") {
    outcome = "rejected";
    reasons.push("unit/currency absent -- not accepted");
  } else if (measure.state === "absent" && measure.reason === NO_CUE && region.state === "absent") {
    // R5b (CTPO 2026-09-25): a number stated with neither its concept nor its region is not
    // identified at all -- rejected, not amber ("up by about 4 bcm (or 22%) y-o-y" was amber for
    // all 18 cost-share fields).
    outcome = "rejected";
    reasons.push("measure/region: no concept word and no region stated -- not accepted (R5b)");
  } else if (identMissing) {
    // IDENT (CTPO 2026-09-25): the dimension that tells a target's fields apart must be stated --
    // a trade field's lane, a cost-share field's own component word.
    outcome = "rejected";
    reasons.push(identMissing);
  } else if (period.state === "absent") {
    // R3 (CTPO 2026-09-25): every section-A field is dated; a value with no bound period (not in
    // its sentence/cell, row label, column header, caption, heading or page title) cannot fill
    // one -- rejected, not amber.
    outcome = "rejected";
    reasons.push(`period: ${period.reason ?? "no period bound"} -- a dated field needs one (R3)`);
  } else {
    const amberDims = Object.entries({ forecast, region, entity, measure }).filter(
      ([, d]) => d.state === "absent"
    );
    if (amberDims.length > 0) {
      outcome = "amber";
      for (const [name, d] of amberDims) reasons.push(`${name}: ${d.reason ?? "absent"}`);
    }
  }
  // R4 (CTPO 2026-09-25): a bound ("under 100", "more than 4") is not a value for any field.
  if (candidate.qualifier === "lower" || candidate.qualifier === "upper") {
    outcome = "rejected";
    reasons.unshift(
      `qualifier: '${candidate.raw}' is a bound (${candidate.qualifier}), not a value (R4)`
    );
  }
  // S2 (CTPO 2026-09-25): a price is never negative -- "TTF seasonal spreads averaged EUR
  // -1.3/MWh" is a spread, and "USD 11-13/MBtu" is a range, not a price of -13.
  // F2: one end of a range ("typically 25–30 percent") is not a value.
  if (bind.range) {
    outcome = "rejected";
    reasons.unshift(`value: '${candidate.raw}' is one end of a range, not a value (F2)`);
  }
  if (field.measure === "price" && (convertedValue ?? candidate.value) < 0) {
    outcome = "rejected";
    reasons.unshift(
      `sign: '${candidate.raw}' is negative -- a price field never accepts a negative value (S2)`
    );
  }

  return {
    dims,
    outcome,
    reasons,
    convertedValue,
    conversionText,
    ...(unit.state === "ok" ? recordedUnit(field, bind, registry) : {}),
  };
}

/** D32: after a mismatch on a dimension, the same number and unit from any source cannot be
 *  accepted for that field through a context where that dimension is absent or ambiguous. */
export function stickyBlocked(
  priorMismatchedDims: Dim[],
  value: number,
  unit: string | undefined,
  priorValue: number,
  priorUnit: string | undefined,
  newDims: Record<Dim, DimCheck>
): boolean {
  if (value !== priorValue || unit !== priorUnit) return false;
  return priorMismatchedDims.some(
    (d) => newDims[d].state === "absent" || newDims[d].state === "ambiguous"
  );
}

export type { CandidateBind };
