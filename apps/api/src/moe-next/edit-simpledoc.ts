/**
 * Moe's `edit_simpledoc` tool: Moe changes what the simpledoc already holds (tighten, rewrite, fix, delete, move), in
 * place, with no card and no Accept. Two calls:
 *
 *   look  a part (by number or title) or all of it, each block with its code in [ ]; writes nothing. The server keeps
 *         each code's hash for the turn, so Moe never sees or copies one.
 *   ops   replace / insert_after / delete / move, by code; applied together or not at all (simpledoc blocks.ts),
 *         through the same write path as a filing (a version first, Sources merged, one transaction).
 *
 * The simpledoc's own sources show as `[D n]`. A figure Moe writes with a `[D n]` that the simpledoc already held with
 * that citation counts as sourced: it was checked when it was filed. Any other figure needs a source id Moe was shown
 * and goes through the filing's checks (prepareContent, checkFigures), exactly as put_in_report content does. No new
 * content checks: the words are the bench's (the tool description, Moe's lines, the chat line and hover).
 *
 * This module holds the spec, what the arguments ask for, the look view, the content made ready, and the wording. The
 * chat shell binds the tool to its turn (routes/moe/edit-simpledoc.ts).
 */
import {
  blockHashes,
  blockIdOf,
  docCitationsToD,
  docToMarkdown,
  layoutOf,
  documentMap,
  type BlockFailure,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import {
  FILING_SHAPES,
  type FilingEntry,
  type FilingShape,
  type IncomingSourceInput,
} from "@simplesurface/shared";
import { backs, type Figure } from "./numbers.js";
import { figuresInUnits } from "./figures-ledger.js";
import { mapUnits, sourceable } from "./update/guards.js";
import { prepareContent } from "./put-in-report.js";
import { calcRecords, checkFigures } from "./filing/figure-check.js";
import { leftOutNote, type LeftOut } from "./filing/leave-out.js";
import type { EvidenceStore } from "./evidence.js";
import type { ToolSpec } from "./llm.js";
import { specTexts, withSpecTexts } from "./spec-text.js";
import { defineNumber, defineTable, derive, fill } from "../moe-content/store.js";

/** A ProseMirror JSON node, as the simpledoc's top-level blocks hold it. */
type JNode = { type: string; attrs?: Record<string, unknown>; content?: JNode[]; text?: string };

/* ───────────────────────────── the spec (bench) ───────────────────────────── */

export const EDIT_SIMPLEDOC_SPEC: ToolSpec = {
  type: "function",
  function: {
    name: "edit_simpledoc",
    description:
      "Change what the simpledoc already holds, when the analyst asks: tighten, rewrite, fix, delete or move text, a " +
      "table or a part. Edit only when the analyst asks for a change or quotes a passage of the simpledoc; otherwise " +
      "answer in the chat. First call with `look` to see the part with each block's code in [ ]; then call with `ops`. " +
      "When the analyst selected text, its blocks are in the question with their codes: edit them without a look. " +
      "Change only the blocks the ask names and keep every other word as it is; in a block you rewrite, keep what " +
      "the ask does not touch word for word. The simpledoc's own sources show as [D n]: keep each with the fact it " +
      "backs. A new figure needs your source id, as in an answer; a figure without one is left out. To add new " +
      "material (an answer, a new part from your research), use put_in_report instead. The ops apply together or not " +
      "at all, the analyst sees them at once and can undo them; the result says what changed.",
    parameters: {
      type: "object",
      properties: {
        look: {
          type: "string",
          description:
            'The part to look at: its number ("2", "2.1"), its title, or "all". Writes nothing. Give look or ops, ' +
            "not both.",
        },
        ops: {
          type: "array",
          description: "The edits, in order; each sees the ones before it.",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["replace", "insert_after", "delete", "move"] },
              id: {
                type: "string",
                description:
                  "The code of the block, from look: ab12cd34ef in [p·ab12cd34ef]. A heading's code stands for its " +
                  'whole part when you delete or move it. insert_after also takes "top" (after the title).',
              },
              markdown: {
                type: "string",
                description:
                  "replace and insert_after: the new Markdown. A heading's replace is its new words only. After a " +
                  "heading, text goes at the start of its part and a new heading after the whole part.",
              },
              after: {
                type: "string",
                description:
                  'move: the code of the block it goes after, or "top". A part moved after a heading goes after ' +
                  "that whole part.",
              },
            },
            required: ["op", "id"],
          },
        },
      },
    },
  },
};

