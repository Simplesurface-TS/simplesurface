/**
 * Lab-only: the template's STRUCTURE by meaning, not by row position.
 *
 *   seed     each row is a template slide's job ("Stakeholder map — who holds a stake …"), not a role word, and a
 *            28-slide template seeds a deck of N rows (default 12) that keeps its storyline order.
 *   library  the lab record keeps every content slide of the template (id t<n>, job, layout, what it is for). At Make the
 *            planner sees the library and, per outline row, picks the template slide whose job the row does (tpl) or
 *            "none", with why when it picks none or departs from that slide's layout. Code checks the id exists and,
 *            for the forced arm only, draws the picked slide's layout; it never forces otherwise.
 *   grade    code compares each DRAWN slide (the filled slide, after every round) with its picked slide's layout:
 *            met / partly / not, departures with or without a reason, thin slides, and how much of the library was used.
 */

import { BLOCK_TYPES, type BlockType } from "@simplesurface/shared/design";
import type { PlannedSlide } from "../slide-maker/prompts.js";
import { asLabBlocks, asLabSkeleton } from "./lab-layout.js";
import type { LabTemplateRecord, LabVerifyRow } from "./lab-template.js";
import type { SlotMapping } from "./types.js";

/* ── job titles and purposes ─────────────────────────────────────── */

const CAPITALISED = /^[A-Z][a-z’'-]+$/;

/**
 * A slot title as a job: no figures, dates, percentages or money, sentence case (an all-caps word such as ESG, UK or
 * the B of "Option B" is kept). "Implementation: Mobilise (Days 0–30)" → "Implementation: mobilise".
 */
export function jobTitleOf(raw: string): string {
  let t = raw.replace(/^\d+\s*[·.:—–-]\s*/, "").trim();
  t = t
    // A bracket holding a figure or a date: "(Days 0–30)", "(2025)", "(42%)".
    .replace(/\s*\([^)]*\d[^)]*\)/g, "")
    // A claim tail after a colon or dash that starts with a figure: ": 42%", " — $1.2B".
    .replace(/\s*[:–—-]\s*[\d$€£¥][^:]*$/u, "")
    .replace(/\s+\d+(\.\d+)?\s*%/g, "")
    .replace(/\s+[$€£¥]\s?\d[\d.,]*\s*[BMKbmk]n?\b/g, "")
    .replace(/\s+(?:19|20)\d{2}(?:\s*[–—-]\s*(?:19|20)?\d{2,4})?\b/g, "")
    .replace(/\s+/g, " ")
    .replace(/[\s:–—-]+$/u, "")
    .trim();
  if (!t) t = raw.trim();
  const words = t.split(" ");
  return words
    .map((w, i) => (i > 0 && CAPITALISED.test(w.replace(/[:,;.]$/, "")) ? w.toLowerCase() : w))
    .join(" ")
    .slice(0, 120);
}

/** What the template slide is for, in the interpreter's words (the note before its "role:"); "" when none. */
export function purposeOf(slot: SlotMapping | undefined): string {
  const note = slot?.classic.note ?? "";
  if (!/\brole\s*:/i.test(note)) return "";
  const said = note
    .split(/\s*\brole\s*:/i)[0]!
    .trim()
    .replace(/\.$/, "");
  if (!said) return "";
  return (said[0]!.toLowerCase() + said.slice(1)).slice(0, 160);
}

/** The row title a seed gives: the job, then what the slide is for (the words Moe sees on the card). */
export function seedRowTitle(slot: SlotMapping): string {
  const job = jobTitleOf(slot.title);
  const purpose = purposeOf(slot);
  return (purpose ? `${job} — ${purpose}` : job).slice(0, 300);
}

/* ── the storyline: which template slides a deck of N rows keeps ─── */

export type Section =
  | "exec"
  | "context"
  | "analysis"
  | "options"
  | "recommendation"
  | "plan"
  | "appendix";
const ORDER: Section[] = [
  "exec",
  "context",
  "analysis",
  "options",
  "recommendation",
  "plan",
  "appendix",
];

/** Navigation and sign-off pages: never a content row, never in the library. */
export function isChrome(title: string): boolean {
  return /^(contents|table of contents|agenda|thank you|thanks|questions|q\s*&\s*a|contact( us)?|end)\b/i.test(
    title.replace(/^\d+\s*[·.:—–-]\s*/, "").trim()
  );
}

export function sectionOf(title: string): Section {
  const t = title.toLowerCase();
  if (/exec|summary|key (findings|messages)|at a glance/.test(t)) return "exec";
  if (/source|method|appendix|glossary|disclaimer|definition/.test(t)) return "appendix";
  if (/option|scenario|alternative/.test(t)) return "options";
  if (/recommend|why this|proposal|decision|investment|return|payback|business case/.test(t))
    return "recommendation";
  if (/implement|roadmap|\bplan\b|phase|mobilis|next step|operating model|governance|risk/.test(t))
    return "plan";
  if (/context|objective|background|scope|current state|situation|engagement|introduction/.test(t))
    return "context";
  return "analysis";
}

