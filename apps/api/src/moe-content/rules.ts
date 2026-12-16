/**
 * Rule keys (content/quickwins): a regex or word list that decides something, made editable from the bench without a
 * sandbox. Pure: no I/O.
 *
 * A rule is stored as text (meta.ts `RuleMeta`):
 *   - `regex`        one pattern's source; the flags stay code;
 *   - `lines`        a word list, one entry a line (blank lines dropped, each entry trimmed);
 *   - `regex-lines`  one pattern a line.
 *
 * Safety by construction (review of quickwins, finding 1): an edited pattern is compiled with RE2 (`re2-wasm`), whose
 * matching is linear in the input whatever the pattern, so no saved rule can backtrack catastrophically or stall the
 * event loop, on a save, a publish or a 200 KB page. RE2 refuses what it can't run in linear time (lookarounds,
 * backreferences): such an edit fails `rule_compiles`, a hard test, so it is never stored. Today's patterns, the
 * defaults, keep running on the native engine, so an empty store behaves exactly as before.
 *
 * Checked at save (contract.ts → ruleChecks):
 *   - it compiles (RE2, with the site's flags; hard: refused and not stored);
 *   - it is no longer than the key's cap, and has at most 200 lines of at most 400 characters each;
 *   - it matches every `match` sample phrase and none of the `miss` ones, as the site tests it, on the engine it will
 *     run on.
 *
 * At run time the getter compiles once per version (store `derive`, memoised on the value's hash), and a value that no
 * longer compiles falls back to the default (derive's fallback, logged moe_content.derive_failed).
 */

import {
  QUICKWIN_ENTRIES,
  QUICKWIN_KNOWN_FAILS,
  QUICKWIN_RULES,
  type ContentTestResult,
  type RuleMeta,
} from "@simplesurface/shared";
import { RE2 } from "re2-wasm";
import { defineText, derive } from "./store.js";

export const RULE_MAX_LINES = 200;
export const RULE_MAX_LINE_CHARS = 400;

/**
 * An edited pattern, compiled with RE2: linear-time matching whatever the pattern. RE2 needs the "u" flag; it is added
 * to the site's flags. The result has RegExp's `test`, `exec`, `source`, `flags` and `lastIndex`, which is all the
 * rule sites use. Throws on a pattern RE2 can't run (lookarounds, backreferences).
 */
export function compileSafe(source: string, flags = ""): RegExp {
  return new RE2(source, flags.includes("u") ? flags : `${flags}u`) as unknown as RegExp;
}

/** The entries of a `lines` or `regex-lines` value: one a line, trimmed, blanks dropped. */
export function ruleLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/** A compiled rule: a RegExp for `regex`, a word list for `lines`, a RegExp per line for `regex-lines`. */
export type Compiled<F extends RuleMeta["form"]> = F extends "regex"
  ? RegExp
  : F extends "lines"
    ? readonly string[]
    : readonly RegExp[];

/**
 * The rule compiled for its site. `def` is the default's text: the default keeps the native engine (today's behaviour,
 * byte for byte); any other value is an edit and compiles with RE2.
 */
function compile(
  meta: RuleMeta,
  text: string,
  def?: string
): RegExp | readonly string[] | readonly RegExp[] {
  const flags = meta.flags ?? "";
  const native = def !== undefined && text === def;
  const one = (src: string) => (native ? new RegExp(src, flags) : compileSafe(src, flags));
  if (meta.form === "regex") return one(text);
  if (meta.form === "lines") return Object.freeze(ruleLines(text));
  return Object.freeze(ruleLines(text).map(one));
}

function metaOf(key: string): RuleMeta {
  const meta = QUICKWIN_RULES[key];
  if (!meta) throw new Error(`moe-content: ${key} has no rule metadata`);
  return meta;
}

/**
 * A rule key. `def` is today's rule as text (a regex's `.source`, a word list joined by "\n"); the getter returns it
 * compiled, once per version. With no override the compiled rule is the default, compiled once.
 */
export function defineRegexRule(key: string, def: RegExp): () => RegExp {
  const meta = metaOf(key);
  if (meta.form !== "regex") throw new Error(`moe-content: ${key} is not a regex rule`);
  if ((meta.flags ?? "") !== def.flags)
    throw new Error(`moe-content: ${key} flags ${def.flags} differ from its metadata`);
  const text = defineText(key, def.source);
  return () => derive(`rule ${key}`, [key], () => compile(meta, text(), def.source) as RegExp);
}

export function defineWordsRule(key: string, def: readonly string[]): () => readonly string[] {
  const meta = metaOf(key);
  if (meta.form !== "lines") throw new Error(`moe-content: ${key} is not a lines rule`);
  const text = defineText(key, def.join("\n"));
  return () => derive(`rule ${key}`, [key], () => compile(meta, text()) as readonly string[]);
}

export function definePatternsRule(key: string, def: readonly RegExp[]): () => readonly RegExp[] {
  const meta = metaOf(key);
  if (meta.form !== "regex-lines") throw new Error(`moe-content: ${key} is not a regex-lines rule`);
  for (const r of def)
    if ((meta.flags ?? "") !== r.flags)
      throw new Error(`moe-content: ${key} flags ${r.flags} differ from its metadata`);
  const source = def.map((r) => r.source).join("\n");
  const text = defineText(key, source);
  return () =>
    derive(`rule ${key}`, [key], () => compile(meta, text(), source) as readonly RegExp[]);
}

// ---------------------------------------------------------------------------
// The rule's contract tests (contract.ts calls these for every `rule:` key)
// ---------------------------------------------------------------------------

const pass = (id: string): ContentTestResult => ({ id, ok: true });
const fail = (id: string, why: string): ContentTestResult => ({ id, ok: false, why });