/** The tool's words (prompt:edit-simpledoc.SPEC), by path (spec-text.ts); its schema stays code. */
const SPEC_KEY = "prompt:edit-simpledoc.SPEC";
const specWords = defineTable(SPEC_KEY, specTexts(EDIT_SIMPLEDOC_SPEC));
/** The spec as the turn's content scope words it. */
export const editSimpledocSpec = (): ToolSpec =>
  derive("edit-simpledoc.SPEC", [SPEC_KEY], () => withSpecTexts(EDIT_SIMPLEDOC_SPEC, specWords()));

/* ───────────────────────────── Moe's lines (bench) ───────────────────────────── */

/** What Moe hears back, by what happened. Code picks the entry and fills it. */
const LINE = defineTable("prompt:edit-simpledoc.LINE", {
  done: 'Changed in the simpledoc "{{title}}": {{changes}}. The analyst sees it now, with Undo.{{notes}}{{now}}',
  /** After done: the blocks Moe wrote words into, as they now stand. */
  now: "What the simpledoc now says there, word for word (quote this, never your own draft):\n{{text}}",
  no_doc: "There is no simpledoc in this chat to change, so nothing was changed.",
  wrong: "Give either look or ops, not both and not neither. Nothing was changed.",
  bad_op:
    "Op {{n}} is not one of replace, insert_after, delete, move with the fields each needs. Nothing was changed.",
  no_handle:
    "Nothing was changed: {{id}} was not shown to you this turn. Call edit_simpledoc with look first, then use its codes.",
  changed:
    "Nothing was changed: the analyst has changed {{where}} since you looked. Look again and edit what is there now.",
  busy: "Nothing was changed: the analyst is typing in {{where}} right now. Say in one line that you left it alone.",
  missing: "Nothing was changed: {{where}} is no longer in the simpledoc.",
  sources: "Nothing was changed: the Sources list is kept by code and cannot be edited.",
  invalid:
    "Nothing was changed: op {{n}} cannot be done as asked (a heading takes one line; a block cannot move into itself; " +
    "write paragraphs, lists, quotes, headings and tables only).",
  empty: "Nothing was changed: op {{n}} has no text to write.",
  left_all:
    "Nothing was changed: op {{n}} had nothing left once its figures without a source were left out.{{notes}}",
  could_not: "Moe couldn't change the simpledoc, so nothing was changed.",
  same: "Nothing was changed: the simpledoc already says that, word for word. Don't call edit_simpledoc again for it.",
  no_part: 'There is no part "{{look}}". The parts are: {{parts}}.',
  look_head:
    'The simpledoc "{{title}}", {{scope}}. Edit a block by the code in its [ ]. Its own sources show as [D n].',
  selection_head:
    'The analyst selected text in the simpledoc "{{title}}". Its blocks, with their codes for edit_simpledoc (no ' +
    "look needed):",
  /** After selection_head: the part (or parts) of the simpledoc the selection is in, as partOf names them. */
  selection_part: "The selection is in {{where}}.",
  sources_line: "Its sources: {{list}}.",
  cut: "… cut here: look at one part for the rest.",
  all: "all of it",
  part: "part {{number}} · {{title}}",
  the_title: "its title",
  the_opening: "its opening",
});
export type EditLines = ReturnType<typeof LINE>;
/** Moe's lines as the content store has them. */
export const editLines = (): EditLines => LINE();

/** How much of the simpledoc one look shows, in characters. */
const lookChars = defineNumber("setting:edit-simpledoc.look_chars", 24_000);

