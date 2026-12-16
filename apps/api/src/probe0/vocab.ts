// What code reads from a topic registry (2026-09-25, topic-independent check layer). bind.ts,
// check.ts, numbers.ts, rank.ts, run.ts and audit.ts ask this module -- never a concept, unit or
// currency name of their own. Derived once per registry object (WeakMap), like inputs.ts's memo.
import type { Registry, ConceptEntry, ComponentEntry, UnitFamily } from "./plan.js";
import type { PlanField } from "./types.js";
import { PACKS, type LangPack } from "./lang.js";

export type Concept = {
  key: string;
  entry: ConceptEntry;
  component?: { name: string; entry: ComponentEntry };
};

/** A field's concept is a registry concept key, or `<key>_<suffix>` (the longest key wins); when
 *  the suffix names one of that key's components, the component's words apply too. Section A:
 *  "demand"; "cost_share_fibre" (component fibre); "trade_volume_change" and "gas_price" (families
 *  trade and gas, no component). null when nothing resolves (no cue words at all). */
export function conceptOf(concept: string, registry: Registry): Concept | null {
  const concepts = registry.concepts;
  if (concepts[concept]) return { key: concept, entry: concepts[concept]! };
  const key = Object.keys(concepts)
    .filter((k) => concept.startsWith(`${k}_`))
    .sort((a, b) => b.length - a.length)[0];
  if (!key) return null;
  const entry = concepts[key]!;
  const name = concept.slice(key.length + 1);
  const comp = entry.components?.[name];
  return { key, entry, ...(comp ? { component: { name, entry: comp } } : {}) };
}

/** The field's concept cue words (family + component) and confusables (family). */
export function conceptWordsFor(
  field: PlanField,
  registry: Registry
): { cue: string[]; confusable: string[] } {
  const c = conceptOf(field.concept, registry);
  if (!c) return { cue: [], confusable: [] };
  return {
    cue: [...c.entry.cueWords, ...(c.component?.entry.cueWords ?? [])],
    confusable: c.entry.confusables,
  };
}

/** Fix 3 (CTPO 2026-09-25): what each concept cue word in the registry says about one field.
 *  - own: the word names the field's own concept -- its component's words (a component field:
 *    "exportations" for exports), else its concept's words ("demand");
 *  - neutral: the word does not tell concepts apart -- the family words of any concept that has
 *    components ("cost" is every cost share's, "marché"/"sales" every segment's, "produits
 *    pharmaceutiques" every trade flow's: a topic, not one of the concepts fields are told apart
 *    by), any concept's own product words ("containerboard", "médicament"), and a word that
 *    contains, or is contained in, one of the field's own words ("gas" inside "natural gas",
 *    "recovered fibre" around "fibre");
 *  - other: a cue for a different concept -- a component's words (a sibling's, or another
 *    family's) and a concept without components ("demand", "TTF", "consommation de médicaments").
 *  A word in several lists takes the first role that applies, in that order. */
export type CueRole = "own" | "neutral" | "other";
export type CueRoles = { words: string[]; role: Map<string, CueRole>; hasOwn: boolean };

const allCueCache = new WeakMap<Registry, string[]>();
/** Every concept cue word the registry lists (concept and component words, product words). */
export function allConceptWords(registry: Registry): string[] {
  const hit = allCueCache.get(registry);
  if (hit) return hit;
  const words = new Set<string>();
  for (const entry of Object.values(registry.concepts)) {
    for (const w of [...entry.cueWords, ...(entry.ownProduct ?? [])]) words.add(w);
    for (const comp of Object.values(entry.components ?? {}))
      for (const w of comp.cueWords) words.add(w);
  }
  const out = [...words];
  allCueCache.set(registry, out);
  return out;
}

