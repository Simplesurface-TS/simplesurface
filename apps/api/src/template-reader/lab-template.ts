/**
 * Lab-only: one template record carried compile → seed → Research → Make.
 * Planner sees each slide's layout as a default (may depart); code verifies, never overrides —
 * unless labForceLayout (third arm: force as before, for cost-of-forcing comparison).
 */

import { createHash } from "node:crypto";
import { BLOCK_TYPES, type BlockType } from "@simplesurface/shared/design";
import type { OutlineIn } from "../document-agents/deck-material.js";
import type { PlannedSlide } from "../slide-maker/prompts.js";
import { asLabBlocks, asLabSkeleton } from "./lab-layout.js";
import { contentSlotsOf, librarySlideFields } from "./lab-structure.js";
import type { SlotMapping } from "./types.js";

const SKELETONS = new Set<PlannedSlide["skeleton"]>(["panel", "full", "two", "summary"]);

/** One content slide's job in the template (after the cover). */
export type LabTemplateSlide = {
  /** 1-based content index after cover (matches outline row order). */
  i: number;
  /**
   * The template slide's own number (library records, lab-structure.ts): the planner picks it as `t<n>` by meaning.
   * Absent on records seeded before the library: their slides are row defaults by index, as before.
   */
  n?: number;
  title: string;
  skeleton?: PlannedSlide["skeleton"];
  blocks?: BlockType[];
  message?: string;
  /** Evidence / fit ask for the planner. */
  needs?: string;
  /** The template slide's own section label as written ("01 · ENGAGEMENT"; template-frame.ts), for a framed eyebrow. */
  eyebrow?: string;
};

/** Deck-level template: layouts, message kinds, evidence asks, look tokens, house rules. */
export type LabTemplateRecord = {
  name: string;
  theme?: Record<string, string>;
  /** The template's frame tokens (template-frame.ts, frameV): title, label, rules, footer, cover. Absent: classic's. */
  frame?: Record<string, string>;
  houseRules?: string[];
  slides: LabTemplateSlide[];
};

export type LabVerifyRow = {
  slide: number;
  title?: string;
  expected: { skeleton?: string; blocks?: string[] };
  planned: {
    skeleton: string;
    blocks: string[];
    followed?: boolean;
    why?: string;
  };
  matched: boolean;
  departed: boolean;
  reasonGiven: boolean;
  thin: boolean;
  thinNote?: string;
  forced?: boolean;
};

/** Build the one template record from a compile (slots + theme + disciplines). */
export function labTemplateFromCompile(input: {
  name: string;
  slots: SlotMapping[];
  themeTokens?: Record<string, string>;
  frameTokens?: Record<string, string>;
  disciplines?: string[];
  corePrinciple?: string | null;
}): LabTemplateRecord {
  // The template's library: every content slide (no cover, contents or thank-you page), each by its own number, its
  // job, its layout and what it is for; the planner picks from it by meaning (lab-structure.ts).
  const slides: LabTemplateSlide[] = contentSlotsOf(input.slots).map((slot, k) => {
    const f = librarySlideFields(slot);
    return {
      i: k + 1,
      ...f,
      title: f.title.slice(0, 300),
      ...(slot.classic.message ? { message: slot.classic.message } : {}),
      ...(f.needs ? { needs: f.needs.slice(0, 400) } : {}),
      ...(slot.eyebrow?.trim() ? { eyebrow: slot.eyebrow.trim().slice(0, 80) } : {}),
    };
  });
  const houseRules = [
    ...(input.corePrinciple ? [input.corePrinciple] : []),
    ...(input.disciplines ?? []),
  ]
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);
  return {
    name: input.name.slice(0, 120),
    ...(input.themeTokens && Object.keys(input.themeTokens).length
      ? { theme: input.themeTokens }
      : {}),
    ...(input.frameTokens && Object.keys(input.frameTokens).length
      ? { frame: stringTokens(input.frameTokens, 32) }
      : {}),
    ...(houseRules.length ? { houseRules } : {}),
    slides,
  };
}