/* ───────────────────────────── the chat line (bench) ───────────────────────────── */

/** The line under the answer and the margin's hover, in the analyst's words (copy:edit.*). */
const CHAT_LINE = defineTable("copy:edit.LINE", {
  rewrote: "Rewrote {{what}} in {{where}}",
  added: "Added {{what}} to {{where}}",
  removed: "Removed {{what}} from {{where}}",
  removed_part: "Removed {{what}}",
  moved: "Moved {{what}} to after {{where}}",
  moved_top: "Moved {{what}} to the top",
  joiner: "; ",
});
const NOUNS = defineTable("copy:edit.NOUNS", {
  paragraph_one: "a paragraph",
  paragraph_many: "{{n}} paragraphs",
  list_one: "a list",
  list_many: "{{n}} lists",
  quote_one: "a quote",
  quote_many: "{{n}} quotes",
  table_one: "a table",
  table_many: "{{n}} tables",
  chart_one: "a chart",
  chart_many: "{{n}} charts",
  heading_one: "a heading",
  heading_many: "{{n}} headings",
  block_one: "a block",
  block_many: "{{n}} blocks",
  // A part is named as the simpledoc shows it, by its title (a number only when the title writes one): the map's own
  // numbers are never on the page (staging 12 Nov, thread 8fbc4efa: "Rewrote a paragraph in part 2.2 · Growth
  // drivers"; thread 06440af9: "part 4 · 3. Leading manufacturers").
  part: "“{{title}}”",
  title: "the title",
  opening: "the opening",
});
const HOVER = defineTable("copy:edit.HOVER", {
  label: "Edited by Moe",
  keep: "Keep",
  undo: "Undo",
});
/** The margin hover's words on a block Moe edited, as the content store has them. */
export const editHover = (): { label: string; keep: string; undo: string } => ({ ...HOVER() });

/* ───────────────────────────── the arguments ───────────────────────────── */

export type RawOp = {
  op: "replace" | "insert_after" | "delete" | "move";
  id: string;
  markdown: string;
  after: string;
};

export type EditAsk =
  | { kind: "look"; look: string }
  | { kind: "ops"; ops: RawOp[] }
  | { kind: "wrong"; line: string };

const OPS = new Set(["replace", "insert_after", "delete", "move"]);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
/** At most this many ops in one call. */
const MAX_OPS = 30;

/** What the arguments ask for, or the line that says what is wrong with them. */
export function editAsk(args: Record<string, unknown>): EditAsk {
  const w = LINE();
  const look = typeof args.look === "string" ? args.look.trim() : null;
  const raw = Array.isArray(args.ops) ? (args.ops as unknown[]) : null;
  if ((look !== null && raw?.length) || (look === null && !raw?.length))
    return { kind: "wrong", line: w.wrong };
  if (look !== null) return { kind: "look", look };
  const ops: RawOp[] = [];
  for (const [i, o] of raw!.slice(0, MAX_OPS).entries()) {
    const r = (o && typeof o === "object" ? o : {}) as Record<string, unknown>;
    const op = str(r.op);
    const id = str(r.id);
    const markdown = typeof r.markdown === "string" ? r.markdown : "";
    const after = str(r.after);
    const okShape =
      OPS.has(op) &&
      !!id &&
      ((op !== "replace" && op !== "insert_after") || !!markdown.trim()) &&
      (op !== "move" || !!after);
    if (!okShape) return { kind: "wrong", line: fill(w.bad_op, { n: String(i + 1) }) };
    ops.push({ op: op as RawOp["op"], id, markdown, after });
  }
  return { kind: "ops", ops };
}

/**
 * The block id in what Moe passed: a bare code, or a whole handle ("[p·ab12cd34ef]", "part 2 · h2·ab12cd34ef"). The
 * last piece that is a known code wins; else the input as written.
 */
