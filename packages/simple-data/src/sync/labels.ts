/**
 * Sync-time label computation (brief §2.1). The World Bank's own `unit` field
 * is empty on virtually every indicator, and unit-differences between
 * sibling variants live inside `name` in inconsistent shapes — trailing
 * parenthetical, comma-delimited segments, or nothing at all. Render-time
 * string-diffing (the prototype's approach) has to redo this per keystroke
 * and has no reliable way to tell "the parenthetical differentiates" from
 * "the parenthetical is identical noise" without seeing the whole family.
 * Sync time has the whole family in hand once, so it computes both labels
 * once and stores them.
 */

const DELIM = /[\s,:;()\-–—/]/;

const TRAILING_PARENTHETICAL = /^(.*?)\s*\(([^()]*)\)\s*$/;

export interface LabelCandidate {
  code: string;
  name: string;
}

export function splitTrailingParenthetical(name: string): { base: string; parenthetical: string } {
  const match = TRAILING_PARENTHETICAL.exec(name);
  return match ? { base: match[1]!, parenthetical: match[2]! } : { base: name, parenthetical: "" };
}

/** Rule 1, applied standalone per indicator (no family context needed). */
export function extractUnit(name: string): string {
  return splitTrailingParenthetical(name).parenthetical;
}

function commonPrefix(strings: string[]): string {
  if (strings.length === 0) return "";
  let prefix = strings[0]!;
  for (const s of strings.slice(1)) {
    let i = 0;
    const max = Math.min(prefix.length, s.length);
    while (i < max && prefix[i] === s[i]) i++;
    prefix = prefix.slice(0, i);
  }
  return prefix;
}

function commonSuffix(strings: string[]): string {
  const reversed = strings.map((s) => Array.from(s).reverse().join(""));
  return Array.from(commonPrefix(reversed)).reverse().join("");
}

/** Shrinks a shared prefix so it always ends right after a delimiter — never mid-word (rule 4). */
function snapPrefixToBoundary(prefix: string): string {
  let len = prefix.length;
  while (len > 0 && !DELIM.test(prefix[len - 1]!)) len--;
  return prefix.slice(0, len);
}

/** Shrinks a shared suffix so it always starts right at a delimiter — never mid-word (rule 4). */
function snapSuffixToBoundary(suffix: string): string {
  let start = 0;
  while (start < suffix.length && !DELIM.test(suffix[start]!)) start++;
  return suffix.slice(start);
}

function stripLoosePunctuation(s: string): string {
  return s
    .trim()
    .replace(/^[\s,:;()\-–—/]+/, "")
    .replace(/[\s,:;()\-–—/]+$/, "")
    .trim();
}

/** Rule 2/4 fallback: what's left of each name once the family's shared prefix and suffix are removed. */
function prefixSuffixDiff(names: string[]): string[] {
  const prefix = snapPrefixToBoundary(commonPrefix(names));
  const suffix = snapSuffixToBoundary(commonSuffix(names));
  return names.map((name) => {
    let remainder = name;
    if (prefix && remainder.startsWith(prefix)) remainder = remainder.slice(prefix.length);
    if (suffix && remainder.length >= suffix.length && remainder.endsWith(suffix)) {
      remainder = remainder.slice(0, remainder.length - suffix.length);
    }
    return stripLoosePunctuation(remainder);
  });
}

/** Rule 3: GEM-style comma-delimited names — drop segments every sibling shares verbatim. */
function commaSegmentDiff(names: string[]): string[] {
  const segmentsPerName = names.map((n) => n.split(",").map((s) => s.trim()));
  const maxLen = Math.max(...segmentsPerName.map((s) => s.length));
  const sharedIndex: boolean[] = [];
  for (let i = 0; i < maxLen; i++) {
    const values = segmentsPerName.map((s) => s[i] ?? "");
    sharedIndex[i] = values.every((v) => v === values[0]);
  }
  return segmentsPerName.map((segs) =>
    segs.filter((seg, i) => !sharedIndex[i] && seg.length > 0).join(", ")
  );
}

function isCleanDifferentiation(labels: string[]): boolean {
  if (labels.some((l) => l.length === 0)) return false;
  return new Set(labels).size === labels.length;
}

/**
 * What distinguishes each name from its siblings, for members whose PRIMARY
 * label already collided (see `disambiguateDuplicateLabels` below). Looser
 * than the boundary check used for the primary label: a prefix/suffix is
 * accepted as soon as the very next character is a delimiter (or the string
 * ends there) in every name, rather than requiring the prefix/suffix itself
 * to already end/start on one. That's what lets "GDP" — no trailing
 * delimiter of its own — be recognized as the shared lead-in between
 * "GDP (current LCU)" and "GDP: linked series (current LCU)", leaving
 * "linked series" as the qualifier. A member with nothing left over after
 * stripping (e.g. "GDP (current LCU)" itself) gets an empty qualifier — it
 * keeps its original label unchanged; only the differentiated sibling(s)
 * carry the addition.
 */
function extractQualifiers(names: string[]): string[] {
  const rawPrefix = commonPrefix(names);
  const prefixIsClean = (len: number) =>
    names.every((n) => n.length === len || DELIM.test(n[len]!));
  let prefixLen = rawPrefix.length;
  while (prefixLen > 0 && !prefixIsClean(prefixLen)) prefixLen--;
  const prefix = rawPrefix.slice(0, prefixLen);

  const rawSuffix = commonSuffix(names);
  const suffixIsClean = (len: number) =>
    names.every((n) => n.length === len || DELIM.test(n[n.length - len - 1]!));
  let suffixLen = rawSuffix.length;
  while (suffixLen > 0 && !suffixIsClean(suffixLen)) suffixLen--;
  const suffix = rawSuffix.slice(rawSuffix.length - suffixLen);

  return names.map((name) => {
    let remainder = name;
    if (prefix && remainder.startsWith(prefix)) remainder = remainder.slice(prefix.length);
    if (suffix && remainder.length >= suffix.length && remainder.endsWith(suffix)) {
      remainder = remainder.slice(0, remainder.length - suffix.length);
    }
    return stripLoosePunctuation(remainder);
  });
}

