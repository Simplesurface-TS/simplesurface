// The audit pack (PROBE-0-BRIEF-2026-09-24.md §11, §12 step 9). Two halves:
//   - writeAuditPack(): items.jsonl + checker-brief.txt + review.html, for the independent
//     checker (an Opus agent, run by the CTPO, §15 ruling 4) and the CEO's own 10-value read.
//   - computeAuditMerge(): reads the checker's own audit/audit.jsonl back and computes M9, M13,
//     M16 and M15 (§11's own list) from it.
//
// items.jsonl NEVER carries the pick's note, alsoSeen, the model or the stage (§11) -- a checker
// that saw "stage: chase" or a model name would be primed by which stage produced the value,
// which is exactly the bias an independent check exists to avoid. audit-merge still needs stage
// and model for M9's own breakdown; it gets them from the run folder's OWN results.json/
// calls.jsonl directly (never from items.jsonl), which the checker never sees.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CallLogEntry, Dim, FieldResult, PlanField, Source } from "./types.js";
import type { Funnel } from "./outputs.js";
import { loadPlanById, loadRegistryById, planIdForRun, type Registry } from "./plan.js";
import { cutPage } from "./cut.js";
import { assembleCandidates } from "./bind.js";
import { fixOcrZeros } from "./numbers.js";
import type { RankInput } from "./rank.js";
import { readJsonl, sourceIdOfPassage, makePassageLookup } from "./score.js";
import { buildReviewHtml, type AuditItem } from "./review-html.js";
import { describeDims } from "./plain.js";
import { groupForUrl } from "./sources.js";

export type { AuditItem } from "./review-html.js";

/* ── Plain-words field descriptions (§11: "the field in plain words") ───────────────────────── */

// 2026-09-25: the words come from the plan's own registry -- conceptPhrases ("containerboard
// demand"), and a region's first registry alias with a capital ("global" -> "Global").
function conceptPhrase(field: PlanField, registry: Registry): string {
  const phrase = registry.conceptPhrases?.[field.concept] ?? field.concept.replace(/_/g, " ");
  // A growth field whose concept also has level fields (section B's "retail medicines sales" 2025
  // level and 2021-2025 changes) says it is the change, so "..., 2024, %" is not read as a level.
  return field.measure === "growth" && !/\b(?:change|growth)\b/i.test(phrase)
    ? `${phrase}, change from a year earlier`
    : phrase;
}
function regionPhrase(field: PlanField, registry: Registry): string {
  const first = registry.regions[field.region]?.[0];
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : field.region;
}

/** "Global containerboard demand, 2024, Mt" / "Europe fibre share of cost, 2025, %" /
 *  "Global containerboard trade volume, Europe to Asia, 2025, kt". Region, period (with a
 *  forecast marker) and unit are always spelled out, per §11's own list (label, region, period,
 *  measure, unit, currency, lane) -- there is no separate "measure" word beyond the concept
 *  phrase itself (e.g. "share of cost" already says the measure). Currency itself is never
 *  spelled out as a separate word: a price field's unit already carries it ("EUR/t"), and
 *  listing the accepted alternatives too (a defect found by the CEO 2026-09-24: "EUR/t (EUR or
 *  USD)") is internal plan detail, not something a reader needs. */
export function describeField(field: PlanField, registry: Registry): string {
  const region = regionPhrase(field, registry);
  const lane = field.entity ? `, ${field.entity.from} to ${field.entity.to}` : "";
  const period = field.forecast ? `${field.period} (forecast)` : field.period;
  // One unit per accepted currency (units[] also holds spellings like "kt"/"million tonnes"), so
  // a value in its second currency (gas in USD/MMBtu) does not read as a mismatch against a label
  // that only names the first.
  const perCurrency = field.currencies
    .map((cur) => field.units.find((u) => u.toUpperCase().includes(cur.toUpperCase())))
    .filter((u): u is string => Boolean(u));
  const unit =
    perCurrency.length > 1 ? [...new Set(perCurrency)].join(" or ") : (field.units[0] ?? "");
  return `${region} ${conceptPhrase(field, registry)}${lane}, ${period}, ${unit}`
    .replace(/\s+/g, " ")
    .trim();
}