const rolesCache = new WeakMap<Registry, Map<string, CueRoles>>();
/** A whole-word part, singular or plural ("gas" in "natural gas", "fibre" in "recovered fibres"). */
function holdsWord(outer: string, inner: string): boolean {
  const stem = esc(inner).replace(/s$/i, "");
  return new RegExp(`(?<![\\p{L}\\d])${stem}s?(?![\\p{L}\\d])`, "iu").test(outer);
}
export function cueRolesFor(field: PlanField, registry: Registry): CueRoles {
  let byConcept = rolesCache.get(registry);
  if (!byConcept) rolesCache.set(registry, (byConcept = new Map()));
  const hit = byConcept.get(field.concept);
  if (hit) return hit;
  const c = conceptOf(field.concept, registry);
  const own = new Set(
    (c ? (c.component ? c.component.entry.cueWords : c.entry.cueWords) : []).map((w) =>
      w.toLowerCase()
    )
  );
  const neutral = new Set<string>();
  for (const entry of Object.values(registry.concepts)) {
    for (const w of entry.ownProduct ?? []) neutral.add(w.toLowerCase());
    if (Object.keys(entry.components ?? {}).length > 0)
      for (const w of entry.cueWords) neutral.add(w.toLowerCase());
  }
  const words = allConceptWords(registry);
  const role = new Map<string, CueRole>();
  for (const w of words) {
    const lower = w.toLowerCase();
    const compatible = [...own].some((o) => holdsWord(w, o) || holdsWord(o, w));
    role.set(w, own.has(lower) ? "own" : neutral.has(lower) || compatible ? "neutral" : "other");
  }
  const roles = { words, role, hasOwn: own.size > 0 };
  byConcept.set(field.concept, roles);
  return roles;
}

/** The unit family serving a field: the one whose `for` lists the field's canonical unit. */
export function unitFamilyFor(field: PlanField, registry: Registry): UnitFamily | undefined {
  const canonical = field.units[0]!;
  return Object.values(registry.units).find((f) => f.for.includes(canonical));
}

export type Vocab = {
  packs: LangPack[];
  /** Every unit word bind.ts scans for (derived from the unit families and case rules). */
  unitWords: string[];
  /** Unit words matched only in their own casing (single-letter scale words: "M", "k"). */
  unitExactCase: Set<string>;
  /** Unit tokens a bound scale word multiplies ("192 million tons"), with their prefixes. */
  scalable: Set<string>;
  /** Regex source for "a scalable unit follows" (bindScale), null when no family has one. */
  scalableAhead: string | null;
  /** Scale words a currency amount may carry, absolute factor (languages + registry.scaleWords). */
  amountScale: Record<string, number>;
  /** Amount scale words tried glued to the number ("€11.1bn"); empty without an amount family. */
  gluedScale: { word: string; re: RegExp }[];
  currencyWords: string[];
  currencyCode: (word: string) => string;
  /** A unit token that starts with a currency word ("EUR/MWh") -> that currency's code. */
  currencyInToken: (token: string) => string | undefined;
  /** "a number, an optional scale word, an optional slash" right before a unit word. */
  ownerNumber: RegExp;
  signUp: RegExp[];
  signDown: RegExp[];
  shareInClause: RegExp[];
};

const cache = new WeakMap<Registry, Vocab>();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tokenAlt = (words: string[]) =>
  [...words]
    .sort((a, b) => b.length - a.length)
    .map((x) => esc(x).replace(/ /g, "\\s+"))
    .join("|");

export function packsFor(registry: Registry): LangPack[] {
  return vocabOf(registry).packs;
}