export function idIn(raw: string, known: { has(id: string): boolean }): string {
  const t = raw.trim();
  if (t === "top") return t;
  const pieces = t
    .replace(/[[\]]/g, " ")
    .split(/[\s·]+/)
    .filter(Boolean);
  for (let i = pieces.length - 1; i >= 0; i--) if (known.has(pieces[i]!)) return pieces[i]!;
  return pieces[pieces.length - 1] ?? t;
}

/* ───────────────────────────── the look view ───────────────────────────── */

/** The hash a code stands for: the block alone (replace), and its whole part for a heading (delete, move). */
export type Handle = { block: string; whole: string };

const KIND: Record<string, string> = {
  paragraph: "p",
  bulletList: "ul",
  orderedList: "ol",
  blockquote: "q",
  table: "t",
  chart: "c",
};

const blocksOf = (json: SimpleDocJSON): JNode[] =>
  ((json as { content?: JNode[] }).content ?? []) as JNode[];

const sourceNumbers = (json: SimpleDocJSON): Set<number> =>
  new Set(documentMap(json).sources.map((s) => s.n));

/** One block as Moe reads it: its code, then its Markdown with the simpledoc's own citations as [D n]. */
function blockLine(b: JNode, known: ReadonlySet<number>, number: string | null): string {
  const id = blockIdOf(b);
  const kind = b.type === "heading" ? `h${Number(b.attrs?.level) || 1}` : (KIND[b.type] ?? b.type);
  const code = `${kind}${id ? `·${id}` : ""}`;
  const handle = number ? `[part ${number} · ${code}]` : `[${code}]`;
  if (b.type === "chart") {
    const table = typeof b.attrs?.tableId === "string" ? ` (from table t·${b.attrs.tableId})` : "";
    return `${handle} chart: ${String(b.attrs?.title ?? "")}${table}`;
  }
  const md = docCitationsToD(
    docToMarkdown({ type: "doc", content: [b] } as SimpleDocJSON).trim(),
    known
  );
  if (b.type === "table") {
    const rows = b.content ?? [];
    const head = (rows[0]?.content ?? []).map((c) => plain(c)).join(" | ");
    return `${handle} table: ${head} (${Math.max(0, rows.length - 1)} rows)\n${md}`;
  }
  return `${handle} ${md}`;
}

const plain = (n: JNode): string =>
  n.type === "text" ? (n.text ?? "") : (n.content ?? []).map(plain).join(" ").trim();

/** The section number of each heading by its index (the map's numbering; "" for the title). */
function headingNumbers(json: SimpleDocJSON): Map<number, string> {
  const blocks = blocksOf(json);
  const bySid = new Map(documentMap(json).sections.map((s) => [s.sid, s.number]));
  const out = new Map<number, string>();
  blocks.forEach((b, i) => {
    const sid = b.type === "heading" ? b.attrs?.sid : undefined;
    const n = typeof sid === "string" ? bySid.get(sid) : undefined;
    if (n) out.set(i, n);
  });
  return out;
}

/** Index of the first block of the (first) managed Sources section, or the end. */
function sourcesStart(blocks: readonly JNode[]): number {
  return layoutOf(blocks).sections.find((s) => s.isSources)?.start ?? blocks.length;
}

/** The view and the handles it showed, or a line when no part matches. */
export type LookResult = { text: string; shown: Map<string, Handle> };

function linesFor(
  json: SimpleDocJSON,
  indexes: readonly number[],
  maxChars: number
): { lines: string[]; shown: Map<string, Handle>; cut: boolean } {
  const blocks = blocksOf(json);
  const known = sourceNumbers(json);
  const numbers = headingNumbers(json);
  const hashes = blockHashes(blocks);
  const lines: string[] = [];
  const shown = new Map<string, Handle>();
  let size = 0;
  for (const i of indexes) {
    const b = blocks[i]!;
    const line = blockLine(b, known, numbers.get(i) ?? null);
    if (size + line.length > maxChars && lines.length) return { lines, shown, cut: true };
    lines.push(line);
    size += line.length + 1;
    const id = blockIdOf(b);
    if (id && hashes.has(id)) shown.set(id, hashes.get(id)!);
  }
  return { lines, shown, cut: false };
}