/* ── "What code checked, in plain words" (§11's own example: "year matches", "region not
 *  stated in the sentence") -- turns FieldResult.dims (an accepted pick's per-dimension state,
 *  §6) into short phrases, in a fixed dimension order. ─────────────────────────────────────── */

export { describeDims };

/* ── Re-deriving a candidate from a saved page, given only its id (§7 P4 is pure and
 *  deterministic -- cutPage/assembleCandidates on the same saved text always reproduce the same
 *  Candidate objects the run itself computed; score.ts's own M2 check leans on the same fact).
 *  Used for a gap's "nearest candidate" card (§11) and, in the merge half below, for M15. ────── */

export function allSavedPassages(
  runDir: string,
  sources: readonly Source[],
  registry: Registry
): RankInput[] {
  const inputs: RankInput[] = [];
  for (const source of sources) {
    const path = join(runDir, "pages", `${source.id}.txt`);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    for (const passage of cutPage(source.id, text)) {
      inputs.push({
        passage,
        source,
        candidates: assembleCandidates(passage, source.convention, registry, {
          title: source.title,
        }),
      });
    }
  }
  return inputs;
}

function loadSources(runDir: string): Source[] {
  const path = join(runDir, "pages", "index.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Source[]) : [];
}

type LocatedCandidate = {
  passageText: string;
  locator: string;
  raw: string;
  source: Source;
  // Set only when the passage is a table row (§11 defect: a bare "| Q1 2026 | at 101.2 |" row
  // names no column or unit; the caption and header row -- already on Passage -- let review.html
  // render it as a small real table instead, same as the confirmed/amber case below).
  caption?: string;
  headers?: string[];
};

/** "S3-p2#n1" -> passage S3-p2's own text/locator, the candidate's raw text, and its Source --
 *  everything a gap's "nearest candidate" card needs, without re-running the pipeline. */
function locateCandidate(
  runDir: string,
  candidateId: string,
  sourcesById: Map<string, Source>,
  registry: Registry
): LocatedCandidate | null {
  const passageId = candidateId.split("#")[0]!;
  const sourceId = sourceIdOfPassage(passageId);
  const source = sourcesById.get(sourceId);
  if (!source) return null;
  const path = join(runDir, "pages", `${sourceId}.txt`);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  const passage = cutPage(sourceId, text).find((p) => p.id === passageId);
  if (!passage) return null;
  const candidate = assembleCandidates(passage, source.convention, registry, {
    title: source.title,
  }).find((c) => c.id === candidateId);
  if (!candidate) return null;
  return {
    passageText: passage.text,
    locator: passage.locator,
    raw: candidate.raw,
    source,
    caption: passage.caption,
    headers: passage.headers,
  };
}

/* ── Building the 45 items ────────────────────────────────────────────────────────────────── */

/** `planId`: the `--plan` flag, checked against the plan the run recorded (plan.ts planIdForRun). */
export function buildAuditItems(runDir: string, planId?: string | null): AuditItem[] {
  const id = planIdForRun(runDir, planId);
  const plan = loadPlanById(id);
  const registry = loadRegistryById(id);
  const results = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8")) as {
    fields: FieldResult[];
  };
  const resultsById = new Map(results.fields.map((f) => [f.fieldId, f]));
  const sources = loadSources(runDir);
  const sourcesById = new Map(sources.map((s) => [s.id, s]));
  const passageOf = makePassageLookup(runDir);

  const items: AuditItem[] = [];
  for (const field of plan.fields) {
    const fr = resultsById.get(field.id);
    const item: AuditItem = {
      fieldId: field.id,
      fieldLabel: describeField(field, registry),
      final: fr?.final ?? "not_researched",
    };

    if (fr && (fr.final === "confirmed" || fr.final === "amber")) {
      item.sourceValueText = fr.sourceValueText;
      item.value = fr.value;
      item.unit = fr.unit;
      item.currency = fr.currency;
      if (fr.sourceUnit !== undefined) item.sourceUnit = fr.sourceUnit;
      if (fr.conversion !== undefined) item.conversion = fr.conversion;
      item.dimsPlain = describeDims(fr.dims, field);
      // CEO ruling 2026-09-25: the value's source group -- from results.json, or for a run written
      // before groups existed, from its URL the same way the run itself looks it up (sources.ts).
      const group = fr.sourceGroup ?? (fr.url ? groupForUrl(fr.url, registry) : undefined);
      if (group) item.sourceGroup = group;
      if (group === "seller") item.needsMethod = true;
      if (fr.passageId) {
        const passage = passageOf(fr.passageId);
        const source = sourcesById.get(sourceIdOfPassage(fr.passageId));
        item.passageText = passage?.text;
        item.locator = passage?.locator;
        // §11 defect: a table row's caption/headers (already on Passage) were dropped here, so
        // neither review.html nor the checker's own items.jsonl could tell which column or unit
        // a bare row like "| Q1 2026 | at 101.2 |" refers to. undefined for a prose passage.
        item.caption = passage?.caption;
        item.headers = passage?.headers;
        item.pageTitle = source?.title;
        item.pageDate = source?.pageDate ?? null;
        item.url = fr.url ?? source?.url;
        item.pageFile = source ? `${source.id}.txt` : undefined;
      }
    } else if (fr && fr.final === "gap") {
      // §11: "for a gap: the nearest candidate's passage and the list of saved page files" --
      // "saved page files" is every page this whole run read (there is no per-field record of
      // which pages were read chasing one particular gap, only per-target/per-batch), so the
      // checker gets the same full set of saved pages to search for the right number in.
      item.savedPageFiles = sources.map((s) => `${s.id}.txt`).sort();
      if (fr.nearest) {
        item.nearestReason = fr.nearest.reason;
        const located = locateCandidate(runDir, fr.nearest.candidateId, sourcesById, registry);
        if (located) {
          item.nearestPassageText = located.passageText;
          item.nearestHighlight = located.raw;
          item.nearestLocator = located.locator;
          item.nearestCaption = located.caption;
          item.nearestHeaders = located.headers;
          item.nearestPageTitle = located.source.title;
          item.nearestPageDate = located.source.pageDate;
          item.nearestUrl = located.source.url;
          item.nearestPageFile = `${located.source.id}.txt`;
        }
      }
    }
    items.push(item);
  }
  return items;
}