/** Does the compiled rule say yes to `phrase`, as its site tests it? */
export function ruleSays(
  meta: RuleMeta,
  compiled: RegExp | readonly string[] | readonly RegExp[],
  phrase: string
): boolean {
  if (compiled instanceof RegExp || compiled instanceof RE2) {
    const re = compiled as RegExp;
    re.lastIndex = 0;
    return re.test(phrase);
  }
  if (meta.form === "regex-lines")
    return (compiled as readonly RegExp[]).some((r) => {
      r.lastIndex = 0;
      return r.test(phrase);
    });
  const lower = phrase.toLowerCase();
  const words = compiled as readonly string[];
  switch (meta.test ?? "word") {
    case "substring":
      return words.some((w) => lower.includes(w.toLowerCase()));
    case "host":
      return words.some((w) => lower === w.toLowerCase() || lower.endsWith(`.${w.toLowerCase()}`));
    default:
      return words.some((w) =>
        new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escape(w)}(?:$|[^\\p{L}\\p{N}_])`, "iu").test(phrase)
      );
  }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The rule checks of `value` for rule key `key`. `def` is the key's default text: an edit compiles with RE2, as it
 * will run; the default with the native engine, as it runs today.
 */
export function ruleChecks(
  key: string,
  value: string,
  maxChars: number,
  def?: unknown
): ContentTestResult[] {
  const meta = QUICKWIN_RULES[key];
  if (!meta) return [fail("rule_schema", "No rule metadata for this key")];
  const out: ContentTestResult[] = [];
  const lines = meta.form === "regex" ? [value] : ruleLines(value);
  if (value.length > maxChars)
    return [fail("size", `${value.length} characters, over ${maxChars}`)];
  if (lines.length > RULE_MAX_LINES)
    return [fail("size", `${lines.length} lines, over ${RULE_MAX_LINES}`)];
  const long = lines.find((l) => l.length > RULE_MAX_LINE_CHARS && meta.form !== "regex");
  if (long) return [fail("size", `A line is over ${RULE_MAX_LINE_CHARS} characters`)];
  out.push(pass("size"));
  if (meta.form === "lines") {
    out.push(lines.length ? pass("rule_compiles") : fail("rule_compiles", "No entries"));
  } else {
    try {
      compile(meta, value, typeof def === "string" ? def : undefined);
    } catch (err) {
      return [
        ...out,
        fail(
          "rule_compiles",
          `${(err as Error).message.replace(/^Invalid regular expression: /, "")} (rules run on RE2: no lookarounds or backreferences)`
        ),
      ];
    }
    out.push(pass("rule_compiles"));
  }
  const compiled = compile(meta, value, typeof def === "string" ? def : undefined);
  const missed = (meta.match ?? []).filter((p) => !ruleSays(meta, compiled, p));
  const caught = (meta.miss ?? []).filter((p) => ruleSays(meta, compiled, p));
  out.push(
    missed.length || caught.length
      ? fail(
          "rule_samples",
          [
            missed.length ? `must match "${missed.join('", "')}"` : "",
            caught.length ? `must not match "${caught.join('", "')}"` : "",
          ]
            .filter(Boolean)
            .join("; ")
        )
      : pass("rule_samples")
  );
  return out;
}

// ---------------------------------------------------------------------------
// The quick wins' extra checks on text keys (contract.ts runs these after its own)
// ---------------------------------------------------------------------------

const PLACEHOLDER = /\{\{([A-Za-z0-9_]+)\}\}/g;
const found = (s: string) => new Set([...s.matchAll(PLACEHOLDER)].map((m) => m[1]!));

/**
 * - A copy key's placeholders (contract.ts checks a prompt's; copy has none of its own check).
 * - A table key's placeholders per entry: each entry keeps exactly its own, so no entry can drop a `{{count}}` another
 *   entry still holds.
 */
export function quickwinTextChecks(
  meta: { kind: string; placeholders?: string[] },
  key: string,
  value: unknown
): ContentTestResult[] {
  const out: ContentTestResult[] = [];
  const entries = QUICKWIN_ENTRIES[key];
  if (entries && value && typeof value === "object" && !Array.isArray(value)) {
    const bad: string[] = [];
    for (const [entry, want] of Object.entries(entries)) {
      const v = (value as Record<string, unknown>)[entry];
      // A missing entry is the shape check's failure (contract.ts); here only its placeholders are read.
      if (typeof v !== "string") continue;
      const have = found(v);
      // G2: a name ending "?" may be used or left out ("n?": step_plan may say how many slides it plans).
      const may = want.filter((p) => p.endsWith("?")).map((p) => p.slice(0, -1));
      const missing = want.filter((p) => !p.endsWith("?") && !have.has(p));
      const unknown = [...have].filter((p) => !want.includes(p) && !may.includes(p));
      if (missing.length || unknown.length)
        bad.push(
          `${entry}: ${[
            missing.length ? `missing {{${missing.join("}}, {{")}}}` : "",
            unknown.length ? `unknown {{${unknown.join("}}, {{")}}}` : "",
          ]
            .filter(Boolean)
            .join("; ")}`
        );
    }
    out.push(bad.length ? fail("entry_placeholders", bad.join(" · ")) : pass("entry_placeholders"));
  } else if (meta.kind === "copy" && meta.placeholders && typeof value === "string") {
    const have = found(value);
    const want = meta.placeholders;
    const missing = want.filter((p) => !have.has(p));
    const unknown = [...have].filter((p) => !want.includes(p));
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
  }
  return out;
}

/** Quick-win defaults that fail their own contract today, with why (shared quickwins meta `knownFail`). */
export const QUICKWIN_DEFAULT_FAILS: Record<string, string> = { ...QUICKWIN_KNOWN_FAILS };