const isCoverSlot = (s: SlotMapping) =>
  /^cover$/i.test(s.title.trim()) ||
  /\brole\s*:\s*cover\b/i.test(s.classic.note) ||
  (s.n === 1 && /cover\/title|cover slide/i.test(s.classic.note));

/** The template's content slides (no cover, no contents or thank-you page), in its order. */
export function contentSlotsOf(slots: readonly SlotMapping[]): SlotMapping[] {
  return slots.filter((s) => !isCoverSlot(s) && !isChrome(s.title));
}

/**
 * The slides a deck of `max` rows keeps, in the template's order: the first slide of every section present (exec,
 * context, analysis, options, recommendation, plan, appendix), then more from each section in turn: a section's claim
 * (role thesis) first, then a slide with an exhibit of its own, then plain points.
 */
export function storylineOf(slots: readonly SlotMapping[], max = 12): SlotMapping[] {
  const content = contentSlotsOf(slots);
  if (content.length <= max) return content;
  const bySection = new Map<Section, SlotMapping[]>();
  for (const s of content) {
    const k = sectionOf(s.title);
    bySection.set(k, [...(bySection.get(k) ?? []), s]);
  }
  const queues = ORDER.filter((k) => bySection.has(k)).map((k) => {
    const [first, ...rest] = bySection.get(k)!;
    // A section's claim (role thesis) first, then a slide with an exhibit of its own, then plain points.
    const rank = (s: SlotMapping) =>
      /\brole\s*:\s*thesis\b/i.test(s.classic.note)
        ? 0
        : (s.classic.blocks ?? []).some((b) => b !== "points")
          ? 1
          : 2;
    return [first!, ...rest.sort((a, z) => rank(a) - rank(z) || a.n - z.n)];
  });
  const kept = new Set<SlotMapping>();
  while (kept.size < max && queues.some((q) => q.length)) {
    for (const q of queues) {
      const next = q.shift();
      if (next) kept.add(next);
      if (kept.size >= max) break;
    }
  }
  return content.filter((s) => kept.has(s));
}

/* ── the library the planner picks from ─────────────────────────── */

export type LibrarySlide = {
  id: string;
  n: number;
  title: string;
  skeleton?: PlannedSlide["skeleton"];
  blocks?: BlockType[];
  needs?: string;
  /** The template slide's own section label as written (a framed deck's eyebrow). */
  eyebrow?: string;
};

/** The record's template slides as the planner's library; empty for a record seeded before it (no slide numbers). */
export function libraryOf(
  rec:
    | { slides: readonly (Omit<LabTemplateRecord["slides"][number], "i"> & { i?: number })[] }
    | undefined
    | null
): LibrarySlide[] {
  return (rec?.slides ?? [])
    .filter((s) => typeof s.n === "number" && s.n > 0)
    .map((s) => ({
      id: `t${s.n}`,
      n: s.n!,
      title: s.title,
      ...(s.skeleton ? { skeleton: s.skeleton } : {}),
      ...(s.blocks?.length ? { blocks: s.blocks } : {}),
      ...(s.needs ? { needs: s.needs } : {}),
      ...(s.eyebrow ? { eyebrow: s.eyebrow } : {}),
    }));
}

const layoutWords = (s: { skeleton?: string; blocks?: readonly string[] }) =>
  [s.skeleton, ...(s.blocks ?? [])].filter(Boolean).join(" + ") || "any layout";

/** The planning call's lab lines: the library, the rule, and the plan entry's shape with tpl and why. */
export function labLibraryPrompt(library: readonly LibrarySlide[]): {
  block: string;
  rule: string;
  shapeExtra: string;
} {
  const lines = library.map(
    (s) =>
      `${s.id} · ${s.title} · ${layoutWords(s)}${s.needs ? ` · for: ${s.needs.replace(/\s*\brole\s*:.*$/i, "").slice(0, 160)}` : ""}`
  );
  return {
    block: `THE ANALYST'S TEMPLATE: its slides, each a job a slide can do (id · job · its layout · what it is for). The deck follows the template where a row does one of these jobs:\n${lines.join("\n")}`,
    rule: "- tpl: the id of the template slide whose job this row does, judged by what the row says (not its position), or \"none\" when no template slide fits. Draw the row in that slide's layout unless the row's material does not fit it. When you pick none, or depart from the picked slide's layout, say why in one line (why).",
    shapeExtra: ',"tpl":"t4","why":"…"',
  };
}

/**
 * The planner's picks, checked by code: an id the library does not hold is dropped (recorded in why). For the forced
 * arm only, the picked slide's layout is drawn; otherwise the plan stands as the planner made it.
 */
