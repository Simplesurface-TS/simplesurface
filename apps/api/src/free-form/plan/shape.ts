// The model proposes, code decides (slice 3). A planner reply is small: the subject, a title, the
// scope it would use, the optional sections it would add, and where each must-have goes. This file
// turns it into a plan that always holds to its blueprint and to the outline format, whatever the
// reply says:
//   - only the blueprint's section ids, each once, in the blueprint's order;
//   - every core section; at most MAX_OPTIONAL (6) optional ones, the reply's first ones;
//   - each section's words from its blueprint pattern, slots filled (covers in 2–5 parts, at most
//     2 tables, 3–8 figure lines);
//   - the analyst's scope over the model's, and each analyst must-have, verbatim, first in exactly
//     one section's must_include: the one the reply named if it is a real section, else the one
//     whose words match best, else the first section. A must-have is never dropped.
import { parseOutline, type OutlineSection } from "../outline.js";
import {
  BLUEPRINTS,
  fillSlots,
  type Blueprint,
  type Scope,
  type SectionPattern,
} from "./blueprints/index.js";
import { cleanMustHaves, type PlanRequest, type PlanState, type SectionMeta } from "./types.js";

const MAX_FIGURES = 8;
/** Optional sections a plan takes from a reply, in the reply's order. A section an analyst
 *  must-have needs comes on top of these. */
export const MAX_OPTIONAL = 6;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** A short single-line string from the reply, or null. */
function str(v: unknown, min = 1, max = 300): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t.length >= min && t.length <= max ? t : null;
}