function sourcesLine(json: SimpleDocJSON, w: EditLines): string {
  const sources = documentMap(json).sources.slice(0, 40);
  if (!sources.length) return "";
  const list = sources
    .map((s) => `[D${s.n}] ${s.title.slice(0, 80)}${s.url ? ` (${hostOf(s.url)})` : ""}`)
    .join("; ");
  return fill(w.sources_line, { list });
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url.slice(0, 40);
  }
}

/** `look`: a part by its number or title, or all of it (the Sources section summed up as [D n] lines). */
export function lookView(input: { json: SimpleDocJSON; title: string; look: string }): LookResult {
  const w = LINE();
  const blocks = blocksOf(input.json);
  const end = sourcesStart(blocks);
  const map = documentMap(input.json);
  const layout = layoutOf(blocks);
  const look = input.look.trim();
  let range: [number, number];
  let scope: string;
  if (!look || /^all$/i.test(look)) {
    range = [0, end];
    scope = w.all;
  } else {
    const lower = look.toLowerCase().replace(/^part\s+/, "");
    const hit =
      map.sections.find((s) => s.number && s.number === lower) ??
      map.sections.find((s) => s.title.toLowerCase() === lower) ??
      map.sections.find((s) => s.title.toLowerCase().includes(lower));
    const span = hit ? layout.sections.find((s) => s.sid === hit.sid && !s.isSources) : undefined;
    if (!hit || !span) {
      const parts = map.sections
        .filter((s) => s.number)
        .map((s) => `${s.number} · ${s.title}`)
        .join("; ");
      return { text: fill(w.no_part, { look, parts: parts || "none" }), shown: new Map() };
    }
    range = [span.start, Math.min(span.subtreeEnd, end)];
    scope = hit.number ? fill(w.part, { number: hit.number, title: hit.title }) : w.the_title;
  }
  const indexes = Array.from({ length: range[1] - range[0] }, (_, k) => range[0] + k);
  const out = linesFor(input.json, indexes, lookChars());
  const text = [
    fill(w.look_head, { title: input.title, scope }),
    ...out.lines,
    ...(out.cut ? [w.cut] : []),
    sourcesLine(input.json, w),
  ]
    .filter(Boolean)
    .join("\n");
  return { text, shown: out.shown };
}

/** The blocks `ids` as they stand now, in Moe's reading (their sources as [D n]), without codes; "" for none. */
export function landedText(json: SimpleDocJSON, ids: readonly string[]): string {
  const want = new Set(ids);
  const known = sourceNumbers(json);
  const text = blocksOf(json)
    .filter((b) => {
      const id = blockIdOf(b);
      return !!id && want.has(id) && b.type !== "chart";
    })
    .map((b) =>
      docCitationsToD(docToMarkdown({ type: "doc", content: [b] } as SimpleDocJSON).trim(), known)
    )
    .join("\n\n");
  return text.length > lookChars() ? `${text.slice(0, lookChars())}…` : text;
}

/** The analyst's selection in look form, for the question: the selected blocks with their codes. */
export function selectionView(input: {
  json: SimpleDocJSON;
  title: string;
  blockIds: readonly string[];
}): LookResult | null {
  const w = LINE();
  const want = new Set(input.blockIds);
  const blocks = blocksOf(input.json);
  const indexes = blocks.flatMap((b, i) => {
    const id = blockIdOf(b);
    return id && want.has(id) ? [i] : [];
  });
  if (!indexes.length) return null;
  const out = linesFor(input.json, indexes, lookChars());
  // Where it sits ("part 2 · Market size"), so "this part" and "this" read the same to Moe as to the analyst.
  const parts = [...new Set(indexes.map((i) => partOf(input.json, blockIdOf(blocks[i]!)!).where))];
  const text = [
    fill(w.selection_head, { title: input.title }),
    fill(w.selection_part, { where: parts.join(" and ") }),
    ...out.lines,
    ...(out.cut ? [w.cut] : []),
    sourcesLine(input.json, w),
  ]
    .filter(Boolean)
    .join("\n");
  return { text, shown: out.shown };
}