/** The record as one card-comparison key: its name and a hash of its content (look, slides, rules). */
export function labRecordKey(rec: LabTemplateRecord): string {
  const hash = createHash("sha256").update(JSON.stringify(rec)).digest("hex").slice(0, 12);
  return `${rec.name}#${hash}`;
}

/** A flat string-token record (look or frame), capped: string values only, short keys and values, `max` entries. */
function stringTokens(raw: unknown, max: number): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>)
      .filter(([, v]) => typeof v === "string")
      .map(([k, v]) => [k.slice(0, 40), String(v).slice(0, 80)])
      .slice(0, max)
  );
}

/** Cap for JSON on answers / hints. */
export const LAB_TEMPLATE_MAX = 24_000;

export function capLabTemplate(raw: unknown): LabTemplateRecord | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const name = typeof o.name === "string" ? o.name.trim().slice(0, 120) : "";
  if (!name || !Array.isArray(o.slides)) return undefined;
  const slides: LabTemplateSlide[] = [];
  for (const s of o.slides.slice(0, 80)) {
    if (!s || typeof s !== "object" || Array.isArray(s)) continue;
    const r = s as Record<string, unknown>;
    const title = typeof r.title === "string" ? r.title.trim().slice(0, 300) : "";
    if (!title) continue;
    const skeleton = asLabSkeleton(r.skeleton);
    const blocks = asLabBlocks(r.blocks);
    const message = typeof r.message === "string" ? r.message.trim().slice(0, 40) : undefined;
    const needs = typeof r.needs === "string" ? r.needs.trim().slice(0, 400) : undefined;
    const n =
      typeof r.n === "number" && Number.isInteger(r.n) && r.n > 0 && r.n <= 500 ? r.n : undefined;
    const eyebrow = typeof r.eyebrow === "string" ? r.eyebrow.trim().slice(0, 80) : undefined;
    slides.push({
      i: slides.length + 1,
      ...(n ? { n } : {}),
      title,
      ...(skeleton ? { skeleton } : {}),
      ...(blocks ? { blocks } : {}),
      ...(message ? { message } : {}),
      ...(needs ? { needs } : {}),
      ...(eyebrow ? { eyebrow } : {}),
    });
  }
  if (!slides.length) return undefined;
  const theme = stringTokens(o.theme, 20);
  const frame = stringTokens(o.frame, 32);
  const houseRules = Array.isArray(o.houseRules)
    ? o.houseRules
        .filter((x): x is string => typeof x === "string" && !!x.trim())
        .map((x) => x.trim().slice(0, 300))
        .slice(0, 12)
    : undefined;
  const rec: LabTemplateRecord = {
    name,
    ...(theme && Object.keys(theme).length ? { theme } : {}),
    ...(frame && Object.keys(frame).length ? { frame } : {}),
    ...(houseRules?.length ? { houseRules } : {}),
    slides,
  };
  if (JSON.stringify(rec).length > LAB_TEMPLATE_MAX) {
    return { ...rec, slides: rec.slides.slice(0, 40) };
  }
  return rec;
}

/** Apply template slide fields onto OutlineIn rows by index when the row omits them. */
export function applyLabTemplateToOutline(
  outline: OutlineIn[],
  template: LabTemplateRecord | undefined
): OutlineIn[] {
  if (!template?.slides.length) return outline;
  // A library record is picked from by meaning at Make (lab-structure.ts), never laid onto rows by position.
  if (template.slides.some((s) => typeof s.n === "number")) return outline;
  return outline.map((row, i) => {
    const t = template.slides[i];
    if (!t) return row;
    return {
      ...row,
      ...(!row.labSkeleton && t.skeleton ? { labSkeleton: t.skeleton } : {}),
      ...(!row.labBlocks?.length && t.blocks?.length ? { labBlocks: t.blocks } : {}),
      ...(!row.labNeeds?.trim() && t.needs?.trim() ? { labNeeds: t.needs } : {}),
      ...(!row.message && t.message ? { message: t.message as OutlineIn["message"] } : {}),
    };
  });
}