export function checkPicks(
  planned: PlannedSlide[],
  library: readonly LibrarySlide[],
  force = false
): PlannedSlide[] {
  const byId = new Map(library.map((s) => [s.id, s]));
  return planned.map((p) => {
    if (!p) return p;
    const tpl = p.tpl;
    if (tpl && tpl !== "none" && !byId.has(tpl)) {
      const { tpl: _gone, ...rest } = p;
      void _gone;
      return {
        ...rest,
        why: `picked ${tpl}, which the template does not have${p.why ? `; ${p.why}` : ""}`.slice(
          0,
          240
        ),
      };
    }
    const picked = tpl && tpl !== "none" ? byId.get(tpl) : undefined;
    if (!force || !picked || (!picked.skeleton && !picked.blocks?.length)) return p;
    const skeleton = picked.skeleton ?? p.skeleton;
    const blocks = (picked.blocks?.length ? picked.blocks : p.blocks).slice(
      0,
      skeleton === "two" ? 2 : 1
    );
    return { ...p, skeleton, blocks };
  });
}

/* ── grading the drawn slides against their picks ───────────────── */

const norm = (b: string) =>
  b
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

/** A filled slide's drawn layout: its skeleton and block types, as the file holds them. */
export function drawnLayout(filled: unknown): { skeleton: string; blocks: string[] } | null {
  if (!filled || typeof filled !== "object") return null;
  const o = filled as Record<string, unknown>;
  const body = Array.isArray(o.blocks) ? o.blocks : o.block ? [o.block] : [];
  const blocks = body
    .map((b) => (b && typeof b === "object" ? (b as { type?: unknown }).type : undefined))
    .filter((t): t is string => typeof t === "string")
    .map(norm)
    .filter((t) => (BLOCK_TYPES as readonly string[]).includes(t));
  const skeleton = typeof o.skeleton === "string" ? o.skeleton : "";
  return { skeleton, blocks };
}

export type PickRow = LabVerifyRow & {
  tpl: string | null;
  pickedTitle?: string;
  drawn: { skeleton: string; blocks: string[] };
  grade: "met" | "partly" | "not" | "none";
};

/** Each drawn slide against the template slide it picked (slide numbers count the cover as 1). */
export function gradeByPick(input: {
  slides: readonly { planned: PlannedSlide; slide: unknown }[];
  library: readonly LibrarySlide[];
  forced?: boolean;
  thin?: (planned: PlannedSlide, filled: unknown) => { thin: boolean; note?: string };
}): PickRow[] {
  const byId = new Map(input.library.map((s) => [s.id, s]));
  return input.slides.map(({ planned, slide }, i) => {
    const drawn = drawnLayout(slide) ?? { skeleton: planned.skeleton, blocks: [...planned.blocks] };
    const picked = planned.tpl && planned.tpl !== "none" ? byId.get(planned.tpl) : undefined;
    const expected = {
      ...(picked?.skeleton ? { skeleton: picked.skeleton } : {}),
      ...(picked?.blocks?.length ? { blocks: [...picked.blocks] } : {}),
    };
    const skOk = !expected.skeleton || expected.skeleton === drawn.skeleton;
    const want = (expected.blocks ?? []).map(norm);
    const blockOk = !want.length || want.some((b) => drawn.blocks.includes(b));
    const grade: PickRow["grade"] = !picked
      ? "none"
      : skOk && blockOk
        ? "met"
        : skOk || blockOk
          ? "partly"
          : "not";
    const matched = grade === "met";
    const departed = !matched;
    const reasonGiven = departed && !!planned.why?.trim();
    const t = input.thin?.(planned, slide) ?? { thin: false };
    return {
      slide: i + 2,
      ...(picked ? { title: picked.title } : {}),
      tpl: picked ? picked.id : planned.tpl === "none" ? "none" : null,
      ...(picked ? { pickedTitle: picked.title } : {}),
      expected,
      planned: {
        skeleton: planned.skeleton,
        blocks: [...planned.blocks],
        ...(planned.why ? { why: planned.why } : {}),
      },
      drawn,
      grade,
      matched,
      departed,
      reasonGiven,
      thin: t.thin,
      ...(t.note ? { thinNote: t.note } : {}),
      ...(input.forced ? { forced: true } : {}),
    };
  });
}

/** How much of the template's library the deck used: the ids picked at least once, and their share. */
export function coverageOf(
  rows: readonly Pick<PickRow, "tpl">[],
  library: readonly LibrarySlide[]
): { used: string[]; share: number; library: number } {
  const ids = new Set(library.map((s) => s.id));
  const used = [...new Set(rows.map((r) => r.tpl).filter((t): t is string => !!t && ids.has(t)))];
  return {
    used,
    share: library.length ? Math.round((used.length / library.length) * 100) / 100 : 0,
    library: library.length,
  };
}

/** Lab slide fields for the record's library from a slot (layout as the compile mapped it, the job, what it needs). */
export function librarySlideFields(slot: SlotMapping): {
  n: number;
  title: string;
  skeleton?: PlannedSlide["skeleton"];
  blocks?: BlockType[];
  needs?: string;
} {
  const skeleton = asLabSkeleton(slot.classic.skeleton);
  const blocks = asLabBlocks(slot.classic.blocks);
  const purpose = purposeOf(slot);
  return {
    n: slot.n,
    title: jobTitleOf(slot.title),
    ...(skeleton ? { skeleton } : {}),
    ...(blocks ? { blocks } : {}),
    ...(purpose ? { needs: purpose } : {}),
  };
}