/* ───────────────────────────── where a block is ───────────────────────────── */

/** The part a block sits in, as the analyst reads it ("Market size", "the title", "the opening"); `number` is the map's. */
export function partOf(
  json: SimpleDocJSON,
  id: string
): { where: string; sid: string | null; number?: string } {
  const n = NOUNS();
  const blocks = blocksOf(json);
  const i = blocks.findIndex((b) => blockIdOf(b) === id);
  const map = documentMap(json);
  for (let k = i; k >= 0; k--) {
    const b = blocks[k]!;
    if (b.type !== "heading") continue;
    const sid = typeof b.attrs?.sid === "string" ? b.attrs.sid : null;
    const sec = map.sections.find((s) => s.sid === sid);
    if (!sec) continue;
    return sec.number
      ? { where: fill(n.part, { number: sec.number, title: sec.title }), sid, number: sec.number }
      : { where: n.title, sid };
  }
  return { where: n.opening, sid: null };
}

/* ───────────────────────────── the content, made ready ───────────────────────────── */

/** A `[D n]` group, and a group that mixes `D` ids with source ids ("[D3, S2]"). */
const D_GROUP = /\[\s*D\s?\d{1,4}(?:\s*,\s*D\s?\d{1,4})*\s*\]/g;
const ANY_GROUP = /\[([^[\]\n]{1,120})\]/g;
const ID_ITEM = /^(?:D\s?\d{1,4}|[SFCI]\d+(?:\.\d+)?)$/;

/** "[D3, S2]" → "[D3][S2]": the simpledoc's own sources apart from new ones, so each goes its own way. */
export function splitMixedGroups(markdown: string): string {
  return markdown.replace(ANY_GROUP, (whole, inner: string) => {
    const items = inner
      .split(/[,;]/)
      .map((x) => x.trim())
      .filter(Boolean);
    if (!items.length || !items.every((x) => ID_ITEM.test(x))) return whole;
    const d = items.filter((x) => /^D/.test(x));
    const rest = items.filter((x) => !/^D/.test(x));
    if (!d.length || !rest.length) return whole;
    return `[${d.join(", ")}][${rest.join(", ")}]`;
  });
}

const dCitesIn = (unit: string): Set<number> =>
  new Set(
    [...unit.matchAll(D_GROUP)].flatMap((m) =>
      [...m[0].matchAll(/\d{1,4}/g)].map((x) => Number(x[0]))
    )
  );

/** A figure the simpledoc holds, with the [D n] its sentence cites; `row` for a table row's (they cite by caption). */
export type DocFigure = { fig: Figure; cites: ReadonlySet<number>; row: boolean };

/** Every sourceable figure in the simpledoc (Sources left out), as Moe was shown it. */
export function docFigures(json: SimpleDocJSON): DocFigure[] {
  const blocks = blocksOf(json);
  const known = sourceNumbers(json);
  const md = blocks
    .slice(0, sourcesStart(blocks))
    .filter((b) => b.type !== "chart")
    .map((b) =>
      docCitationsToD(docToMarkdown({ type: "doc", content: [b] } as SimpleDocJSON).trim(), known)
    )
    .join("\n\n");
  const out: DocFigure[] = [];
  eachUnit(md, (unit, kind, figures) => {
    const cites = dCitesIn(unit);
    for (const f of figures) out.push({ fig: f, cites, row: kind === "row" });
    return undefined;
  });
  return out;
}

/** Walks the sentences and table rows of `markdown` with their sourceable figures (header rows skipped). */
function eachUnit(
  markdown: string,
  fn: (unit: string, kind: "prose" | "row", figures: Figure[], base: number) => string | undefined
): string {
  const records = figuresInUnits(markdown);
  let cursor = 0;
  return mapUnits(markdown, (unit, kind, row) => {
    const found = markdown.indexOf(unit, cursor);
    if (found >= 0) cursor = found + unit.length;
    if (row?.header) return undefined;
    const base = Math.max(found, 0);
    const inUnit = (
      found >= 0
        ? records.filter((f) => f.at >= found && f.end <= found + unit.length)
        : figuresInUnits(unit)
    ).filter(sourceable);
    return fn(unit, kind, inUnit, found >= 0 ? base : 0);
  });
}

