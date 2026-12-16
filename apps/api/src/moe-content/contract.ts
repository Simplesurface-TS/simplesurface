/**
 * The content store's contract tests (design §4). Pure: no I/O. They run on every draft save (results stored with the
 * value's hash) and again on the server at publish, where that run decides.
 *
 * A failure blocks publish; a warning (`warn: true`) doesn't. A size or secret failure is "hard": the draft save
 * returns 422 and stores nothing. What the checks block on is what code must hold (a value that parses, the 32 KB
 * ceiling, placeholders, table shape, secrets, the spend caps); how the text reads (markdown, length against the
 * default, a list's length, anchors, the depth order) only warns, because the analyst can steer it from the bench.
 */

import {
  BUDGET_ORDERED_DEPTHS,
  BUDGET_TIERS,
  ContentValueSchema,
  MONEY_KEYS,
  budgetKey,
  budgetKeyParts,
  cannotContradictions,
  contentKeyMeta,
  turnBoundaryUsdOf,
  type BudgetTier,
  type ContentKeyMeta,
  type ContentTestResult,
} from "@simplesurface/shared";
import { parseSkill } from "@simplesurface/shared/skills";
import type { ZodIssue, ZodType } from "zod";
import { redactSecrets } from "../moe-next/call-capture.js";
import { characterSlices, commsMoments } from "../moe-next/chat-kit.js";
import { SUGGESTIONS_SKILL_KEY, suggestionParts } from "../moe-next/suggestions.js";
import { providerKey, type Provider } from "../moe-next/keys.js";
import { MODELS, TIERS, type Host, type ModelKey, type Tier } from "../moe-next/models.js";
import { IMAGE_MODELS, isImageModel } from "../lib/openai-image.js";
import { registeredDefaults } from "./store.js";
import { STORED_SET_KEY_PREFIX, storedSetSchema } from "../evals/bench/sets/index.js";
import { SCORE_THRESHOLDS_KEY, ScoreThresholdsSchema } from "../slide-maker/score-thresholds.js";
import { MESSAGE_BLOCKS_KEY, MessageBlocksSchema } from "../slide-maker/message-blocks.js";
// F2: the shared number reader's tables (number styles, the one unit table).
import {
  NUMBER_STYLES_KEY,
  NumberStylesSchema,
  UNITS_KEY,
  UnitTableSchema,
} from "@simplesurface/shared/figures";
// content/quickwins: rule keys and the per-entry placeholder check.
import { QUICKWIN_DEFAULT_FAILS, quickwinTextChecks, ruleChecks } from "./rules.js";
import { QUICKWIN_RULES } from "@simplesurface/shared";
// H3: what a prompt may not spell out (a code fact): Moe's tool names and the briefing's block labels.
import { MOE } from "../moe-next/agent.js";
import { BRIEFING_HEADERS } from "../moe-next/briefing.js";

export const SKILL_MAX_BYTES = 64 * 1024;
export const PROMPT_MAX_CHARS = 32 * 1024;
export const COPY_MAX_CHARS = 240;
export const DRAFTS_PER_ADMIN = 200;
export const VERSION_MAX_BYTES = 2 * 1024 * 1024;

/** The checks whose failure means the value is never stored (422 at save). */
export const HARD_TESTS = new Set([
  "value_type",
  "size",
  "no_secrets",
  "no_nul",
  "known_key",
  // A model pick outside the registry is never valid, and never stored: it could be anything, a key included.
  "model_known",
  // content/quickwins: a rule RE2 can't compile is never stored (it could not run, and the default would stand in).
  "rule_compiles",
  // A bench eval set (rule:evalset.*) that fails its schema is never stored: the runner could not read it and would
  // quietly use the seed instead. (Only stored sets have a rule schema today; quick-win rules are checked above.)
  "rule_schema",
  // G2: a simpleslides catalogue record that breaks its schema, names a record that does not exist, is still named by
  // another, or (an example) breaks the guard, is refused at save (simpleslides/bench/checks.ts).
  "slides_schema",
  "slides_refs",
  "slides_example",
  "slides_kit",
]);

/** Rule keys' schemas (the `rule` kind is reserved: v1 has none). */
export const ruleSchemas: Record<string, ZodType> = {
  // Phase 0 (5 Nov): the cut-offs behind the deck score rows 3, 7 and 8 (slide-maker/score-thresholds.ts).
  [SCORE_THRESHOLDS_KEY]: ScoreThresholdsSchema,
  // Phase 1 (S5): which blocks fit which kind of point (slide-maker/message-blocks.ts).
  [MESSAGE_BLOCKS_KEY]: MessageBlocksSchema,
  // F2 (18 Nov): how each language writes its numbers, and the one unit table (packages/shared/src/figures).
  [NUMBER_STYLES_KEY]: NumberStylesSchema,
  [UNITS_KEY]: UnitTableSchema,
};