/** Merge template record (and row lab fields) from the replaced open card when the successor omits them. */
export function mergeLabTemplateHints(
  prior: { labTemplate?: LabTemplateRecord; outline?: OutlineIn[] } | undefined,
  next: { labTemplate?: LabTemplateRecord; outline?: OutlineIn[] }
): { labTemplate?: LabTemplateRecord; outline?: OutlineIn[] } {
  const labTemplate = next.labTemplate ?? prior?.labTemplate;
  const outline =
    next.outline?.length && prior?.outline?.length
      ? next.outline.map((row, i) => {
          const p = prior.outline![i];
          if (!p) return row;
          return {
            ...row,
            ...(!row.labSkeleton && p.labSkeleton ? { labSkeleton: p.labSkeleton } : {}),
            ...(!row.labBlocks?.length && p.labBlocks?.length ? { labBlocks: p.labBlocks } : {}),
            ...(!row.labNeeds?.trim() && p.labNeeds?.trim() ? { labNeeds: p.labNeeds } : {}),
          };
        })
      : next.outline;
  const withTemplate = outline ? applyLabTemplateToOutline(outline, labTemplate) : outline;
  return {
    ...(labTemplate ? { labTemplate } : {}),
    ...(withTemplate ? { outline: withTemplate } : {}),
  };
}

export function layoutMatches(
  planned: { skeleton?: string; blocks?: string[] },
  expected: { skeleton?: string; blocks?: string[] } | undefined
): boolean {
  if (!expected) return true;
  const wantSk = (expected.skeleton ?? "").trim().toLowerCase();
  const gotSk = (planned.skeleton ?? "").trim().toLowerCase();
  if (wantSk && wantSk !== gotSk) return false;
  const wantBlocks = (expected.blocks ?? []).map((b) =>
    b
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_")
  );
  if (!wantBlocks.length) return true;
  const gotBlocks = (planned.blocks ?? []).map((b) =>
    b
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_")
  );
  return (
    wantBlocks.some((w) => gotBlocks.includes(w)) ||
    (gotBlocks[0] != null && wantBlocks.includes(gotBlocks[0]!))
  );
}

const CHART_BLOCKS = new Set([
  "column",
  "bar_ranked",
  "line",
  "donut",
  "stacked",
  "waterfall",
  "scatter",
]);

/** Thin / empty heuristics on a filled slide JSON (never throws). */
export function thinOfFilledSlide(
  planned: { blocks?: string[] },
  filled: unknown
): { thin: boolean; note?: string } {
  const blocks = planned.blocks ?? [];
  if (!filled || typeof filled !== "object") {
    return { thin: true, note: "no filled slide" };
  }
  const slide = filled as Record<string, unknown>;
  const body = Array.isArray(slide.blocks)
    ? slide.blocks
    : Array.isArray(slide.block)
      ? [slide.block]
      : [];
  if (!body.length && blocks.length) {
    return { thin: true, note: "empty panel / no blocks filled" };
  }
  for (const b of body) {
    if (!b || typeof b !== "object") continue;
    const o = b as Record<string, unknown>;
    const type = typeof o.type === "string" ? o.type : "";
    if (CHART_BLOCKS.has(type)) {
      const series = Array.isArray(o.series) ? o.series : [];
      const items = Array.isArray(o.items) ? o.items : [];
      const parts = Array.isArray(o.parts) ? o.parts : [];
      const points = series.flatMap((s) =>
        s && typeof s === "object" && Array.isArray((s as { points?: unknown }).points)
          ? ((s as { points: unknown[] }).points ?? [])
          : []
      );
      const values = series.flatMap((s) =>
        s && typeof s === "object" && Array.isArray((s as { values?: unknown }).values)
          ? ((s as { values: unknown[] }).values ?? [])
          : []
      );
      const n = Math.max(points.length, values.length, items.length, parts.length);
      if (n < 2) return { thin: true, note: `chart ${type} has fewer than 2 values` };
    }
    if (type === "points" || type === "kpi_tiles") {
      const items = Array.isArray(o.items) ? o.items : Array.isArray(o.tiles) ? o.tiles : [];
      if (!items.length) return { thin: true, note: `${type || "block"} empty` };
    }
    if (type === "table") {
      const rows = Array.isArray(o.rows) ? o.rows : [];
      if (!rows.length) return { thin: true, note: "table empty" };
    }
  }
  // Planned a known block but fill returned nothing usable of that type.
  if (
    blocks.some((b) => (BLOCK_TYPES as readonly string[]).includes(b)) &&
    !body.some(
      (b) =>
        b &&
        typeof b === "object" &&
        typeof (b as { type?: unknown }).type === "string" &&
        blocks.includes(String((b as { type: string }).type))
    ) &&
    body.length === 0
  ) {
    return { thin: true, note: "block with nothing behind it" };
  }
  return { thin: false };
}

