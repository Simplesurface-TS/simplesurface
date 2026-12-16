// Whole-report outlines (slice 2): `reports/<id>.report.json`, one file per report, each a title, a
// brief, the report's scope and its sections in order. A free-form run of an outline writes every
// section through the same section pipeline a single plan uses (section.ts), each section's brief
// built here: the outline's title and brief, the section's own spec, the outline's scope.
//
// The files are copied into dist/free-form/reports by scripts/copy-skill-assets.mjs (tsc copies
// only .ts); a file that does not validate throws with its name, so a bad outline fails the tests
// and the build's own check instead of reaching a run.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { SECTION_MAX_WORDS } from "./brief.js";
import type { SectionRequest } from "./section.js";

export const REPORTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "reports");
const SUFFIX = ".report.json";

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const text = z.string().trim().min(1);

const sectionSchema = z
  .object({
    id: z.string().regex(ID, "a section id is lowercase words joined by hyphens"),
    title: text,
    covers: text,
    tables_wanted: z.array(text).default([]),
    must_include: z.array(text).default([]),
  })
  .strict();

const outlineSchema = z
  .object({
    id: z.string().regex(ID, "an outline id is lowercase words joined by hyphens"),
    title: text,
    brief: text,
    region: text.optional(),
    period: text.optional(),
    currency: text.optional(),
    sections: z.array(sectionSchema).min(1),
  })
  .strict()
  .superRefine((o, ctx) => {
    const seen = new Set<string>();
    for (const s of o.sections) {
      if (seen.has(s.id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `section id '${s.id}' is repeated` });
      }
      seen.add(s.id);
    }
  });

export type Outline = z.infer<typeof outlineSchema>;
export type OutlineSection = Outline["sections"][number];

/** Parses one outline, throwing a plain message that names what is wrong. */
export function parseOutline(raw: unknown, source = "outline"): Outline {
  const parsed = outlineSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(top)"}: ${i.message}`)
      .join("; ");
    throw new Error(`${source} is not a valid report outline: ${issues}`);
  }
  return parsed.data;
}

function readOutline(dir: string, file: string): Outline {
  const outline = parseOutline(JSON.parse(readFileSync(join(dir, file), "utf8")), file);
  if (`${outline.id}${SUFFIX}` !== file) {
    throw new Error(`${file} is not a valid report outline: its id is '${outline.id}'`);
  }
  return outline;
}

/** Every outline in reports/, by id. */
export function listOutlines(dir: string = REPORTS_DIR): Outline[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(SUFFIX))
    .sort()
    .map((f) => readOutline(dir, f));
}

export function isOutlineId(id: string, dir: string = REPORTS_DIR): boolean {
  return ID.test(id) && existsSync(join(dir, `${id}${SUFFIX}`));
}

export function loadOutlineById(id: string, dir: string = REPORTS_DIR): Outline {
  if (!isOutlineId(id, dir)) throw new Error(`unknown report outline '${id}'`);
  return readOutline(dir, `${id}${SUFFIX}`);
}

/** One section's request to the research loop: the outline's title, brief and scope, the
 *  section's own title and spec. */
export function sectionRequestFromOutline(
  outline: Outline,
  section: OutlineSection
): SectionRequest {
  return {
    brief: outline.brief,
    section_title: section.title,
    section_spec: {
      covers: section.covers,
      tables_wanted: section.tables_wanted,
      must_include: section.must_include,
    },
    report_title: outline.title,
    ...(outline.region ? { region: outline.region } : {}),
    ...(outline.period ? { period: outline.period } : {}),
    ...(outline.currency ? { currency: outline.currency } : {}),
    max_words: SECTION_MAX_WORDS,
    include_pages: true,
  };
}