function dedupe(list: string[]): string[] {
  const seen = new Set<string>();
  return list.filter((x) => {
    const k = x.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** "India electric two-wheelers" -> "india-electric-two-wheelers" (at most 40 characters). */
export function slug(text: string): string {
  const s = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return s || "report";
}

const STOP = new Set(
  "a an and the of in on for to by with from at per as or its it is are be this that than over into out vs latest full year years total share rate number value level %".split(
    " "
  )
);

/** The words that carry meaning: lower case, no stop words, no bare years or numbers. */
export function keyWords(text: string): string[] {
  return dedupe(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w))
  );
}

/** How well a must-have fits a section pattern: its keywords count double, shared words once. */
function fitScore(mustHave: string, p: SectionPattern, scope: Scope): number {
  const text = ` ${mustHave.toLowerCase()} `;
  let score = 0;
  for (const k of p.keywords) if (text.includes(k.toLowerCase())) score += 2;
  const subjectWords = new Set(keyWords(scope.subject + " " + scope.region));
  const own = new Set(
    keyWords([p.title, ...p.covers, ...p.figures].map((x) => fillSlots(x, scope)).join(" "))
  );
  for (const w of keyWords(mustHave)) if (own.has(w) && !subjectWords.has(w)) score += 1;
  return score;
}

/** The section a must-have belongs in when the reply did not place it (or placed it nowhere
 *  real): the best-fitting pattern, else the first of the plan's sections. */
export function bestSectionFor(
  mustHave: string,
  blueprint: Blueprint,
  scope: Scope,
  among: readonly string[]
): string {
  let best: { id: string; score: number } | null = null;
  for (const p of blueprint.sections) {
    const score = fitScore(mustHave, p, scope);
    if (score > 0 && (!best || score > best.score)) best = { id: p.id, score };
  }
  if (best) return best.id;
  return among[0] ?? blueprint.sections.find((s) => s.core)!.id;
}

const upperFirst = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** A section straight from its pattern, slots filled ("{subject}: size and growth" starts upper case). */
export function sectionFromPattern(p: SectionPattern, scope: Scope): OutlineSection {
  return {
    id: p.id,
    title: upperFirst(fillSlots(p.title, scope)),
    covers: p.covers.map((c) => fillSlots(c, scope)).join("; "),
    tables_wanted: p.tables.map((t) => fillSlots(t, scope)),
    must_include: p.figures.map((f) => fillSlots(f, scope)),
  };
}

/**
 * The planner's reply with its must-have placements keyed by text rather than by position
 * (`place: [id, …]` answers the numbered must-haves of that call). Kept on each version, so a
 * later update with a different must-have list reuses the placements that still apply.
 */
export function normalizeReply(reply: unknown, mustHaves: readonly string[]): Obj {
  const r: Obj = isObj(reply) ? { ...reply } : {};
  const placed: { text: string; section: string }[] = [];
  if (Array.isArray(r.place)) {
    r.place.forEach((id, i) => {
      if (typeof id === "string" && mustHaves[i]) placed.push({ text: mustHaves[i]!, section: id });
    });
  }
  for (const m of Array.isArray(r.mustHaves) ? r.mustHaves : []) {
    if (isObj(m) && typeof m.text === "string" && typeof m.section === "string") {
      placed.push({ text: m.text.trim(), section: m.section });
    }
  }
  delete r.place;
  r.mustHaves = placed;
  return r;
}

export type ShapeInput = {
  /** The model's reply, normalized (normalizeReply); any shape is checked. */
  reply: unknown;
  request: PlanRequest;
  outlineId: string;
};

/** A plan that holds to its blueprint and parses as an outline, from any model reply. */
export function shapePlan(input: ShapeInput): PlanState {
  const reply: Obj = isObj(input.reply) ? input.reply : {};
  const { request } = input;
  const type = request.type;
  const blueprint = BLUEPRINTS[type];
  const isSection = (id: unknown): id is string =>
    typeof id === "string" && blueprint.sections.some((p) => p.id === id);

  const subject =
    str(reply.subject, 2, 80) ?? str(request.brief.split(/[.\n]/)[0], 2, 80) ?? "the subject";
  const scope: Scope = {
    subject,
    region: request.region?.trim() || str(reply.region, 2, 120) || "Global",
    period: request.period?.trim() || str(reply.period, 2, 60) || "the latest available years",
    currency: request.currency?.trim() || str(reply.currency, 2, 20) || "USD",
  };

  // The reply's optional sections, in its own order: unknown ids, core ids and repeats ignored.
  const optional = new Set(
    (Array.isArray(reply.optional) ? reply.optional : [])
      .filter(isSection)
      .filter((id) => !blueprint.sections.find((p) => p.id === id)!.core)
      .slice(0, MAX_OPTIONAL)
  );

  // Where each analyst must-have goes: the reply's choice if it names a blueprint section.
  const mustHaves = cleanMustHaves(request.mustHaves);
  const replyPlacement = new Map<string, string>();
  for (const m of Array.isArray(reply.mustHaves) ? reply.mustHaves : []) {
    if (isObj(m) && typeof m.text === "string" && isSection(m.section)) {
      replyPlacement.set(m.text.trim().toLowerCase(), m.section);
    }
  }
  const chosen = blueprint.sections.filter((p) => p.core || optional.has(p.id)).map((p) => p.id);
  const placed = new Map<string, string[]>();
  for (const m of mustHaves) {
    const id = replyPlacement.get(m.toLowerCase()) ?? bestSectionFor(m, blueprint, scope, chosen);
    placed.set(id, [...(placed.get(id) ?? []), m]);
  }

  // Kept: every core section, the reply's optional ones, every section a must-have needs.
  const patterns = blueprint.sections.filter(
    (p) => p.core || optional.has(p.id) || placed.has(p.id)
  );
  const sections: OutlineSection[] = [];
  const meta: SectionMeta[] = [];
  for (const p of patterns) {
    const s = sectionFromPattern(p, scope);
    const mine = placed.get(p.id) ?? [];
    const lower = new Set(mine.map((m) => m.toLowerCase()));
    const others = s.must_include.filter((l) => !lower.has(l.toLowerCase()));
    // The analyst's first; the pattern's fill up to 8 lines. Must-haves past 8 are all kept.
    s.must_include = [...mine, ...others.slice(0, Math.max(0, MAX_FIGURES - mine.length))];
    sections.push(s);
    meta.push({ id: p.id, core: p.core, mustHaves: mine, sources: [...p.sources] });
  }

  const title = str(reply.title, 3, 120) ?? `${subject[0]!.toUpperCase()}${subject.slice(1)}`;
  const outline = parseOutline(
    {
      id: input.outlineId,
      title,
      brief: request.brief.trim(),
      region: scope.region,
      period: scope.period,
      currency: scope.currency,
      sections,
    },
    "the plan"
  );
  return { type, subject, outline, meta, cut: [] };
}

/** A plan's sections put back in blueprint order (after a restore). */
export function inBlueprintOrder(state: PlanState): PlanState {
  const order = BLUEPRINTS[state.type].sections.map((p) => p.id);
  const idx = (id: string) => order.indexOf(id);
  const pairs = state.outline.sections
    .map((s, i) => ({ s, m: state.meta[i]! }))
    .sort((a, b) => idx(a.s.id) - idx(b.s.id));
  return {
    ...state,
    outline: { ...state.outline, sections: pairs.map((p) => p.s) },
    meta: pairs.map((p) => p.m),
  };
}
