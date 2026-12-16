// A plan made from a brief (slice 3): the outline a run writes, plus what the outline format has
// no room for: each section's blueprint facts (core or optional, the analyst's must-haves it
// carries) and the sections taken out, kept whole so one click puts them back.
// The web contract is ../PLANS-CONTRACT.md.
import { z } from "zod";
import type { Outline, OutlineSection } from "../outline.js";
import {
  AVAILABLE_FAMILY_IDS,
  FAMILIES,
  typeOfFamily,
  type AvailableFamilyId,
  type ReportType,
  type SourceKind,
} from "./blueprints/index.js";

export const MAX_MUST_HAVES = 12;
export const CURRENCIES = ["EUR", "USD", "INR"] as const;

const line = z.string().trim().min(1).max(300);

/** The composer's inputs, as the web sends them (POST /admin/plans/from-brief). */
export const planInputSchema = z
  .object({
    brief: z.string().trim().min(3).max(4000),
    family: z.enum(FAMILIES.map((f) => f.id) as [string, ...string[]]),
    mustHaves: z.array(z.string().max(300)).max(MAX_MUST_HAVES).default([]),
    regions: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
    period: line.optional(),
    currency: z.enum(CURRENCIES).nullable().optional(),
  })
  .strict();
export type PlanInput = z.infer<typeof planInputSchema>;

const isAvailableFamily = (id: string): id is AvailableFamilyId =>
  (AVAILABLE_FAMILY_IDS as string[]).includes(id);

/** What the planner works from: the inputs, with the family read as its report type. */
export type PlanRequest = {
  brief: string;
  type: ReportType;
  mustHaves: string[];
  /** Absent: decide from the brief. */
  region?: string;
  period?: string;
  currency?: string;
};

export function toPlanRequest(input: PlanInput): PlanRequest {
  if (!isAvailableFamily(input.family))
    throw new Error(`family '${input.family}' is not available`);
  const regions = input.regions.map((r) => r.trim()).filter(Boolean);
  return {
    brief: input.brief,
    type: typeOfFamily(input.family),
    mustHaves: cleanMustHaves(input.mustHaves),
    ...(regions.length ? { region: regions.join(", ") } : {}),
    ...(input.period?.trim() ? { period: input.period.trim() } : {}),
    ...(input.currency ? { currency: input.currency } : {}),
  };
}

const planUpdateSchema = z
  .object({
    brief: z.string().trim().min(3).max(4000).optional(),
    family: z.enum(FAMILIES.map((f) => f.id) as [string, ...string[]]).optional(),
    mustHaves: z.array(z.string().max(300)).max(MAX_MUST_HAVES).optional(),
    regions: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    period: line.nullable().optional(),
    currency: z.enum(CURRENCIES).nullable().optional(),
  })
  .strict();
export type PlanUpdate = z.infer<typeof planUpdateSchema>;

/** The inputs after an update: a field sent replaces the one before; null clears period/currency. */
export function mergeInput(before: PlanInput, update: PlanUpdate): PlanInput {
  const next: PlanInput = { ...before };
  if (update.brief !== undefined) next.brief = update.brief;
  if (update.family !== undefined) next.family = update.family;
  if (update.mustHaves !== undefined) next.mustHaves = update.mustHaves;
  if (update.regions !== undefined) next.regions = update.regions;
  if (update.period !== undefined) {
    if (update.period === null) delete next.period;
    else next.period = update.period;
  }
  if (update.currency !== undefined) next.currency = update.currency;
  return next;
}

/** The analyst's must-haves, trimmed, empties and repeats (any case) removed, in their order. */
export function cleanMustHaves(list: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list ?? []) {
    const t = raw.trim().replace(/\s+/g, " ");
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}

export type SectionMeta = {
  id: string;
  core: boolean;
  /** The analyst's must-haves this section carries, verbatim (also in its must_include). */
  mustHaves: string[];
  sources: SourceKind[];
};

export type CutSection = {
  sectionId: string;
  title: string;
  reason: string;
  /** "you": Cut, Shorter or Change the shape; "scan": the quick pass. */
  by: "you" | "scan";
  section: OutlineSection;
  meta: SectionMeta;
};

export type PlanState = {
  type: ReportType;
  subject: string;
  /** The outline a run writes: only the kept sections, in blueprint order. */
  outline: Outline;
  /** One per outline section, same order. */
  meta: SectionMeta[];
  /** Sections taken out (Cut, Shorter, a change, the quick pass), restorable. */
  cut: CutSection[];
};

export type Quote = {
  sections: number;
  /** Tables the sections ask for. */
  tables: number;
  /** The analyst's must-haves. */
  mustHaves: number;
  minutes: { low: number; high: number };
  usd: { low: number; expected: number; high: number };
  /** Null until the rate is set. */
  credits: { low: number; high: number } | null;
  sourceMix: { kind: SourceKind; label: string; sections: number }[];
  /** The high estimate passes the run's cap: the run stops starting sections there. */
  mayHitCap: boolean;
};

type PlanVersion = PlanState & {
  version: number;
  at: string;
  /** What made this version: "from-brief", "update", "shorter", "shape", "cut", "restore", "scan". */
  change: string;
  instruction?: string;
  /** The model's last reply this plan was built from: an update without a new brief applies the
   *  blueprint again to it, with no model call. */
  modelReply: unknown;
  quote: Quote;
};
