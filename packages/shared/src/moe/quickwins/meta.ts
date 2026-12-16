/**
 * The content-store keys of the editability quick wins (content/quickwins, 21 Oct): every setting, rule and copy row of
 * the node editability audit outside the sandbox, made a key. Metadata only, like content.ts: each site registers its
 * own default (today's constant), so an empty store gives today's output byte for byte.
 *
 * Each key names the node and the slot it fills, so the registry (nodes.ts) shows it on its node with no second table.
 * Kept in this folder, apart from content.ts and nodes.ts, so the branches that add keys in parallel merge cleanly.
 *
 * Conventions:
 * - Settings are whole numbers (the store's value schema). A fraction is keyed in a whole unit named by its suffix:
 *   `_pct` (hundredths: a temperature of 0.7 is 70, a factor of 1.5 is 150), `_ms`, `_chars`, `_tokens`.
 * - Rules (`rule:` keys) are text. A `regex` rule is one pattern's source (the flags stay code); a `lines` rule is a
 *   word list, one entry a line; a `regex-lines` rule is one pattern a line. Each is compiled once per version, checked
 *   for catastrophic backtracking, size-capped, and run against fixed sample phrases (`match` / `miss`) at save.
 * - Text keys take `{{name}}` placeholders only (content store `fill`): no expressions. A table key lists the
 *   placeholders each entry must keep (`entries`).
 */

import type { ContentKeyMeta } from "../content.js";

/** How a rule key's text is read. */
export type RuleForm = "regex" | "lines" | "regex-lines";

export type RuleMeta = {
  form: RuleForm;
  /** The flags code compiles the pattern with (regex and regex-lines); never editable. */
  flags?: string;
  /** Phrases the rule must match (a regex rule: the pattern; a lines rule: some entry, as the site tests it). */
  match?: readonly string[];
  /** Phrases it must not match. */
  miss?: readonly string[];
  /** lines rules: how the site tests an entry against a phrase: as a whole word, a substring, or a whole host. */
  test?: "word" | "substring" | "host";
};

/** A slot the quick wins add to a node: its keys come from the keys that name it. */
export type QwSlot = {
  node: string;
  /** "<kind>:<name>", unique in its node. */
  id: string;
  kind: "config" | "copy" | "prompt" | "skill";
  label: string;
  /** Repo-root path of the file that registers the keys. */
  path: string;
  /** Text the file still holds (the registry test checks it). */
  anchor: string;
  /** Keys content.ts already lists (the v1 settings) that this slot shows, ahead of the quick-win keys naming it. */
  existing?: readonly string[];
};

/** A quick-win key: its metadata, plus where it shows on the map. */
export type QwKey = ContentKeyMeta & {
  /** The node and slot id it fills. */
  node: string;
  slot: string;
  /** Rule keys. */
  rule?: RuleMeta;
  /** Table keys: the placeholders each entry must keep, by entry. */
  entries?: Readonly<Record<string, readonly string[]>>;
  /** Other slots that show the same key (a key shared by several nodes' lines). */
  also?: readonly { node: string; slot: string }[];
  /**
   * Why today's default fails its own contract, when it does (a rule missing a sample phrase the audit names as a
   * defect). The default stays, so behaviour does not change; the
   * first bench edit fixes it, and an edit must pass.
   */
  knownFail?: string;
};

type More = Partial<Omit<ContentKeyMeta, "key" | "kind" | "label" | "value">> & {
  entries?: Readonly<Record<string, readonly string[]>>;
  also?: readonly { node: string; slot: string }[];
  knownFail?: string;
};

/** Builders bound to one node and slot. */
export function at(node: string, slot: string) {
  return {
    /** A whole-number setting with its hard range. */
    num: (name: string, label: string, min: number, max: number, step = 1): QwKey => ({
      key: `setting:${name}`,
      kind: "setting",
      label,
      value: "number",
      min,
      max,
      step,
      node,
      slot,
    }),
    /** A rule: a regex, a word list or a list of patterns. */
    rule: (
      name: string,
      label: string,
      rule: RuleMeta,
      more: { maxChars?: number; knownFail?: string } = {}
    ): QwKey => ({
      key: `rule:${name}`,
      kind: "rule",
      label,
      value: "text",
      maxChars: more.maxChars ?? 4_000,
      rule,
      ...(more.knownFail ? { knownFail: more.knownFail } : {}),
      node,
      slot,
    }),
    /** Text the analyst reads: copy checks (short; markdown only warns). */
    copy: (name: string, label: string, more: More = {}): QwKey => ({
      key: `copy:${name}`,
      kind: "copy",
      label,
      value: "text",
      ...more,
      node,
      slot,
    }),
    copyTable: (name: string, label: string, more: More = {}): QwKey => ({
      key: `copy:${name}`,
      kind: "copy",
      label,
      value: "table",
      ...more,
      node,
      slot,
    }),
    /** Text the model reads (a prompt, a tool result, a nudge). */
    prompt: (name: string, label: string, more: More = {}): QwKey => ({
      key: `prompt:${name}`,
      kind: "prompt",
      label,
      value: "text",
      ...more,
      node,
      slot,
    }),
    promptTable: (name: string, label: string, more: More = {}): QwKey => ({
      key: `prompt:${name}`,
      kind: "prompt",
      label,
      value: "table",
      ...more,
      node,
      slot,
    }),
  };
}

/** The placeholders a table's entries hold, all of them (the contract's whole-key check). */
export const allEntryPlaceholders = (entries: Readonly<Record<string, readonly string[]>>) => [
  ...new Set(Object.values(entries).flat()),
];