/**
 * H3, the anti-drift rule: a prompt never spells out a code fact. Moe's tool names and the briefing's block labels are
 * code's; a key that needs one takes it as a placeholder that code fills (moe-next/situation.ts), so renaming a tool
 * or a block can't leave Bench text naming the old one. Checked on every default in CI (contract.test.ts) and on every
 * draft at save and publish (`no_code_facts`).
 *
 * Tool names are the identifiers (place_on_canvas…); search, read and calculate are plain words, so they are not
 * checked. Labels are matched in capitals, as whole words.
 */
export const CODE_FACT_TOOLS: readonly string[] = MOE.tools.filter((t) => t.includes("_"));
export const CODE_FACT_HEADERS: readonly string[] = Object.values(BRIEFING_HEADERS);

/**
 * Keys that may still name some code facts, each with exactly the names it may use and why. A contract, not a
 * loophole: a draft that adds any other name fails, every entry needs a reason (contract.test.ts), and no key H3
 * created is here. Each is a cleanup item: move its names to placeholders.
 */
export const CODE_FACTS_ALLOWED: Readonly<
  Record<string, { tools?: readonly string[]; headers?: readonly string[]; why: string }>
> = {
  "prompt:briefing.BLOCKS": {
    headers: ["WORKSPACE BRIEFING"],
    why: "The briefing's own header line.",
  },
  "prompt:briefing.OPEN_OFFERS": {
    headers: ["OPEN FILE OFFER"],
    why: "The briefing's own block, its label included.",
  },
  "prompt:canvas.SPEC": {
    tools: ["place_on_canvas", "change_on_canvas"],
    headers: ["CANVAS", "THE CANVAS"],
    why: "The canvas tools' own descriptions, which point at the board.",
  },
  "prompt:canvas.MESSAGES": {
    tools: ["place_on_canvas", "change_on_canvas"],
    headers: ["CANVAS", "THE CANVAS"],
    why: "What the canvas tools return, and the board's head line (H5 owns these).",
  },
  "prompt:image.SPEC": { tools: ["generate_image"], why: "The drawing tool's own description." },
  "prompt:make-file.SPEC": { tools: ["make_file"], why: "make_file's own description." },
  "prompt:make-file.NO_OFFER": { tools: ["make_file"], why: "What make_file returns." },
  "prompt:put-in-report.SPEC": {
    tools: ["put_in_report"],
    why: "put_in_report's own description.",
  },
  "prompt:edit-file.SPEC": {
    tools: ["edit_file"],
    headers: ["FILES"],
    why: "edit_file's own description, which points at the briefing's file list.",
  },
  "prompt:edit-file.RESULTS": {
    headers: ["FILES"],
    why: "What edit_file returns, which points at the briefing's file list.",
  },
  "prompt:rename-file.SPEC": {
    tools: ["rename_file"],
    headers: ["FILES"],
    why: "rename_file's own description, which points at the briefing's file list.",
  },
  "prompt:rename-file.RESULTS": {
    headers: ["FILES"],
    why: "What rename_file returns, which points at the briefing's file list.",
  },
  "prompt:simplesheet.SPEC": {
    tools: ["edit_simplesheet"],
    headers: ["FILES"],
    why: "edit_simplesheet's own description, which points at the briefing's file list.",
  },
  "prompt:simplesheet.RESULTS": {
    headers: ["FILES"],
    why: "What edit_simplesheet returns, which points at the briefing's file list.",
  },
  "prompt:edit-simpledoc.SPEC": {
    tools: ["put_in_report", "edit_simpledoc"],
    why: "edit_simpledoc's own description, which sends new material to put_in_report.",
  },
  "prompt:edit-simpledoc.LINE": { tools: ["edit_simpledoc"], why: "What edit_simpledoc returns." },
  "prompt:tools.SPECS": {
    tools: ["read_help"],
    headers: ["FILES", "SAVED SOURCES"],
    why: "The research tools' descriptions, by tool (read_help's rows are keyed by its own name); read points at the briefing's file list and its saved sources.",
  },
  "prompt:update.FILING_PLANNER_SYSTEM": {
    headers: ["FILES"],
    why: "The filing planner's own input blocks, not Moe's briefing.",
  },
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TOOL_RES = CODE_FACT_TOOLS.map((t) => [t, new RegExp(`\\b${escapeRe(t)}\\b`)] as const);
const HEADER_RES = CODE_FACT_HEADERS.map(
  (h) => [h, new RegExp(`(?<![A-Za-z])${escapeRe(h)}(?![A-Za-z])`)] as const
);

/** The tool names and block labels a value's text spells out. */
export function codeFactsIn(value: unknown): { tools: string[]; headers: string[] } {
  // A placeholder ({{make_file}}) is how a key names one: code fills it, so it is not spelled out.
  const text = allStringsOf(value).join("\n").replace(PLACEHOLDER, " ");
  return {
    tools: TOOL_RES.filter(([, re]) => re.test(text)).map(([t]) => t),
    headers: HEADER_RES.filter(([, re]) => re.test(text)).map(([h]) => h),
  };
}

/** A prompt's text names no code fact beyond its allowance (CODE_FACTS_ALLOWED). */
function codeFactChecks(key: string, value: unknown): ContentTestResult {
  const found = codeFactsIn(value);
  const allowed = CODE_FACTS_ALLOWED[key];
  const tools = found.tools.filter((t) => !allowed?.tools?.includes(t));
  const headers = found.headers.filter((h) => !allowed?.headers?.includes(h));
  if (!tools.length && !headers.length) return pass("no_code_facts");
  return fail(
    "no_code_facts",
    [
      tools.length ? `names the tool ${tools.join(", ")}` : "",
      headers.length ? `names the briefing block ${headers.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("; ") + ": code fills these in, so use the key's placeholder instead"
  );
}

/* ───────────────────────── one place per capability (C4e) ───────────────────────── */

/**
 * C4e, the drift stop: what a tool does and needs is said in one place, the tool's own keys (its description and what
 * it returns: ONE_PLACE_OWNERS). Any other prompt that names a tool (its identifier, or its {{placeholder}}) together
 * with one of that tool's parameter names (read off its spec) is stating the capability again, and fails; a skill
 * fails when it names a tool at all. A fact line that only names a tool ("make_file: no file offered") passes. The
 * "when" half is no classifier (no word list tells a reason from a rule): a key still allowed to name a tool is on
 * ONE_PLACE_ALLOWED, with why. Checked on every default in CI (contract.test.ts) and on every prompt and skill draft at
 * save and publish (`one_place`).
 *
 * Tools are matched as CODE_FACT_TOOLS are (the identifiers with an underscore: search, read and calculate are plain
 * words); parameters as whole words, in their own case.
 */
export const ONE_PLACE_OWNERS: Readonly<Record<string, readonly string[]>> = {
  make_file: [
    "prompt:make-file.SPEC",
    "prompt:make-file.OFFER_LINE",
    "prompt:make-file.NO_OFFER",
    "prompt:make-file.ASSUMPTIONS_NOTE",
    "prompt:make-file.NO_BOX",
  ],
  place_on_canvas: ["prompt:canvas.SPEC", "prompt:canvas.MESSAGES", "prompt:canvas.PAGE_SAID"],
  change_on_canvas: ["prompt:canvas.SPEC", "prompt:canvas.MESSAGES", "prompt:canvas.PAGE_SAID"],
  put_in_report: [
    "prompt:put-in-report.SPEC",
    "prompt:put-in-report.RESULTS",
    "prompt:put-in-report.PUT_LINE",
    "prompt:put-in-report.THIS_RESULT",
  ],
  edit_simpledoc: ["prompt:edit-simpledoc.SPEC", "prompt:edit-simpledoc.LINE"],
  generate_image: ["prompt:image.SPEC", "prompt:image.RESULTS", "prompt:image.CHECK"],
  edit_file: ["prompt:edit-file.SPEC", "prompt:edit-file.RESULTS", "prompt:edit-file.COPY_KEPT"],
  edit_simplesheet: ["prompt:simplesheet.SPEC", "prompt:simplesheet.RESULTS"],
  rename_file: ["prompt:rename-file.SPEC", "prompt:rename-file.RESULTS"],
};

/**
 * Keys still allowed to name a tool outside its owners, each with the tools it may name and why. A contract, not a
 * loophole: every entry needs a reason, each is a cleanup item, and no deck key may be here (contract.test.ts).
 */
export const ONE_PLACE_ALLOWED: Readonly<
  Record<string, { tools: readonly string[]; why: string }>
> = {
  "prompt:edit-simpledoc.SPEC": {
    tools: ["put_in_report"],
    why: "edit_simpledoc's own description sends new material to put_in_report: the line between the two tools. Wave 2: inherits with spreadsheets and documents.",
  },
  "prompt:reach.TOOL.edit_simpledoc": {
    tools: ["put_in_report"],
    why: "The same line between edit_simpledoc and put_in_report, on the reach line. Wave 2: inherits with spreadsheets and documents.",
  },
  "prompt:reach.NOTES": {
    tools: ["put_in_report"],
    why: "A fact, not a capability: what is in the simpledoc is what put_in_report says (its 'title' and 'answer' are plain words there).",
  },
  "skill:canvas/SKILL.md": {
    tools: ["place_on_canvas", "change_on_canvas"],
    why: "The canvas skill names the canvas tools. Wave 2: inherits with spreadsheets and documents.",
  },
  "skill:chat/images/SKILL.md": {
    tools: ["generate_image"],
    why: "The pictures skill names the drawing tool. Wave 2: inherits with spreadsheets and documents.",
  },
};

/**
 * Each of Moe's tools (with an underscore, as CODE_FACT_TOOLS) and its parameter names, read off its spec's words
 * table (spec-text.ts paths: "make_file.edit.changes[].slide" gives edit, changes, slide). Read from the registered
 * defaults, never by importing the tools: the contract stays free of the tools' runtime (and of what importing them
 * registers).
 */
function toolParamsOf(): Map<string, readonly string[]> {
  const out = new Map<string, Set<string>>(CODE_FACT_TOOLS.map((t) => [t, new Set<string>()]));
  const specKeys = new Set(Object.values(ONE_PLACE_OWNERS).flat());
  for (const key of specKeys) {
    const table = registeredDefaults().get(key);
    if (!table || typeof table !== "object" || Array.isArray(table)) continue;
    for (const path of Object.keys(table)) {
      const [tool, ...params] = path.split(".");
      const set = tool ? out.get(tool) : undefined;
      if (set) for (const p of params) set.add(p.replace(/\[\]$/, ""));
    }
  }
  return new Map([...out].map(([t, ps]) => [t, [...ps]]));
}

/** The tools a value names outside their owners, each with the parameter names said beside it (none for a skill). */
export function onePlaceIn(
  key: string,
  value: unknown,
  kind: "prompt" | "skill",
  allowed: typeof ONE_PLACE_ALLOWED = ONE_PLACE_ALLOWED
): { tool: string; params: string[] }[] {
  const texts = stringsOf(value).join("\n");
  const out: { tool: string; params: string[] }[] = [];
  for (const [tool, params] of toolParamsOf()) {
    if (ONE_PLACE_OWNERS[tool]?.includes(key)) continue;
    if (allowed[key]?.tools.includes(tool)) continue;
    const named =
      new RegExp(`\\b${escapeRe(tool)}\\b`).test(texts) || texts.includes(`{{${tool}}}`);
    if (!named) continue;
    if (kind === "skill") {
      out.push({ tool, params: [] });
      continue;
    }
    const said = params.filter((p) => new RegExp(`\\b${escapeRe(p)}\\b`).test(texts));
    if (said.length) out.push({ tool, params: said });
  }
  return out;
}

function onePlaceCheck(key: string, value: unknown, kind: "prompt" | "skill"): ContentTestResult {
  const found = onePlaceIn(key, value, kind);
  if (!found.length) return pass("one_place");
  return fail(
    "one_place",
    found
      .map((f) =>
        f.params.length ? `names ${f.tool} with ${f.params.join(", ")}` : `names ${f.tool}`
      )
      .join("; ") +
      ": what a tool does and needs is said once, in its own description; say why here, not how"
  );
}

/** What Moe can't do, one line per parity row (moe-next/situation.ts CANNOT_WORDS). */
const CANNOT_KEY = "prompt:agent.CANNOT";

/**
 * C4d: a can't line never names what a tool does (shared parity.ts cannotContradictions): "You can't edit a PPTX"
 * beside make_file's change card told Moe two things. A draft that brings such a line back fails.
 */
function cannotAgrees(value: unknown): ContentTestResult {
  const lines = value && typeof value === "object" ? (value as Record<string, string>) : {};
  const hits = cannotContradictions(lines);
  if (!hits.length) return pass("cannot_agrees");
  return fail(
    "cannot_agrees",
    hits.map((h) => `${h.entry} says "${h.word}", which Moe can do (${h.row})`).join("; ") +
      ": a can't line names only what no tool does"
  );
}

/** Registered defaults known to fail their own contract. Each can be edited, but an edit must pass. */
export const KNOWN_DEFAULT_FAILS: Record<string, string> = {
  // content/quickwins: rules whose default misses a sample phrase on purpose (a known defect, fixed from the bench).
  ...QUICKWIN_DEFAULT_FAILS,
};

const SECRET_RES = [/sk-[A-Za-z0-9]{20,}/, /AKIA[0-9A-Z]{16}/, /-----BEGIN [A-Z ]*PRIVATE KEY/];
const MARKDOWN = /(\*\*|__|`|^\s{0,3}#{1,6}\s|^\s*[-*+]\s|\[[^\]]*\]\([^)]*\))/m;
const PLACEHOLDER = /\{\{([A-Za-z0-9_]+)\}\}/g;

type Ctx = {
  /** The key's repo default (undefined when no site registered it yet). */
  def: unknown;
  /** The value another key resolves to in the same draft set (for the check-lab warning). */
  resolve?: (key: string) => unknown;
  /** G2: every key with this prefix that has a value in the same draft set (a seed, live, or a draft). */
  keys?: (prefix: string) => string[];
  /** The key has a stored (live) override: a null value is then a reset to its default, not a removal. */
  overridden?: boolean;
};

/** G2: the checks of a kind registered by its owner (the simpleslides catalogue's live with the deck maker). */
export type KindCheck = (key: string, value: unknown, ctx: Ctx) => ContentTestResult[];
const kindChecks = new Map<string, KindCheck>();
/** Registers the save checks of a kind (one owner a kind). `value === null` is a removal (or a reset to the seed). */
export function registerKindChecks(kind: string, check: KindCheck): void {
  kindChecks.set(kind, check);
}

const pass = (id: string): ContentTestResult => ({ id, ok: true });
const fail = (id: string, why: string): ContentTestResult => ({ id, ok: false, why });
const warn = (id: string, why: string): ContentTestResult => ({ id, ok: true, warn: true, why });

/** Every string a value holds (text, list entries, table values). */
function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === "string");
  if (value && typeof value === "object")
    return Object.values(value).filter((x): x is string => typeof x === "string");
  return [];
}

/** Every string anywhere in a value, object keys included, at any depth: what the secret and NUL scan reads. */
function allStringsOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const x of value) allStringsOf(x, out);
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      allStringsOf(v, out);
    }
  return out;
}

