/**
 * WB indicator codes are hierarchical and share a stem across unit variants:
 * NY.GDP.MKTP.CD, NY.GDP.MKTP.KD, NY.GDP.MKTP.PP.CD, NY.GDP.MKTP.CN are the same
 * economic concept in four different units. The family stem is the first three
 * dot-separated segments of the code.
 */
export function computeFamilyStem(code: string): string {
  return code.split(".").slice(0, 3).join(".");
}

const MIN_SHARED_PREFIX = 5;

function longestCommonPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a[i] === b[i]) i++;
  return i;
}

/**
 * Cluster codes with no delimiter structure at all (Global Economic Monitor:
 * NYGDPMKTPSACD/CN/KD/KN, TOT, TOTRESV, ...) by shared character prefix: sort
 * lexicographically, then chain adjacent codes into one family whenever they
 * share at least MIN_SHARED_PREFIX characters. For any contiguous run in a
 * sorted string array, the shortest adjacent-pair prefix length in that run
 * equals the prefix shared by every member of it, so a single left-to-right
 * scan is enough — no pairwise comparison, no taxonomy of unit suffixes.
 */
function clusterByCharacterPrefix(codes: string[]): Map<string, string> {
  const sorted = [...codes].sort();
  const stems = new Map<string, string>();
  if (sorted.length === 0) return stems;

  let clusterStart = 0;
  let clusterPrefixLength = Infinity;

  const flushCluster = (end: number) => {
    const stem =
      clusterPrefixLength === Infinity
        ? sorted[clusterStart]!
        : sorted[clusterStart]!.slice(0, clusterPrefixLength);
    for (let i = clusterStart; i <= end; i++) stems.set(sorted[i]!, stem);
  };

  for (let i = 1; i < sorted.length; i++) {
    const lcp = longestCommonPrefixLength(sorted[i - 1]!, sorted[i]!);
    if (lcp >= MIN_SHARED_PREFIX) {
      clusterPrefixLength = Math.min(clusterPrefixLength, lcp);
    } else {
      flushCluster(i - 1);
      clusterStart = i;
      clusterPrefixLength = Infinity;
    }
  }
  flushCluster(sorted.length - 1);

  return stems;
}

/**
 * WB's newer SDG-style codes (`SH_UHC_SCI`, `HD_HCIP_HLTH_MA`,
 * `GOV_WGI_CC_EST`) are underscore-hierarchical exactly like dotted codes —
 * so they get the same treatment as computeFamilyStem: group by the first
 * three underscore-segments. A pure shared-prefix rule over-groups here:
 * `SH_UHC_SCI*` (the UHC service coverage index and its sub-indices) and
 * `SH_UHC_FH40*` (five distinct "Proportion of population ... out-of-pocket
 * health expenditure" indicators) share the code prefix "SH_UHC_" but are not
 * one concept (brief §1d/§2.4) — segmenting on "_" the same way dotted codes
 * segment on "." puts them in different families ("SH_UHC_SCI" vs
 * "SH_UHC_FH40") without needing any name-text heuristic.
 *
 * Codes with no delimiter at all (GEM: NYGDPMKTPSACD, TOT, TOTRESV, ...) have
 * no such structure to key on, so those still cluster by shared character
 * prefix (see clusterByCharacterPrefix).
 *
 * KNOWN LIMITATION (fix-up brief §3, investigated 2026-08-05, left as-is):
 * `GD_WBL_OVL_{ENF,LAW,SFR}` are three genuinely distinct Women, Business and
 * the Law sub-indices (Enforcement / Legal / Supportive Framework), not unit
 * variants of one concept — same defect class as the UHC/HD_HCIP cases, just
 * unaddressed. It can't be fixed by tightening this rule alone: it is
 * code-structurally IDENTICAL to `HD_HCIP_HLTH_{MA,FE,TO}` (a 4-segment code,
 * first 3 segments shared, 4th differs) — one case needs the split, the other
 * must stay merged, and the code has no way to tell them apart. A
 * word-overlap check was tried and rejected for exactly this reason: names
 * in both families share enough frame vocabulary ("Index"/"scale" for
 * GD_WBL; "Human capital index...pillar score" for HD_HCIP) to defeat
 * discrimination, so a check strong enough to split GD_WBL risks wrongly
 * splitting — or one loose enough to spare HD_HCIP risks leaving GD_WBL —
 * merged. Splitting it would need real semantic name understanding, not a
 * structural or lexical rule; not attempted, per the brief's explicit
 * instruction not to risk the UHC/HD_HCIP/GEM splits to chase it.
 */