/* ── audit/checker-brief.txt (§11) ───────────────────────────────────────────────────────────── */

const CHECKER_BRIEF = `Probe-0 accuracy check

You are checking whether the numbers a research run pulled from web pages actually say what it
claims. Read audit/items.jsonl -- one item per line, one line per researched value. Each item
gives you: the field in plain words, the value taken (or, for a gap, the nearest number the run
considered and set aside), the source's own sentence or table row, the page title and date, and
the page file saved alongside items.jsonl (in ../pages/) plus a link to the live page.

For EACH item, decide exactly one of:
  - right           the value, period, region and everything else the field asks for do match
                     what the sentence or row actually says.
  - wrong           something does not match. Name every dimension that is wrong, from this
                     list only: period, region, entity, measure, sign, unit, currency.
  - not_in_passage  the number the item quotes does not actually appear in the passage shown.

When you mark an item "wrong" or "not_in_passage", or when the item is a gap (no value was
taken), look at the saved pages for that item and say whether the RIGHT number exists there:
  - if yes: give the saved page's file name and the exact characters, copied exactly, including
    enough surrounding words that the value is unambiguous (e.g. "42.1 million tonnes", not
    just "42.1");
  - if no: write "none" for that field.

Write one JSON line per item to audit/audit.jsonl, in this exact shape:

{"fieldId": "<the item's own fieldId, copied exactly>",
 "verdict": "right" | "wrong" | "not_in_passage",
 "wrongDims": ["period", "region"],
 "rightNumber": {"pageFile": "S3.txt", "text": "42.1 million tonnes"},
 "rightValue": 42.1,
 "note": "anything short you want to add"}

"wrongDims" is required when verdict is "wrong", omitted otherwise. "rightNumber" is required
when verdict is "wrong" or "not_in_passage", or when the item is a gap; write "none" (the bare
string, not an object) when no right number exists on the saved pages; omit it for a plain
"right" verdict on a delivered value. "rightValue" goes with every rightNumber object: the right
number alone, in the field's own unit as the item states it (EUR bn, %, Mt), so the gold scorer
never has to guess which number of a table row is meant. "note" is always optional.

Every item gets exactly one line, in any order. Do not write anything else to audit.jsonl.
`;