/** Placeholder letters for a masked figure: no digits, so no check reads it as a number. */
const tokenOf = (i: number): string => {
  let s = "";
  let n = i;
  do {
    s = String.fromCharCode(97 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `⟦fig${s}⟧`;
};

/**
 * The figures the simpledoc already held with the [D n] their sentence cites (a table row's: any the simpledoc's
 * tables held) are put out of the checks' sight, so nothing that was checked when it was filed is left out now.
 */
export function maskDocSourced(
  markdown: string,
  doc: readonly DocFigure[]
): { markdown: string; unmask: (text: string) => string } {
  const masked = new Map<string, string>();
  const out = eachUnit(markdown, (unit, kind, figures, base) => {
    if (!figures.length) return undefined;
    const cites = dCitesIn(unit);
    const held = figures.filter((f) =>
      doc.some(
        (d) =>
          backs(f, d.fig) &&
          (([...cites].some((n) => d.cites.has(n)) && !d.row) || (kind === "row" && d.row))
      )
    );
    if (!held.length) return undefined;
    let text = unit;
    for (const f of [...held].sort((a, b) => b.at - a.at)) {
      const start = f.at - base;
      const end = f.end - base;
      if (start < 0 || end > text.length) continue;
      const token = tokenOf(masked.size);
      masked.set(token, text.slice(start, end));
      text = `${text.slice(0, start)}${token}${text.slice(end)}`;
    }
    return text;
  });
  return {
    markdown: out,
    unmask: (text) => text.replace(/⟦fig[a-z]+⟧/g, (t) => masked.get(t) ?? ""),
  };
}

/** One op's Markdown, made ready: citations numbered locally ([1] …), its sources, what was left out. */
export type PreparedMarkdown = {
  markdown: string;
  sources: IncomingSourceInput[];
  leftOut: LeftOut[];
};

/**
 * Moe's Markdown for one op, through the filing's checks: `[D n]` kept as written (the write path turns it back into
 * `[n]`), a figure the simpledoc already held with that citation kept as checked, every other figure needing a source
 * id that resolves (prepareContent) and found in that source (checkFigures).
 */
export function prepareEditMarkdown(input: {
  markdown: string;
  ev: EvidenceStore;
  question: string | null;
  doc: readonly DocFigure[];
  /** The simpledoc's Sources numbers: a bare [3] Moe wrote that the list has is read as [D3]. */
  known: ReadonlySet<number>;
  /** The simpledoc's own address (document://): what Moe read of it is cited by the sources it cites, never by itself. */
  self?: string | null;
}): PreparedMarkdown {
  const split = splitMixedGroups(docCitationsToD(input.markdown, input.known));
  const masked = maskDocSourced(split, input.doc);
  const prepared = prepareContent(masked.markdown, input.ev, input.question, {
    self: input.self ?? null,
  });
  const text = prepared.material.answers[0]?.markdown ?? "";
  if (!text.trim()) return { markdown: "", sources: [], leftOut: prepared.leftOut };
  const checked = checkFigures(
    text,
    (n) => prepared.material.sourceFigures?.[n] ?? null,
    [...(prepared.material.calcRecords ?? []), ...calcRecords(prepared.material.calcText ?? "")],
    { said: prepared.material.said ?? [] }
  );
  return {
    markdown: masked.unmask(checked.markdown).trim(),
    sources: prepared.material.sources,
    leftOut: [...prepared.leftOut, ...checked.leftOut],
  };
}

/** What was left out, in Moe's words ("" when nothing was). */
export const leftOutWords = (left: readonly LeftOut[]): string => {
  const note = leftOutNote(left);
  return note ? ` ${note}` : "";
};

/* ───────────────────────────── the result, in words ───────────────────────────── */

/** One op as code read it before writing: what it did, to which blocks, where. */
export type EditDone = {
  kind: "rewrote" | "added_to_part" | "removed" | "moved";
  /** The top-level block types it touched (the old ones for a delete or move). */
  types: string[];
  /** The part ("part 2 · Market size"), or the moved part's destination. */
  where: string;
  sid: string | null;
  /** A whole part was deleted or moved: its name. */
  part: string | null;
  /** A move to the top. */
  top?: boolean;
  /** The number of the part (`where`), typed for the answer check; absent outside a numbered part. */
  number?: string;
};

const NOUN_OF: Record<string, string> = {
  paragraph: "paragraph",
  bulletList: "list",
  orderedList: "list",
  blockquote: "quote",
  table: "table",
  chart: "chart",
  heading: "heading",
};

const isShape = (x: string | undefined): x is FilingShape =>
  !!x && (FILING_SHAPES as readonly string[]).includes(x);

/** "2 paragraphs and a table", from the block types. */
export function whatOf(types: readonly string[]): string {
  const n = NOUNS();
  const count = new Map<string, number>();
  for (const t of types) {
    const noun = NOUN_OF[t] ?? "block";
    count.set(noun, (count.get(noun) ?? 0) + 1);
  }
  const parts = [...count].map(([noun, k]) =>
    fill(k === 1 ? n[`${noun}_one` as "block_one"] : n[`${noun}_many` as "block_many"], {
      n: String(k),
    })
  );
  return parts.length > 1
    ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`
    : (parts[0] ?? "");
}

/**
 * The chat line and the filing's entries: ops of one kind in one part go together ("Rewrote 2 paragraphs in part 2 ·
 * Market size"); a whole part is named ("Removed part 3 · Conclusion").
 */
export function editSummary(done: readonly EditDone[]): { line: string; entries: FilingEntry[] } {
  const c = CHAT_LINE();
  const groups = new Map<string, EditDone & { all: string[] }>();
  for (const d of done) {
    const key = `${d.kind}|${d.where}|${d.part ?? ""}|${d.top ? 1 : 0}`;
    const g = groups.get(key);
    if (g && !d.part) g.all.push(...d.types);
    else groups.set(d.part ? `${key}|${groups.size}` : key, { ...d, all: [...d.types] });
  }
  const entries: FilingEntry[] = [];
  const said: string[] = [];
  let k = 0;
  for (const g of groups.values()) {
    const what = g.part ?? whatOf(g.all);
    const line =
      g.kind === "rewrote"
        ? fill(c.rewrote, { what, where: g.where })
        : g.kind === "added_to_part"
          ? fill(c.added, { what, where: g.where })
          : g.kind === "removed"
            ? g.part
              ? fill(c.removed_part, { what })
              : fill(c.removed, { what, where: g.where })
            : g.top
              ? fill(c.moved_top, { what })
              : fill(c.moved, { what, where: g.where });
    said.push(line);
    const shapes = [
      ...new Set(g.all.map((t) => NOUN_OF[t]).filter((x): x is FilingShape => isShape(x))),
    ];
    entries.push({
      changeId: `e${++k}`,
      where: g.where.slice(0, 200),
      sid: g.sid,
      kind: g.kind,
      what: what.slice(0, 200),
      ...(shapes.length ? { shapes } : {}),
      ...(g.number ? { part: g.number } : {}),
    });
  }
  return { line: said.join(c.joiner).slice(0, 400), entries };
}

/** The line Moe hears after a refused write, by the reason the write path gave. */
export function failureLine(reason: BlockFailure, n: number, where: string): string {
  const w = LINE();
  const vars = { n: String(n), where, id: where };
  switch (reason) {
    case "changed":
      return fill(w.changed, vars);
    case "busy":
      return fill(w.busy, vars);
    case "missing":
      return fill(w.missing, vars);
    case "sources":
      return w.sources;
    case "invalid":
      return fill(w.invalid, vars);
    case "empty":
      return fill(w.empty, vars);
  }
}