/** Secrets and NUL, for every kind (models included). The value is never echoed back. */
function scanChecks(value: unknown): ContentTestResult[] {
  const strings = allStringsOf(value);
  const secret = strings.some((s) => redactSecrets(s) !== s || SECRET_RES.some((re) => re.test(s)));
  return [
    secret ? fail("no_secrets", "Looks like a key or secret") : pass("no_secrets"),
    strings.some((s) => s.includes("\u0000"))
      ? fail("no_nul", "Holds a NUL character")
      : pass("no_nul"),
  ];
}

function valueTypeOk(meta: ContentKeyMeta, value: unknown): boolean {
  if (!ContentValueSchema.safeParse(value).success) return false;
  switch (meta.value) {
    case "text":
    case "model":
      return typeof value === "string";
    case "list":
      return Array.isArray(value) && value.every((x) => typeof x === "string");
    case "table":
      return (
        !!value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.values(value).every((x) => typeof x === "string")
      );
    case "number":
      return typeof value === "number" && Number.isInteger(value);
    case "json":
      return value !== undefined;
  }
}

function placeholdersOf(strings: string[]): Set<string> {
  const out = new Set<string>();
  for (const s of strings) for (const m of s.matchAll(PLACEHOLDER)) out.add(m[1]!);
  return out;
}