export function computeUndottedFamilyStems(codes: string[]): Map<string, string> {
  const uniqueCodes = Array.from(new Set(codes));
  const stems = new Map<string, string>();

  const underscoreCodes = uniqueCodes.filter((c) => c.includes("_"));
  for (const code of underscoreCodes) {
    stems.set(code, code.split("_").slice(0, 3).join("_"));
  }

  const plainCodes = uniqueCodes.filter((c) => !c.includes("_"));
  for (const [code, stem] of clusterByCharacterPrefix(plainCodes)) {
    stems.set(code, stem);
  }

  return stems;
}

export interface FamilyMember {
  code: string;
  datasetId: string;
  name: string;
  unit: string;
  familyStem: string;
}

export interface Family<T extends FamilyMember> {
  datasetId: string;
  familyStem: string;
  /** The concept shared by every variant, e.g. "GDP", "Current health expenditure". */
  conceptName: string;
  /** Ranking score of the best-ranked member; used to order families relative to each other. */
  score: number;
  variants: T[];
}

const CONCEPT_DELIM = /[\s,:;()\-–—/]/;

function stripTrailingParenthetical(name: string): string {
  const match = /^(.*?)\s*\([^()]*\)\s*$/.exec(name);
  return match ? match[1]! : name;
}

/**
 * The concept name is the shared prefix of every variant's UNIT-STRIPPED name
 * (the trailing parenthetical is noise here, not signal — it's what
 * distinguishes variants, see sync/labels.ts), snapped to a word boundary so
 * it never ends mid-word. A single-variant family's own (unit-stripped) name
 * IS its concept: the shared-prefix computation degrades to that name
 * unchanged, and the length-equality clause in `isClean` below keeps it from
 * being truncated as if it had siblings to differ from.
 */
export function computeConceptName(names: string[]): string {
  if (names.length === 0) return "";
  const bases = names.map(stripTrailingParenthetical);

  let prefix = bases[0]!;
  for (const base of bases.slice(1)) {
    let i = 0;
    const max = Math.min(prefix.length, base.length);
    while (i < max && prefix[i] === base[i]) i++;
    prefix = prefix.slice(0, i);
  }

  const isClean = (candidate: string): boolean =>
    candidate.length === 0 ||
    CONCEPT_DELIM.test(candidate[candidate.length - 1]!) ||
    bases.every((b) => b.length === candidate.length || CONCEPT_DELIM.test(b[candidate.length]!));
  while (prefix.length > 0 && !isClean(prefix)) prefix = prefix.slice(0, -1);
  prefix = prefix.replace(/[\s,:;\-–—(]+$/, "");

  return prefix.length >= 3 ? prefix : bases[0]!;
}

/**
 * Groups already-ranked search results by family stem, one row per family, with
 * unit variants attached as a compact chooser. Families are ordered by their
 * best-scoring member; within a family, variants keep their incoming (ranked) order.
 */
export function groupByFamily<T extends FamilyMember & { score: number }>(
  rankedResults: T[]
): Family<T>[] {
  const order: string[] = [];
  const groups = new Map<string, T[]>();

  for (const row of rankedResults) {
    const familyKey = `${row.datasetId}:${row.familyStem}`;
    const existing = groups.get(familyKey);
    if (existing) {
      existing.push(row);
    } else {
      groups.set(familyKey, [row]);
      order.push(familyKey);
    }
  }

  return order.map((familyKey) => {
    const variants = groups.get(familyKey)!;
    return {
      familyStem: variants[0]!.familyStem,
      datasetId: variants[0]!.datasetId,
      conceptName: computeConceptName(variants.map((v) => v.name)),
      score: variants[0]!.score,
      variants,
    };
  });
}