export function writeAuditPack(runDir: string, planId?: string | null): void {
  const items = buildAuditItems(runDir, planId);
  const dir = join(runDir, "audit");
  mkdirSync(dir, { recursive: true });
  const lines = items.map((i) => JSON.stringify(i)).join("\n");
  writeFileSync(join(dir, "items.jsonl"), lines ? `${lines}\n` : "");
  writeFileSync(join(dir, "checker-brief.txt"), CHECKER_BRIEF);
  writeFileSync(join(dir, "review.html"), buildReviewHtml(items));
}

/* ── audit-merge: reads the checker's own audit/audit.jsonl and computes M9, M13, M16, M15
 *  (§11). Never reads items.jsonl for stage/model -- those come from the run folder's own
 *  results.json/calls.jsonl, which the checker never saw. ─────────────────────────────────── */

export type CheckerVerdict = "right" | "wrong" | "not_in_passage";
export type CheckerLine = {
  fieldId: string;
  verdict: CheckerVerdict;
  wrongDims?: Dim[];
  rightNumber?: { pageFile: string; text: string } | "none";
  /** The right number alone, in the field's unit (gold.ts); audits from before 2026-09-25 lack it. */
  rightValue?: number;
  note?: string;
};

type StageAcc = { right: number; audited: number; rate: number };
type M13Bucket = {
  confirmedAudited: number;
  wrongOrNotInPassage: number;
  rate: number;
  notInPassage: number;
  byDimension: Record<Dim, number>;
};
export type M15Bucket =
  | "onSavedPageNotCut"
  | "cutNotShown"
  | "shownNotPicked"
  | "pickedRejected"
  | "unresolved";

export type AuditMerge = {
  itemsAudited: number;
  m9: { overall: StageAcc; byStage: Record<string, StageAcc>; byModel: Record<string, StageAcc> };
  m13: { firstPass: M13Bucket; acceptedOnRetry: M13Bucket };
  m16: { delivered: number; right: number; rate: number };
  /** `shownFrom`: the call kinds funnel.json logged ("pointer", "repick", "lap2a", "chase") --
   *  "shown" is judged from those alone, so a run written before 2a/chase were logged shows only
   *  "pointer"/"repick" here and its M15 under-counts what 2a and the chase showed. */
  m15: {
    counts: Record<M15Bucket, number>;
    items: { fieldId: string; bucket: M15Bucket }[];
    shownFrom: string[];
  };
};

