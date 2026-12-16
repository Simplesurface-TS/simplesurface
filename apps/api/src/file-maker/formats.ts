/**
 * What each output format brings to the loop: its skill, the box checks, the file type. Excel is built here; slides
 * are the slide maker's hook: it adds `pptx` with its skill (and box/pptx_checks.py in the box) and the loop, the box
 * and the job runner stay as they are.
 */
import type { BoxCheckKind, MakeFormat } from "./types.js";
import { defineTable } from "../moe-content/store.js";
import { boxAvailable } from "./box-health.js";
import { xlsxSkill } from "./skills/xlsx.js";

export type FormatSpec = {
  format: MakeFormat;
  ext: string;
  mime: string;
  checks: BoxCheckKind;
  skill: string;
  /** "workbook", "slides": how the prompt names the file. */
  noun: string;
};

const FORMATS: Partial<Record<MakeFormat, FormatSpec>> = {
  xlsx: {
    format: "xlsx",
    ext: "xlsx",
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    checks: "xlsx",
    // The store's read (skill:file-maker/xlsx), per prompt.
    get skill() {
      return xlsxSkill();
    },
    noun: "workbook",
  },
  // pptx: the slide maker registers it with registerFormat({ format: "pptx", checks: "pptx", skill, ... }).
};

export function formatSpec(format: MakeFormat): FormatSpec | null {
  return FORMATS[format] ?? null;
}

/** The slide maker's hook: adds (or replaces) a format's spec. */
export function registerFormat(spec: FormatSpec): void {
  FORMATS[spec.format] = spec;
}

/**
 * Formats the new maker builds on this server. Every one runs in the box, so none when this server has no box (Cloud
 * Run without FILE_BOX_URL) or its Cloud Run box does not answer (box-health.ts): then Moe's make_file does not list
 * them, and an offer or a start for one is refused.
 */
export function makerFormats(env: NodeJS.ProcessEnv = process.env): MakeFormat[] {
  if (!boxAvailable(env)) return [];
  return (Object.keys(FORMATS) as MakeFormat[]).filter((f) => !!FORMATS[f]);
}

/** A format the maker builds, but not on this server now: it has no box, or its box does not answer. */
export function needsMissingBox(format: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return !!FORMATS[format as MakeFormat] && !boxAvailable(env);
}

/**
 * What the analyst hears when the maker's format can't be made on this server (Moe relays it in one line). Editable on
 * the bench as prompt:make-file.NO_BOX; the tool description's "no Excel" line is prompt:make-file.SPEC separately.
 */
const NO_BOX = defineTable("prompt:make-file.NO_BOX", {
  xlsx: "XLSX files can't be made here yet.",
  other: "Those files can't be made here yet.",
});

export function noBoxText(format: string): string {
  const t = NO_BOX();
  return format === "xlsx" ? t.xlsx : t.other;
}