function textChecks(strings: string[]): ContentTestResult[] {
  const out: ContentTestResult[] = [];
  out.push(
    strings.length && strings.every((s) => s.trim().length > 0)
      ? pass("not_empty")
      : fail("not_empty", "Empty text")
  );
  return out;
}

function promptChecks(meta: ContentKeyMeta, value: unknown, def: unknown): ContentTestResult[] {
  const out: ContentTestResult[] = [];
  const strings = stringsOf(value);
  const total = strings.reduce((n, s) => n + s.length, 0);
  const defLen = stringsOf(def).reduce((n, s) => n + s.length, 0);
  // Only the 32 KB ceiling blocks. Past the key's own limit (its declared one, else twice the default, at least 2000)
  // the draft just warns.
  const maxChars = meta.maxChars ?? Math.max(2 * defLen, 2000);
  out.push(
    total > PROMPT_MAX_CHARS
      ? fail("size", `${total} characters, over the ${PROMPT_MAX_CHARS} limit`)
      : total > maxChars
        ? warn("size", `${total} characters, over the usual ${maxChars}`)
        : pass("size")
  );
  if (meta.maxTokens !== undefined)
    out.push(
      Math.ceil(total / 4) > meta.maxTokens
        ? fail("max_tokens", `About ${Math.ceil(total / 4)} tokens, over ${meta.maxTokens}`)
        : pass("max_tokens")
    );
  const declared = new Set(meta.placeholders ?? []);
  const found = placeholdersOf(strings);
  const missing = [...declared].filter((p) => !found.has(p));
  const unknown = [...found].filter((p) => !declared.has(p));
  out.push(
    missing.length || unknown.length
      ? fail(
          "placeholders",
          [
            missing.length ? `missing {{${missing.join("}}, {{")}}}` : "",
            unknown.length ? `unknown {{${unknown.join("}}, {{")}}}` : "",
          ]
            .filter(Boolean)
            .join("; ")
        )
      : pass("placeholders")
  );
  const lost = (meta.anchors ?? []).filter((a) => !strings.some((s) => s.includes(a)));
  out.push(lost.length ? warn("anchors", `Usually keeps "${lost.join('", "')}"`) : pass("anchors"));
  if (def !== undefined && meta.value === "list") {
    const d = def as readonly string[];
    out.push(
      (value as string[]).length === d.length
        ? pass("shape")
        : warn("shape", `The default has ${d.length} entries`)
    );
  }
  if (def !== undefined && meta.value === "table") {
    const dk = Object.keys(def as object).sort();
    const vk = Object.keys(value as object).sort();
    out.push(
      dk.join("\u0001") === vk.join("\u0001")
        ? pass("shape")
        : fail("shape", `Must keep the entries ${dk.join(", ")}`)
    );
  }
  return out;
}