const ALL_DIMS: Dim[] = ["period", "region", "entity", "measure", "sign", "unit", "currency"];
// §11: "M9 ... by stage and model (V4 Flash lap 1 and 2a; V4 Pro re-pick and chase)" -- the
// fallback used only when calls.jsonl has no matching entry for a field (e.g. a hand-built test
// run folder that skips calls.jsonl entirely).
const STATIC_MODEL_FOR_STAGE: Record<string, string> = {
  lap1: "deepseek-v4-flash",
  lap2a: "deepseek-v4-flash",
  repick: "deepseek-v4-pro",
  chase: "deepseek-v4-pro",
};

function withRate(acc: { right: number; audited: number }): StageAcc {
  return { ...acc, rate: acc.audited ? acc.right / acc.audited : 0 };
}

function emptyM13Bucket(): M13Bucket {
  return {
    confirmedAudited: 0,
    wrongOrNotInPassage: 0,
    rate: 0,
    notInPassage: 0,
    byDimension: Object.fromEntries(ALL_DIMS.map((d) => [d, 0])) as Record<Dim, number>,
  };
}

/** For locating a checker's quote: whitespace collapsed, table pipes dropped (cut.ts writes a
 *  flattened table's rows with pipes), and OCR's letter-O zeros read as cut.ts reads them. */
function normalizeText(s: string): string {
  return fixOcrZeros(s).replace(/\|/g, " ").replace(/\s+/g, " ").trim();
}

/** Whether `candidateId` was ever actually picked for `fieldId`: funnel.json's calls[] carries
 *  every stage's picks (lap1, repick, lap2a and chase since 2026-09-25); the field's own last-kept
 *  near miss (results.json's `nearest`) also counts, for runs written before 2a/chase were logged. */
function wasCandidatePicked(
  fieldId: string,
  candidateId: string,
  funnel: Funnel | null,
  fr: FieldResult | undefined
): boolean {
  if (funnel) {
    for (const call of funnel.calls) {
      if (call.picks.some((p) => p.fieldId === fieldId && p.candidateId === candidateId))
        return true;
    }
  }
  return fr?.nearest?.candidateId === candidateId;
}

/** §11's M15: "on a saved page but not cut, cut but not shown to the pointer, shown but not
 *  picked, picked but rejected" -- walked in that order, each a step further down the pipeline
 *  than the last. `unresolved` covers a checker-named page/string this run's own saved pages do
 *  not actually contain (not one of the brief's 4 buckets; kept apart rather than forced into
 *  one, and reported separately in the printed summary). */
function locateLostStage(
  runDir: string,
  fieldId: string,
  fr: FieldResult | undefined,
  rightNumber: { pageFile: string; text: string },
  funnel: Funnel | null,
  sources: Source[],
  registry: Registry
): M15Bucket {
  const sourceId = rightNumber.pageFile.replace(/\.txt$/, "");
  const pagePath = join(runDir, "pages", `${sourceId}.txt`);
  if (!existsSync(pagePath)) return "unresolved";
  const rawText = readFileSync(pagePath, "utf8");
  const needle = normalizeText(rightNumber.text);
  if (!needle || !normalizeText(rawText).includes(needle)) return "unresolved";

  const source = sources.find((s) => s.id === sourceId);
  if (!source) return "unresolved";

  const passages = cutPage(sourceId, rawText);
  const passage = passages.find((p) => normalizeText(p.text).includes(needle));
  if (!passage) return "onSavedPageNotCut";

  const candidates = assembleCandidates(passage, source.convention, registry, {
    title: source.title,
  });
  const candidate = candidates.find((c) => {
    const raw = normalizeText(c.raw);
    return needle.includes(raw) || raw.includes(needle);
  });
  if (!candidate) return "cutNotShown"; // never became a nameable candidate at all

  // A pick of this very candidate proves it was shown.
  if (wasCandidatePicked(fieldId, candidate.id, funnel, fr)) return "pickedRejected";
  // "Shown" is exactly what a logged call showed for this field (funnel.json calls[]: lap1,
  // repick, lap2a, chase) -- never re-derived by re-ranking every saved page, which mislabelled
  // 5 of the 12 named right numbers in the 2026-09-24 run (e.g. shown at lap 2a, called unshown).
  if (!shownPassageIdsFor(fieldId, funnel).has(passage.id)) return "cutNotShown";
  return "shownNotPicked";
}