/** Verify planned slides vs template defaults (and optional filled slides for thin). */
export function verifyLabPlan(input: {
  planned: PlannedSlide[];
  template?: LabTemplateRecord;
  filled?: unknown[];
  forced?: boolean;
}): LabVerifyRow[] {
  const slides = input.template?.slides ?? [];
  const n = Math.max(input.planned.length, slides.length);
  const rows: LabVerifyRow[] = [];
  for (let i = 0; i < n; i++) {
    const p = input.planned[i];
    const t = slides[i];
    const slide = i + 2;
    const expected = {
      ...(t?.skeleton ? { skeleton: t.skeleton } : {}),
      ...(t?.blocks?.length ? { blocks: t.blocks } : {}),
    };
    if (!p) {
      rows.push({
        slide,
        title: t?.title,
        expected,
        planned: { skeleton: "", blocks: [] },
        matched: false,
        departed: true,
        reasonGiven: false,
        thin: true,
        thinNote: "no planned slide",
        ...(input.forced ? { forced: true } : {}),
      });
      continue;
    }
    const matched = layoutMatches(p, t ? expected : undefined);
    const departed = !matched;
    const reasonGiven = departed && !!(p.why && p.why.trim());
    const thinCheck = thinOfFilledSlide(p, input.filled?.[i]);
    rows.push({
      slide,
      title: t?.title,
      expected,
      planned: {
        skeleton: p.skeleton,
        blocks: p.blocks,
        ...(p.followed !== undefined ? { followed: p.followed } : {}),
        ...(p.why ? { why: p.why.slice(0, 240) } : {}),
      },
      matched: input.forced ? true : matched,
      departed: input.forced ? false : departed,
      reasonGiven: input.forced ? false : reasonGiven,
      thin: thinCheck.thin,
      ...(thinCheck.note ? { thinNote: thinCheck.note } : {}),
      ...(input.forced ? { forced: true } : {}),
    });
  }
  return rows;
}

export function summarizeLabVerify(rows: LabVerifyRow[]): {
  n: number;
  followedShare: number;
  departed: number;
  departedWithReason: number;
  departedWithoutReason: number;
  thin: number;
} {
  const n = rows.length || 1;
  const followed = rows.filter((r) => r.matched).length;
  const departed = rows.filter((r) => r.departed).length;
  const departedWithReason = rows.filter((r) => r.departed && r.reasonGiven).length;
  const departedWithoutReason = rows.filter((r) => r.departed && !r.reasonGiven).length;
  const thin = rows.filter((r) => r.thin).length;
  return {
    n: rows.length,
    followedShare: followed / n,
    departed,
    departedWithReason,
    departedWithoutReason,
    thin,
  };
}

/** Human line for the planner: template layout as default for this row. */
export function labLayoutDefaultLine(row: {
  labSkeleton?: string;
  labBlocks?: string[];
  labNeeds?: string;
}): string {
  const sk = row.labSkeleton?.trim();
  const blocks = (row.labBlocks ?? []).filter(Boolean);
  if (!sk && !blocks.length && !row.labNeeds?.trim()) return "";
  const layout = [sk, ...blocks].filter(Boolean).join(" + ") || "the template's layout";
  const base = `This slide's layout in the template: ${layout}. Use it unless the material doesn't fit; if you depart, say why in one line (followed/why).`;
  const needs = row.labNeeds?.trim();
  return needs ? `${base} Evidence to honour: ${needs}` : base;
}

export function skeletonSetHas(s: string): s is PlannedSlide["skeleton"] {
  return SKELETONS.has(s as PlannedSlide["skeleton"]);
}