function skillChecks(key: string, value: string, def: unknown): ContentTestResult[] {
  const out: ContentTestResult[] = [];
  const bytes = Buffer.byteLength(value, "utf8");
  out.push(bytes > SKILL_MAX_BYTES ? fail("size", `${bytes} bytes, over 64 KB`) : pass("size"));
  const parsed = parseSkill(value);
  const base = typeof def === "string" ? parseSkill(def) : null;
  // A file whose default parses clean (a SKILL.md or AGENT.md) must still parse clean; CHARACTER.md and the xlsx
  // skill are plain documents and have no front matter.
  if (!base || base.problems.length === 0) {
    out.push(
      parsed.problems.length
        ? fail("skill_format", parsed.problems.join("; "))
        : pass("skill_format")
    );
    if (base) {
      const block = (s: typeof parsed) => (s.metadata as Record<string, unknown>).block;
      out.push(
        parsed.name === base.name && block(parsed) === block(base)
          ? pass("skill_name")
          : fail("skill_name", `Front matter name and block must stay "${base.name}"`)
      );
    }
  }
  try {
    if (key === "skill:chat/CHARACTER.md") {
      characterSlices(value);
      out.push(pass("character_slices"));
    }
    if (key === "skill:chat/comms/SKILL.md") {
      commsMoments(parsed.body);
      out.push(pass("comms_moments"));
    }
    // The chips' skill keeps a shared part and a paragraph for each place (home:, workspace:).
    if (key === SUGGESTIONS_SKILL_KEY) {
      suggestionParts(parsed.body);
      out.push(pass("suggestion_places"));
    }
  } catch (err) {
    out.push(
      fail(
        key.endsWith("CHARACTER.md")
          ? "character_slices"
          : key === SUGGESTIONS_SKILL_KEY
            ? "suggestion_places"
            : "comms_moments",
        (err as Error).message
      )
    );
  }
  return out;
}