/** Every passage id a logged call showed while serving `fieldId` (its `fieldIds`, or the fields
 *  of its picks for a line written before `fieldIds` existed). */
export function shownPassageIdsFor(fieldId: string, funnel: Funnel | null): Set<string> {
  const shown = new Set<string>();
  for (const call of funnel?.calls ?? []) {
    const served = call.fieldIds ?? call.picks.map((p) => p.fieldId);
    if (served.includes(fieldId)) for (const id of call.passageIds) shown.add(id);
  }
  return shown;
}

export function computeAuditMerge(runDir: string, planId?: string | null): AuditMerge {
  const id = planIdForRun(runDir, planId);
  const checkerLines = readJsonl<CheckerLine>(join(runDir, "audit", "audit.jsonl"));
  const results = JSON.parse(readFileSync(join(runDir, "results.json"), "utf8")) as {
    fields: FieldResult[];
  };
  const fieldsById = new Map(results.fields.map((f) => [f.fieldId, f]));
  const plan = loadPlanById(id);
  const fieldDefById = new Map(plan.fields.map((f) => [f.id, f]));
  const registry = loadRegistryById(id);
  const callsPath = join(runDir, "calls.jsonl");
  const calls = existsSync(callsPath) ? readJsonl<CallLogEntry>(callsPath) : [];
  const funnelPath = join(runDir, "funnel.json");
  const funnel: Funnel | null = existsSync(funnelPath)
    ? (JSON.parse(readFileSync(funnelPath, "utf8")) as Funnel)
    : null;
  const sources = loadSources(runDir);

  function modelForField(fieldId: string, stage: string): string {
    for (const c of calls) {
      if (c.kind === "model" && c.stage === stage && c.model && c.fieldIds?.includes(fieldId))
        return c.model;
    }
    return STATIC_MODEL_FOR_STAGE[stage] ?? "unknown";
  }

  // M9: accepted (confirmed/amber) values marked right, by stage and model.
  const byStageRaw: Record<string, { right: number; audited: number }> = {};
  const byModelRaw: Record<string, { right: number; audited: number }> = {};
  let m9Right = 0;
  let m9Audited = 0;
  for (const line of checkerLines) {
    const fr = fieldsById.get(line.fieldId);
    if (!fr || (fr.final !== "confirmed" && fr.final !== "amber")) continue;
    const stage = fr.filledAt ?? "unknown";
    (byStageRaw[stage] ??= { right: 0, audited: 0 }).audited += 1;
    const model = modelForField(line.fieldId, stage);
    (byModelRaw[model] ??= { right: 0, audited: 0 }).audited += 1;
    m9Audited += 1;
    if (line.verdict === "right") {
      byStageRaw[stage]!.right += 1;
      byModelRaw[model]!.right += 1;
      m9Right += 1;
    }
  }
  const m9 = {
    overall: withRate({ right: m9Right, audited: m9Audited }),
    byStage: Object.fromEntries(Object.entries(byStageRaw).map(([k, v]) => [k, withRate(v)])),
    byModel: Object.fromEntries(Object.entries(byModelRaw).map(([k, v]) => [k, withRate(v)])),
  };

  // M13: confirmed values marked wrong or not-in-passage, by dimension, first pass vs
  // accepted-on-retry kept apart.
  const firstPass = emptyM13Bucket();
  const acceptedOnRetry = emptyM13Bucket();
  for (const line of checkerLines) {
    const fr = fieldsById.get(line.fieldId);
    if (!fr || fr.final !== "confirmed") continue;
    const bucket = fr.acceptedOnRetry ? acceptedOnRetry : firstPass;
    bucket.confirmedAudited += 1;
    if (line.verdict === "wrong" || line.verdict === "not_in_passage") {
      bucket.wrongOrNotInPassage += 1;
      if (line.verdict === "not_in_passage") bucket.notInPassage += 1;
      for (const d of line.wrongDims ?? []) bucket.byDimension[d] += 1;
    }
  }
  for (const b of [firstPass, acceptedOnRetry])
    b.rate = b.confirmedAudited ? b.wrongOrNotInPassage / b.confirmedAudited : 0;

  // M16: right ÷ delivered (confirmed+amber), over every audited item.
  let m16Delivered = 0;
  let m16Right = 0;
  for (const line of checkerLines) {
    const fr = fieldsById.get(line.fieldId);
    if (!fr || (fr.final !== "confirmed" && fr.final !== "amber")) continue;
    m16Delivered += 1;
    if (line.verdict === "right") m16Right += 1;
  }
  const m16 = {
    delivered: m16Delivered,
    right: m16Right,
    rate: m16Delivered ? m16Right / m16Delivered : 0,
  };

  // M15: for every checker line that names a right number, where the funnel lost it.
  const m15Counts: Record<M15Bucket, number> = {
    onSavedPageNotCut: 0,
    cutNotShown: 0,
    shownNotPicked: 0,
    pickedRejected: 0,
    unresolved: 0,
  };
  const m15Items: { fieldId: string; bucket: M15Bucket }[] = [];
  for (const line of checkerLines) {
    if (!line.rightNumber || line.rightNumber === "none") continue;
    const field = fieldDefById.get(line.fieldId);
    if (!field) continue;
    const fr = fieldsById.get(line.fieldId);
    const bucket = locateLostStage(
      runDir,
      line.fieldId,
      fr,
      line.rightNumber,
      funnel,
      sources,
      registry
    );
    m15Counts[bucket] += 1;
    m15Items.push({ fieldId: line.fieldId, bucket });
  }

  return {
    itemsAudited: checkerLines.length,
    m9,
    m13: { firstPass, acceptedOnRetry },
    m16,
    m15: {
      counts: m15Counts,
      items: m15Items,
      shownFrom: [...new Set((funnel?.calls ?? []).map((c) => c.kind))],
    },
  };
}