export interface LabelDisambiguationCandidate extends LabelCandidate {
  datasetId: string;
  familyStem: string;
  variantLabel: string;
}

/**
 * `computeVariantLabels` decides a label per (dataset, family), one family at
 * a time, so it cannot see a collision between two members of the SAME
 * family that its own rules happened to land on identical text (brief §2:
 * `NY.GDP.MKTP.CN` / `.CN.AD` both "current LCU"). This runs afterwards over
 * every row and repairs those.
 *
 * Scoped by `(datasetId, familyStem)` — the key `groupByFamily` renders on,
 * and the same key `applyVariantLabels` computes primary labels under. An
 * earlier revision scoped this by `familyStem` alone, to match a
 * duplicate-detection query that grouped that way. That query was wrong: two
 * rows sharing a familyStem across DIFFERENT datasets are never siblings on
 * screen — they are two separate result rows, told apart by their dataset
 * name — so "disambiguating" them appended a raw `datasetId:code` to labels
 * that had nothing to disambiguate against. Measured on the real catalog:
 * 812 visible chips carried such a suffix and 804 of them (99%) were in a
 * displayed family where the plain label was already unique. Uniqueness must
 * be enforced on the key the user actually sees a group under.
 *
 * Within that scope, collisions are repaired as:
 *
 *   1. Try appending the differentiating qualifier (`extractQualifiers`) to
 *      the shared label. Resolves the case where members genuinely differ in
 *      name beyond what produced the identical primary label.
 *   2. Whatever's still colliding after that (two rows whose names are
 *      byte-identical) falls back to appending `datasetId:code`, not the bare
 *      code — a WB code is unique only *within* its dataset (see
 *      `indicatorKey` in sync/catalog.ts; verified live 2026-07-30 that ~54
 *      codes repeat across two source databases). `datasetId:code` is the
 *      schema's real primary key (alongside provider_id), so it's unique by
 *      construction within one provider. A longer honest label beats two
 *      identical ones — but this is a last resort, and after the scoping fix
 *      above it fires on 8 rows, not 812.
 */
export function disambiguateDuplicateLabels(rows: LabelDisambiguationCandidate[]): void {
  const byFamilyStem = new Map<string, LabelDisambiguationCandidate[]>();
  for (const row of rows) {
    const key = `${row.datasetId}:${row.familyStem}`;
    const existing = byFamilyStem.get(key);
    if (existing) existing.push(row);
    else byFamilyStem.set(key, [row]);
  }

  for (const family of byFamilyStem.values()) {
    if (family.length < 2) continue;

    const byLabel = new Map<string, LabelDisambiguationCandidate[]>();
    for (const row of family) {
      const existing = byLabel.get(row.variantLabel);
      if (existing) existing.push(row);
      else byLabel.set(row.variantLabel, [row]);
    }

    for (const colliding of byLabel.values()) {
      if (colliding.length < 2) continue;

      const qualifiers = extractQualifiers(colliding.map((r) => r.name));
      const qualified = colliding.map((row, i) =>
        qualifiers[i] ? `${row.variantLabel} (${qualifiers[i]})` : row.variantLabel
      );

      // Apply qualifiers to whichever members it made unique; whatever's
      // still duplicated (empty qualifier, or two members that coincidentally
      // produced the same non-empty one) gets the code appended instead.
      const stillColliding = new Map<string, LabelDisambiguationCandidate[]>();
      colliding.forEach((row, i) => {
        const existing = stillColliding.get(qualified[i]!);
        if (existing) existing.push(row);
        else stillColliding.set(qualified[i]!, [row]);
      });

      for (const [label, group] of stillColliding) {
        if (group.length === 1) {
          group[0]!.variantLabel = label;
        } else {
          for (const row of group) {
            row.variantLabel = `${row.variantLabel} (${row.datasetId}:${row.code})`;
          }
        }
      }
    }
  }
}

/**
 * Computes variant_label for one family, given the whole family in hand.
 * Rules applied in order (brief §2.1); falls through to the full name
 * (rule 5) whenever an earlier rule fails to produce a clean, unique
 * differentiator for every member.
 */
export function computeVariantLabels(members: LabelCandidate[]): Map<string, string> {
  if (members.length === 0) return new Map();

  if (members.length === 1) {
    const only = members[0]!;
    const unit = extractUnit(only.name);
    return new Map([[only.code, unit || only.name]]); // rule 6
  }

  const names = members.map((m) => m.name);
  const parens = names.map((n) => extractUnit(n));
  const allHaveParen = parens.every((p) => p.length > 0);
  const allParensIdentical = allHaveParen && parens.every((p) => p === parens[0]);

  if (allHaveParen && !allParensIdentical) {
    return new Map(members.map((m, i) => [m.code, parens[i]!])); // rule 1
  }

  if (!allHaveParen && names.every((n) => n.includes(","))) {
    const commaLabels = commaSegmentDiff(names);
    if (isCleanDifferentiation(commaLabels)) {
      return new Map(members.map((m, i) => [m.code, commaLabels[i]!])); // rule 3
    }
  }

  const diffed = prefixSuffixDiff(names); // rule 2 (identical-parenthetical / general fallback)
  if (isCleanDifferentiation(diffed)) {
    return new Map(members.map((m, i) => [m.code, diffed[i]!]));
  }

  return new Map(members.map((m) => [m.code, m.name])); // rule 5: honest long label
}