function copyChecks(meta: ContentKeyMeta, value: unknown): ContentTestResult[] {
  const strings = stringsOf(value);
  const max = meta.maxChars ?? COPY_MAX_CHARS;
  const long = strings.filter((s) => s.length > max);
  const md = strings.filter((s) => MARKDOWN.test(s));
  return [
    long.length ? fail("size", `Over ${max} characters`) : pass("size"),
    md.length ? warn("copy_markdown", "Copy is plain text: no markdown") : pass("copy_markdown"),
  ];
}

/**
 * The models a pick of `key` (a `model:` key) can name: exactly the values its checks below pass with no failure (known,
 * a host with a key in this environment, images read where the step needs them). The Bench offers these and no others
 * (GET /keys, ContentKeyRow.models), so nothing offered is then refused and nothing the checks allow is hidden.
 */
export function modelChoices(key: string): string[] {
  const candidates = key === "model:image.draw" ? Object.keys(IMAGE_MODELS) : Object.keys(MODELS);
  return candidates.filter((m) => !failed(modelChecks(key, m, { def: undefined }))).sort();
}

/** The image model pick (moe-next/image.ts): a model of the image table, whose provider has a key here. */
function imageModelChecks(value: string): ContentTestResult[] {
  if (!isImageModel(value)) return [fail("model_known", "Not a model in the image model table")];
  const provider = IMAGE_MODELS[value].provider;
  return [
    pass("model_known"),
    providerKey(provider)
      ? pass("model_host")
      : fail("model_host", "Its provider has no key in this environment"),
  ];
}

function modelChecks(key: string, value: string, ctx: Ctx): ContentTestResult[] {
  if (key === "model:image.draw") return imageModelChecks(value);
  const info = (MODELS as Record<string, (typeof MODELS)[ModelKey]>)[value];
  if (!info) return [fail("model_known", "Not a model in the registry")];
  const hosts = info.hosts as Partial<Record<Host, { withdrawn?: string }>>;
  const usable = (Object.keys(hosts) as Host[]).filter(
    (h) => !hosts[h]?.withdrawn && providerKey(h as Provider)
  );
  const out = [
    pass("model_known"),
    usable.length
      ? pass("model_host")
      : fail("model_host", "No host for it has a key in this environment"),
  ];
  // C6: the design check sends the model pictures of the drawn pages; a model that can't read them sees nothing.
  if (/^model:slides_(review|look)\.(casual|serious)$/.test(key))
    out.push(
      (info as { vision?: true }).vision
        ? pass("model_vision")
        : fail("model_vision", "The design check needs a model that reads images")
    );
  const m = /^model:check\.(casual|serious)$/.exec(key);
  if (m) {
    const tier = m[1] as Tier;
    const research =
      (ctx.resolve?.(`model:research.${tier}`) as string | undefined) ??
      TIERS[tier].models.research;
    const rlab = (MODELS as Record<string, { lab: string }>)[research]?.lab;
    if (rlab && rlab === info.lab)
      out.push(
        warn(
          "check_lab",
          `Same lab as the ${tier} research model; a checker from another lab steps in at run time`
        )
      );
  }
  return out;
}