export function printAuditMerge(m: AuditMerge): void {
  const pct = (r: number) => `${(r * 100).toFixed(1)}%`;
  console.log(`probe0 audit-merge: ${m.itemsAudited} checker lines`);
  console.log(
    `  M9 (pointer precision) overall ${pct(m.m9.overall.rate)} (${m.m9.overall.right}/${m.m9.overall.audited})`
  );
  for (const [stage, acc] of Object.entries(m.m9.byStage)) {
    console.log(`    stage ${stage}: ${pct(acc.rate)} (${acc.right}/${acc.audited})`);
  }
  for (const [model, acc] of Object.entries(m.m9.byModel)) {
    console.log(`    model ${model}: ${pct(acc.rate)} (${acc.right}/${acc.audited})`);
  }
  console.log(
    `  M13 (false oks) first pass ${pct(m.m13.firstPass.rate)} of ${m.m13.firstPass.confirmedAudited}` +
      `; accepted on retry ${pct(m.m13.acceptedOnRetry.rate)} of ${m.m13.acceptedOnRetry.confirmedAudited}`
  );
  console.log(
    `  M16 (overall, delivered values) ${pct(m.m16.rate)} (${m.m16.right}/${m.m16.delivered})`
  );
  const m15Total = Object.values(m.m15.counts).reduce((a, b) => a + b, 0);
  console.log(
    `  M15 (where a named right number was lost), of ${m15Total}: ${JSON.stringify(m.m15.counts)}`
  );
  console.log(
    `    "shown" judged from logged calls: ${m.m15.shownFrom.join(", ") || "(none logged)"}`
  );
}
