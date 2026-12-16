// Report blueprints (slice 3): one table-of-contents template per report type. A blueprint is a
// list of section patterns in their typical order; a plan (plan/shape.ts) chooses sections from
// it, adapts their words to the brief, and fills the slots. Code, never the model, holds a plan
// to its blueprint: only these section ids, every core section present, this order.
//
// Slots a pattern may use: {subject} (what the report is about: "electric two-wheelers",
// "containerboard", "Vietnam"), {region}, {period}, {currency}.
import { z } from "zod";

export const REPORT_TYPES = ["market", "category", "country"] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

/** The kinds of source a section usually draws on: the plan's "where the values come from". */
export const SOURCE_KINDS = [
  "official_statistics",
  "industry_bodies",
  "company_filings",
  "trade_press",
  "trade_data",
  "price_reporting",
  "government_policy",
  "multilaterals",
] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export const SOURCE_KIND_LABEL: Record<SourceKind, string> = {
  official_statistics: "Official statistics",
  industry_bodies: "Industry bodies",
  company_filings: "Company filings",
  trade_press: "Trade press",
  trade_data: "Customs and trade data",
  price_reporting: "Price reporting",
  government_policy: "Government and regulators",
  multilaterals: "IMF, World Bank and OECD",
};

export const SLOTS = ["subject", "region", "period", "currency"] as const;
export type Slot = (typeof SLOTS)[number];
export type Scope = Record<Slot, string>;

export type SectionPattern = {
  /** The section's id in every outline made from this blueprint. */
  id: string;
  title: string;
  /** What the section covers, 2–5 parts (joined with "; " in an outline). */
  covers: string[];
  /** Tables the section usually carries, at most 2. */
  tables: string[];
  /** The figures a section of this kind states, 3–8. */
  figures: string[];
  /** Core sections are in every plan of this type; optional ones only when the brief calls for them. */
  core: boolean;
  /** Where its numbers usually come from. */
  sources: SourceKind[];
  /** Words that put an analyst's must-have into this section ("price", "tariff", "share"). */
  keywords: string[];
};

export type Blueprint = {
  type: ReportType;
  label: string;
  /** One line the model reads to pick a type. */
  description: string;
  /** In typical order. */
  sections: SectionPattern[];
};

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SLOT_RE = /\{([a-zA-Z]+)\}/g;
const text = z.string().trim().min(1);

/** Every {slot} used is one of SLOTS. */
const slotted = text.refine(
  (s) => [...s.matchAll(SLOT_RE)].every((m) => (SLOTS as readonly string[]).includes(m[1]!)),
  { message: `only the slots ${SLOTS.map((s) => `{${s}}`).join(", ")} may be used` }
);

const patternSchema = z
  .object({
    id: z.string().regex(ID),
    title: slotted.refine((s) => s.length <= 90, "a title is at most 90 characters"),
    covers: z
      .array(slotted.refine((s) => !s.includes(";"), "a covers part has no ';'"))
      .min(2)
      .max(5),
    tables: z.array(slotted).max(2),
    figures: z.array(slotted).min(3).max(8),
    core: z.boolean(),
    sources: z.array(z.enum(SOURCE_KINDS)).min(1).max(4),
    keywords: z.array(text).min(2),
  })
  .strict();

export const blueprintSchema = z
  .object({
    type: z.enum(REPORT_TYPES),
    label: text,
    description: text,
    sections: z.array(patternSchema).min(6),
  })
  .strict()
  .superRefine((b, ctx) => {
    const ids = new Set<string>();
    for (const s of b.sections) {
      if (ids.has(s.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `section id '${s.id}' is repeated` });
      }
      ids.add(s.id);
    }
    if (b.sections.filter((s) => s.core).length < 3) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "a blueprint has at least 3 core sections",
      });
    }
    if (!b.sections.some((s) => !s.core)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "a blueprint has optional sections" });
    }
  });

/** Fills a pattern's slots; an empty slot value leaves no stray spaces or dangling commas. */
export function fillSlots(pattern: string, scope: Scope): string {
  return pattern
    .replace(SLOT_RE, (_, name: string) => scope[name as Slot] ?? "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s+,/g, ",")
    .replace(/,\s*,/g, ",")
    .replace(/,\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}