function settingChecks(meta: ContentKeyMeta, value: number): ContentTestResult[] {
  const { min = -Infinity, max = Infinity, step = 1 } = meta;
  const inRange = value >= min && value <= max;
  const onStep = Number.isFinite(min) ? (value - min) % step === 0 : value % step === 0;
  return [
    inRange && onStep
      ? pass("setting_range")
      : fail("setting_range", `A whole number from ${min} to ${max}, in steps of ${step}`),
  ];
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/**
 * The budgets' cross-key rules (Joshua, 21 Oct). `value` is the key's new value; every other key resolves in the same
 * draft set (the drafts being tested, else live, else the default), so any change that breaks a rule fails on the key
 * that changed.
 * - A deeper depth is never smaller than a shallower one, per tier and limit (quick ≤ standard ≤ deep): a warning, not
 *   a cap.
 * - Each tier's turn boundary is at most the report ceiling: a spend cap, so it blocks.
 */
function budgetChecks(key: string, value: number, ctx: Ctx): ContentTestResult[] {
  const at = (k: string): number =>
    k === key ? value : Number(ctx.resolve?.(k) ?? registeredDefaults().get(k));
  const parts = budgetKeyParts(key);
  if (parts) {
    const order = BUDGET_ORDERED_DEPTHS as readonly string[];
    const i = order.indexOf(parts.depth);
    if (i < 0) return [];
    const shallower = order[i - 1] as (typeof BUDGET_ORDERED_DEPTHS)[number] | undefined;
    const deeper = order[i + 1] as (typeof BUDGET_ORDERED_DEPTHS)[number] | undefined;
    const lo = shallower ? at(budgetKey(parts.tier, shallower, parts.limit)) : -Infinity;
    const hi = deeper ? at(budgetKey(parts.tier, deeper, parts.limit)) : Infinity;
    if (value < lo)
      return [
        warn(
          "budget_order",
          `${parts.depth} ${parts.limit} (${value}) is below ${shallower} (${lo}) on ${parts.tier}: a deeper depth is never smaller`
        ),
      ];
    if (value > hi)
      return [
        warn(
          "budget_order",
          `${parts.depth} ${parts.limit} (${value}) is above ${deeper} (${hi}) on ${parts.tier}: a deeper depth is never smaller`
        ),
      ];
    return [pass("budget_order")];
  }
  const tiers: readonly BudgetTier[] =
    key === MONEY_KEYS.reportCeilingCents || key === MONEY_KEYS.boundaryPct
      ? BUDGET_TIERS
      : BUDGET_TIERS.filter(
          (t) => key === MONEY_KEYS.allowanceCents(t) || key === MONEY_KEYS.turnsPerReport(t)
        );
  if (!tiers.length) return [];
  const ceiling = at(MONEY_KEYS.reportCeilingCents) / 100;
  const over = tiers
    .map((t) => ({
      t,
      boundary: turnBoundaryUsdOf(
        at(MONEY_KEYS.allowanceCents(t)),
        at(MONEY_KEYS.turnsPerReport(t)),
        at(MONEY_KEYS.boundaryPct)
      ),
    }))
    .filter((x) => x.boundary > ceiling);
  return [
    over.length
      ? fail(
          "turn_boundary",
          over
            .map(
              (x) =>
                `The ${x.t} turn boundary would be ${usd(x.boundary)}, over the report ceiling of ${usd(ceiling)}`
            )
            .join("; ")
        )
      : pass("turn_boundary"),
  ];
}

/** The contract tests of `value` for `key`. `value === null` (reset to the default) always passes. */
export function runContract(key: string, value: unknown, ctx: Ctx): ContentTestResult[] {
  const meta = contentKeyMeta(key);
  if (!meta) return [fail("known_key", `No content key ${key}`)];
  // G2: a slides record's removal is refused while another record still names it. Reset to default on a seeded record
  // with a stored override (the Bench's "Reset to default") puts the seed back: nothing is removed, nothing dangles.
  if (value === null && meta.kind === "slides" && ctx.def != null && ctx.overridden)
    return [pass("reset")];
  if (value === null && meta.kind === "slides")
    return [pass("reset"), ...(kindChecks.get("slides")?.(key, null, ctx) ?? [])];
  if (value === null) {
    // A reset still has to fit the budgets' cross-key rules: the default stands in for the value (a reset deep below a
    // live standard would otherwise publish unchecked).
    if (!key.startsWith("setting:budget.")) return [pass("reset")];
    const def = Number(ctx.def ?? registeredDefaults().get(key));
    return [pass("reset"), ...budgetChecks(key, def, ctx)];
  }
  if (typeof value === "string" && value.length > 65_536)
    return [fail("size", `${value.length} characters, over the 64 KB limit`)];
  if (!valueTypeOk(meta, value)) return [fail("value_type", `Expected ${meta.value}`)];
  // Secrets first, for every kind: a hard failure here means nothing else runs and nothing is stored.
  const scanned = scanChecks(value);
  if (failed(scanned)) return scanned;
  const out: ContentTestResult[] = [...scanned];
  // feat/workflows: a workflow definition or a library skill is checked by its draft run and evals, not here (CEO,
  // 22 Oct: no validation code for content). Only the type, size, secret and NUL checks above apply.
  if (meta.kind === "workflow" || meta.kind === "library") return out;
  // G2: the simpleslides catalogue's records are checked by their owner's save checks (schema, names, the guard).
  if (meta.kind === "slides")
    return [...out, ...(kindChecks.get("slides")?.(key, value, ctx) ?? [])];
  // A JSON value with no text in it (numbers only: the deck score cut-offs) has no text to be empty; its rule schema checks it.
  const texts = stringsOf(value);
  if (meta.kind !== "model" && meta.kind !== "setting" && !(meta.value === "json" && !texts.length))
    out.push(...textChecks(texts));
  switch (meta.kind) {
    case "prompt":
      out.push(...promptChecks(meta, value, ctx.def));
      out.push(codeFactChecks(key, value));
      if (key === CANNOT_KEY) out.push(cannotAgrees(value));
      out.push(onePlaceCheck(key, value, "prompt"));
      break;
    case "skill":
      out.push(...skillChecks(key, value as string, ctx.def));
      out.push(onePlaceCheck(key, value, "skill"));
      break;
    case "copy":
      out.push(...copyChecks(meta, value));
      // content/quickwins (review finding 5): a copy table keeps the default's entries, no more and no fewer, so a
      // dropped entry blocks publish instead of printing "undefined" to the analyst.
      if (meta.value === "table" && ctx.def !== undefined)
        out.push(tableShapeCheck(value, ctx.def));
      break;
    case "model":
      out.push(...modelChecks(key, value as string, ctx));
      break;
    case "setting":
      out.push(...settingChecks(meta, value as number));
      out.push(...budgetChecks(key, value as number, ctx));
      break;
    case "rule": {
      // content/quickwins: a regex or word list (rules.ts): compiles, no backtracking, size cap, sample phrases.
      if (QUICKWIN_RULES[key]) {
        out.push(...ruleChecks(key, value as string, meta.maxChars ?? 4_000, ctx.def));
        break;
      }
      const schema =
        ruleSchemas[key] ??
        (key.startsWith(STORED_SET_KEY_PREFIX)
          ? storedSetSchema(key.slice(STORED_SET_KEY_PREFIX.length))
          : undefined);
      const parsed = schema?.safeParse(value);
      out.push(
        parsed?.success
          ? pass("rule_schema")
          : fail(
              "rule_schema",
              parsed ? plainIssues(parsed.error.issues) : "Does not match the rule's schema"
            )
      );
      break;
    }
  }
  // content/quickwins: placeholders per table entry, and a copy key's placeholders.
  if (meta.kind === "prompt" || meta.kind === "copy")
    out.push(...quickwinTextChecks(meta, key, value));
  return out;
}

/**
 * A schema's complaints in plain words, at most five: where ("cases 3, turns 1, expect 2") and what is wrong. The path
 * counts from 1, as an admin reading the JSON counts.
 */
export function plainIssues(issues: readonly ZodIssue[]): string {
  const where = (path: (string | number)[]) =>
    path.length
      ? `${path.map((p) => (typeof p === "number" ? String(p + 1) : p)).join(" › ")}: `
      : "";
  const lines = issues.slice(0, 5).map((i) => {
    if (i.code === "invalid_union_discriminator")
      return `${where(i.path.at(-1) === "type" ? i.path.slice(0, -1) : i.path)}unknown type; use one of ${i.options.map(String).join(", ")}`;
    if (i.code === "unrecognized_keys")
      return `${where(i.path)}unknown field${i.keys.length > 1 ? "s" : ""} ${i.keys.join(", ")}`;
    return `${where(i.path)}${i.message.replace(/^String must contain/, "must contain")}`;
  });
  const more = issues.length > 5 ? ` (and ${issues.length - 5} more)` : "";
  return `${lines.join("; ")}${more}`;
}

/** A table keeps the default's entries: the same keys, no more and no fewer. */
function tableShapeCheck(value: unknown, def: unknown): ContentTestResult {
  const dk = Object.keys(def as object).sort();
  const vk = Object.keys(value as object).sort();
  return dk.join("") === vk.join("")
    ? pass("shape")
    : fail("shape", `Must keep the entries ${dk.join(", ")}`);
}

/** True when any test fails (warnings don't count). */
export const failed = (results: readonly ContentTestResult[]): boolean =>
  results.some((r) => !r.ok);

/** The first hard failure (size, secret, type, a rule that does not compile or fit its schema): the save returns 422
 * and stores nothing. */
export const hardFailure = (results: readonly ContentTestResult[]): ContentTestResult | null =>
  results.find((r) => !r.ok && HARD_TESTS.has(r.id)) ?? null;