export function vocabOf(registry: Registry): Vocab {
  const hit = cache.get(registry);
  if (hit) return hit;
  const packs = (registry.languages ?? ["en"]).map((id) => {
    const p = PACKS[id];
    if (!p)
      throw new Error(
        `registry language '${id}' has no language pack (lang.ts knows: ${Object.keys(PACKS).join(", ")})`
      );
    return p;
  });

  const amountScale: Record<string, number> = {};
  for (const p of packs) Object.assign(amountScale, p.scale);
  for (const [k, v] of Object.entries(registry.scaleWords ?? {})) amountScale[k] = v * 1e6; // registry scale words are in millions
  const families = Object.values(registry.units);
  const hasAmount = families.some((f) => f.kind === "amount");

  const caseOutputs = new Set(Object.values(registry.unitCase ?? {}).flatMap((r) => r.forms));
  const words = new Set<string>();
  for (const f of families) {
    const tokens =
      f.kind === "amount"
        ? Object.keys(amountScale)
        : [
            ...Object.keys(f.accept ?? {}),
            ...Object.keys(f.refuse ?? {}),
            ...(f.shortTons?.words ?? []),
          ];
    for (const t of tokens) words.add(t);
  }
  for (const k of Object.keys(registry.unitCase ?? {})) words.add(k);
  for (const out of caseOutputs) if (!(registry.unitCase ?? {})[out]) words.delete(out); // "MT" comes from "Mt"'s casing, never scanned itself
  const unitExactCase = new Set(
    hasAmount ? Object.keys(amountScale).filter((k) => k.length === 1) : []
  );

  const scalable = new Set<string>();
  const bare: string[] = [];
  const prefixes = new Set<string>();
  for (const f of families) {
    for (const s of f.scalable ?? []) {
      bare.push(s);
      scalable.add(s);
      for (const pre of f.scalablePrefixes ?? []) {
        prefixes.add(pre);
        scalable.add(`${pre} ${s}`);
      }
    }
  }
  const prefixSrc = prefixes.size ? `(?:(?:${tokenAlt([...prefixes])})\\s+)?` : "";
  const scalableAhead = bare.length ? `${prefixSrc}(?:${tokenAlt(bare)})` : null;

  const codeOf = new Map<string, string>();
  for (const [code, list] of Object.entries(registry.currencies))
    for (const word of list) codeOf.set(word, code);
  const currencyWords = [...codeOf.keys()];
  const byLength = [...currencyWords].sort((a, b) => b.length - a.length);

  const scaleAlt = packs
    .flatMap((p) => Object.keys(p.scale))
    .filter((k, i, a) => a.indexOf(k) === i)
    .map(esc)
    .join("|");
  const signWord = (list: string[] | undefined) =>
    list?.length
      ? [new RegExp(`(?<![\\p{L}\\d])(?:${list.map(esc).join("|")})(?![\\p{L}\\d])`, "giu")]
      : [];

  const vocab: Vocab = {
    packs,
    unitWords: [...words],
    unitExactCase,
    scalable,
    scalableAhead,
    amountScale,
    gluedScale: hasAmount
      ? Object.keys(amountScale)
          .sort((a, b) => b.length - a.length)
          .map((word) => ({
            word,
            re: new RegExp(`^${esc(word)}(?![\\p{L}])`, unitExactCase.has(word) ? "u" : "iu"),
          }))
      : [],
    currencyWords,
    currencyCode: (word) => codeOf.get(word) ?? word.toUpperCase(),
    currencyInToken: (token) => {
      const hitWord = byLength.find((cw) => token.toLowerCase().startsWith(cw.toLowerCase()));
      return hitWord === undefined ? undefined : codeOf.get(hitWord);
    },
    ownerNumber: new RegExp(`(\\d(?:[\\d.,]*\\d)?)\\s*(?:(?:${scaleAlt})\\.?\\s*)?\\/?$`, "i"),
    signUp: [...packs.map((p) => p.signUp), ...signWord(registry.signWords?.up)],
    signDown: [...packs.map((p) => p.signDown), ...signWord(registry.signWords?.down)],
    shareInClause: (registry.measurePatterns?.shareInClause ?? []).map(
      (src) => new RegExp(src, "i")
    ),
  };
  cache.set(registry, vocab);
  return vocab;
}

/** "{token}"/"{canonical}" in a registry reason template. */
export function fillReason(template: string, token: string, canonical: string): string {
  return template.replace(/\{token\}/g, token).replace(/\{canonical\}/g, canonical);
}

/** The token bind.ts records when a case-rule word appears in a casing the rule does not list. */
export function caseUnclearToken(word: string): string {
  return `${word.toLowerCase()} (case unclear)`;
}
