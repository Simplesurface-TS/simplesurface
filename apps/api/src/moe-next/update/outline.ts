/**
 * Smart update — the sections a document plans but has not written yet, found by code.
 *
 * A working report often carries its own plan: a contents list or an outline with "Part 2 — … (not yet written)",
 * "2.1 Supplier map" and so on. A new section whose material fits a planned one takes that planned title, number and
 * place (creating the planned parent heading when it is missing), the way an analyst fills in their own plan.
 *
 * The planner reads the planned entries as a short list beside the map; code then holds the change to the plan:
 * the exact planned title, its heading level, and where it goes. Where it goes is decided again at apply, from the
 * changes the analyst actually accepted, so skipping "2.1" never strands "2.2" without its "Part 2" heading.
 */
import {
  idComment,
  newId,
  type DocMap,
  type DocMapSection,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";

type JNode = { type: string; attrs?: Record<string, unknown>; content?: JNode[]; text?: string };

/** One entry of the document's own outline, written or not. */
export type OutlineEntry = {
  /** As the outline writes it, the status marker removed: "2.1 Supplier map". */
  title: string;
  /** Index of the entry it is nested under, else null. */
  parent: number | null;
  /** The section that writes it (when written), else the id its new heading will get. */
  sid: string;
  /** True when the document already has this section. */
  inDoc: boolean;
  /** Own-content hash of the written section (to add a first subsection under it), else "". */
  hash: string;
  /** Heading level the section has, or will have. */
  level: number;
  /** Planned and not written: the entries the planner may fill. */
  planned: boolean;
};

export type Outline = { entries: OutlineEntry[] };

/** "(not yet written)", "— to come", "[TBD]" … at the end of an outline entry. */
const MARKER_WORDS =
  "not yet written|not written yet|yet to be written|to be written|to come|still to come|tbd|tbc|to be drafted|forthcoming|coming soon|planned|pending|in progress|not started";
const MARKER = new RegExp(
  `\\s*(?:[([]\\s*(?:${MARKER_WORDS})\\s*[)\\]]|[—–:-]\\s*(?:${MARKER_WORDS}))\\.?\\s*$`,
  "i"
);
/** A "written" / "done" status at the end of an entry (stripped from its title, not a plan marker). */
const DONE =
  /\s*(?:[([]\s*(?:written|done|complete|drafted)\s*[)\]]|[—–:-]\s*(?:written|done))\.?\s*$/i;
/** A label that introduces the document's outline. */
const CONTENTS_LABEL =
  /^\s*(?:table of contents|contents|toc|outline|structure|report structure|plan of the report|sections)\s*:?\s*$/i;
const PART_NO = /^\s*(?:part|section|chapter)\s+(\d+|[ivxlc]+)\b/i;
const DOTTED_NO = /^\s*(\d+(?:\.\d+)*)\.?\s+\S/;

const MAX_PLANNED_LINES = 24;
const LINE_CHARS = 100;

function textOf(n: JNode): string {
  if (n.type === "text") return n.text ?? "";
  if (n.type === "hardBreak") return " ";
  return (n.content ?? [])
    .map(textOf)
    .join(n.type === "paragraph" || n.type === "heading" ? "" : "\n");
}

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };
function romanToInt(s: string): number {
  let out = 0;
  const v = [...s.toLowerCase()].map((c) => ROMAN[c] ?? 0);
  v.forEach((n, i) => (out += n < (v[i + 1] ?? 0) ? -n : n));
  return out;
}

/** The number a title writes for itself: "Part 2 — …" → "part 2", "2.1 Supplier map" → "2.1"; else null. */
export function titleNumber(title: string): string | null {
  const p = PART_NO.exec(title);
  if (p) return `part ${/^\d+$/.test(p[1]!) ? Number(p[1]) : romanToInt(p[1]!)}`;
  const d = DOTTED_NO.exec(title);
  return d ? d[1]! : null;
}

/**
 * The part number a place names, as whereOf writes it or the heading carries it ("3 · Market size" → "3", "2.1
 * Supplier map" → "2.1", "Part IV" → "4"); undefined when it names none. A filing's entry keeps it typed (part).
 */
export function numberOfWhere(where: string): string | undefined {
  return titleNumber(where)?.replace(/^part /, "") ?? undefined;
}

/** Lower case, no number, no punctuation: "2.1 Supplier map" → "supplier map". */
function bareTitle(title: string): string {
  return title
    .replace(PART_NO, "")
    .replace(/^\s*\d+(?:\.\d+)*\.?\s+/, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

type RawEntry = { text: string; parent: number | null; marked: boolean; listed?: boolean };

/** Entries of one list block, nested items after their parent. */
function listEntries(list: JNode, parent: number | null, into: RawEntry[], inheritedMark: boolean) {
  for (const item of list.content ?? []) {
    if (item.type !== "listItem") continue;
    const kids = item.content ?? [];
    const para = kids.find((k) => k.type === "paragraph");
    const raw = squash(para ? textOf(para) : "");
    let idx = parent;
    let marked = inheritedMark;
    if (raw) {
      marked = inheritedMark || MARKER.test(raw);
      const text = squash(raw.replace(MARKER, "").replace(DONE, ""));
      into.push({ text, parent, marked });
      idx = into.length - 1;
    }
    for (const k of kids)
      if (k.type === "bulletList" || k.type === "orderedList") listEntries(k, idx, into, marked);
  }
}

/** Does this outline entry name this section? Same number, or the same words without the number. */
export function sameSection(entryTitle: string, sectionTitle: string): boolean {
  const a = titleNumber(entryTitle);
  const b = titleNumber(sectionTitle);
  if (a && b) return a === b;
  const x = bareTitle(entryTitle);
  return !!x && x === bareTitle(sectionTitle);
}

/**
 * A new part the report already has, so it is added to, never made twice: the same title, numbered or not ("3. Market
 * size" and "Market size"), or the same number with one title inside the other ("3. Market" and "3. Market size").
 * A shared number alone is not enough: "3. Market size" is not the report's "3. Pricing".
 */
export function samePart(newTitle: string, partTitle: string): boolean {
  const x = bareTitle(newTitle);
  const y = bareTitle(partTitle);
  if (!x || !y) return false;
  if (x === y) return true;
  const a = titleNumber(newTitle);
  return !!a && a === titleNumber(partTitle) && (x.includes(y) || y.includes(x));
}

/**
 * The document's own outline: the entries of a list that follows a "Contents" label, or of a list in which an entry
 * is marked "not yet written" (or "to come", "TBD" …). Entries the document already writes are kept (they anchor
 * where a planned one goes). Null when the document plans nothing it has not written.
 */
export function plannedOutline(json: SimpleDocJSON, map: DocMap): Outline | null {
  const blocks = ((json as { content?: JNode[] }).content ?? []) as JNode[];
  const raw: RawEntry[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.type !== "bulletList" && b.type !== "orderedList") continue;
    const prev = blocks[i - 1];
    const isLabelled = !!prev && CONTENTS_LABEL.test(textOf(prev));
    const entries: RawEntry[] = [];
    listEntries(b, null, entries, false);
    // A list counts only when it reads as an outline: introduced as one, or a numbered entry with a plan marker.
    const marked = entries.some((e) => e.marked && titleNumber(e.text));
    if (!isLabelled && !marked) continue;
    const offset = raw.length;
    for (const e of entries)
      raw.push({ ...e, parent: e.parent === null ? null : e.parent + offset, listed: isLabelled });
  }
  if (!raw.length) return null;

  const sections = map.sections.filter((s) => s.number && s.sid);
  const entries: OutlineEntry[] = raw.map((e) => {
    const s = sections.find((x) => sameSection(e.text, x.title));
    return {
      title: e.text.slice(0, 200),
      parent: e.parent,
      sid: s ? s.sid : newId(),
      inDoc: !!s,
      hash: s ? s.hash : "",
      level: s ? s.level : 0,
      // Marked (or under a marked entry), or listed in the contents but not in the document.
      planned: !s && (e.marked || !!e.listed),
    };
  });
  if (!entries.some((e) => e.planned)) return null;

  // Levels of the entries still to write: one below a parent, else the level written entries at the same depth
  // use, else the level the document's other top sections use.
  const depth = (i: number): number => {
    let d = 0;
    for (let p = entries[i]!.parent; p !== null; p = entries[p]!.parent) d++;
    return d;
  };
  const top = map.sections.filter((s) => s.number).map((s) => s.level);
  const topLevel = top.length ? Math.min(...top) : 2;
  const levelAt = (i: number): number => {
    const e = entries[i]!;
    if (e.level) return e.level;
    if (e.parent !== null) return (e.level = Math.min(levelAt(e.parent) + 1, 6));
    const d = depth(i);
    const peer = entries.find((x, j) => x.inDoc && depth(j) === d);
    return (e.level = Math.max(2, peer ? peer.level : topLevel));
  };
  entries.forEach((_, i) => levelAt(i));
  return { entries };
}

/* ───────────────────────── a contents list Moe writes ───────────────────────── */

/** One entry of a contents list: its title (number, status and citations removed) and the entry it is under. */
export type ContentsEntry = { title: string; parent: number | null };

/** "Part 2 — ", "2.1 ", "3 · ", "1) " at the start of a title: code numbers the parts itself. */
const LEAD_NUMBER =
  /^\s*(?:(?:part|section|chapter)\s+(?:\d{1,2}|[ivxlc]+)\b|\d{1,2}(?:\.\d{1,2})*\.?\)?)\s*[·:.—–-]?\s+/i;

function entryTitle(text: string): string {
  const plain = squash(
    text
      .replace(/\s*\[[^\]]*\]/g, "")
      .replace(MARKER, "")
      .replace(DONE, "")
  );
  return plain.replace(LEAD_NUMBER, "").trim() || plain;
}

/**
 * A contents list Moe writes for the report (a TOC, an outline): its entries, read the way the report's own outline
 * is (`listEntries`), when the text is nothing but headings and lists. A "Contents" label is skipped, and a first
 * level-1 heading is the list's title. Null when it carries anything else (a paragraph, a table), so prose is filed
 * as prose.
 */
export function contentsList(
  json: SimpleDocJSON
): { title: string | null; entries: ContentsEntry[] } | null {
  const blocks = ((json as { content?: JNode[] }).content ?? []) as JNode[];
  const raw: RawEntry[] = [];
  let title: string | null = null;
  // The heading entries open at this point, so a list under a heading is nested under it.
  const open: { at: number; level: number }[] = [];
  for (const b of blocks) {
    const text = squash(textOf(b));
    if (b.type === "paragraph") {
      if (!text || CONTENTS_LABEL.test(text)) continue;
      return null;
    }
    if (b.type === "heading") {
      if (CONTENTS_LABEL.test(text)) continue;
      const level = Number(b.attrs?.level ?? 2);
      if (level === 1 && title === null && !raw.length) {
        title = squash(text.replace(/\s*\[[^\]]*\]/g, ""));
        continue;
      }
      while (open.length && open[open.length - 1]!.level >= level) open.pop();
      raw.push({ text, parent: open.length ? open[open.length - 1]!.at : null, marked: false });
      open.push({ at: raw.length - 1, level });
      continue;
    }
    if (b.type === "bulletList" || b.type === "orderedList") {
      listEntries(b, open.length ? open[open.length - 1]!.at : null, raw, false);
      continue;
    }
    return null;
  }
  const entries = raw.map((e) => ({ title: entryTitle(e.text).slice(0, 200), parent: e.parent }));
  return entries.length ? { title, entries } : null;
}

/* ───────────────────────── placeholders ───────────────────────── */

/** The body a planned, unwritten part carries (filing: a contents list Moe puts in the report writes it). */
export const PLACEHOLDER = "To come";
/** "To come", "(to come)", "TBD", "Not yet written." … as a section's whole body. */
const PLACEHOLDER_BODY = new RegExp(
  `^\\s*[([]?\\s*(?:${MARKER_WORDS})\\s*[)\\]]?\\s*[.…]*\\s*$`,
  "i"
);

/** True when these blocks (a section's own body) are nothing but a placeholder paragraph. */
export function isPlaceholderBody(body: readonly JNode[]): boolean {
  const real = body.filter((b) => !(b.type === "paragraph" && !(b.content && b.content.length)));
  return (
    real.length === 1 && real[0]!.type === "paragraph" && PLACEHOLDER_BODY.test(textOf(real[0]!))
  );
}

/**
 * Sections whose only body is a placeholder: planned parts the report has not written yet (LEAD-CONTRACT.md Appendix F §3).
 * A filing fills one by replacing the placeholder, never by appending under it.
 */
export function placeholderSids(json: SimpleDocJSON): Set<string> {
  const blocks = ((json as { content?: JNode[] }).content ?? []) as JNode[];
  const out = new Set<string>();
  const heads = blocks.flatMap((b, i) => (b.type === "heading" ? [i] : []));
  heads.forEach((start, h) => {
    const end = heads[h + 1] ?? blocks.length;
    const sid = blocks[start]!.attrs?.sid;
    if (typeof sid === "string" && sid && isPlaceholderBody(blocks.slice(start + 1, end)))
      out.add(sid);
  });
  return out;
}

/**
 * The first part with no material (a placeholder body or no body at all) among the report's top-level parts, as
 * the analyst reads it ("3 · Suppliers"), else null. Used for "Back to the report".
 */
export function firstEmptyPart(
  map: DocMap,
  placeholders: ReadonlySet<string>
): { sid: string; where: string } | null {
  const parts = map.sections.filter((s) => s.number && s.sid);
  const top = parts.length ? Math.min(...parts.map((s) => s.level)) : 2;
  const empty = parts.find((s) => s.level === top && (placeholders.has(s.sid) || s.words === 0));
  return empty ? { sid: empty.sid, where: whereOf(empty) } : null;
}

/** "1 · Market size": the heading as written when it carries its number, else the map's number before it. */
export function whereOf(s: Pick<DocMapSection, "number" | "title">): string {
  const title = s.title.replace(/\s+/g, " ").trim();
  if (!s.number || titleNumber(title)) return title;
  return `${s.number} · ${title}`;
}

/** The planner's short list of what the document plans but has not written ("" when nothing). */
export function plannedText(outline: Outline | null): string {
  if (!outline) return "";
  const { entries } = outline;
  const lines: string[] = [];
  entries.forEach((e) => {
    if (!e.planned || lines.length >= MAX_PLANNED_LINES) return;
    let d = 0;
    for (let p = e.parent; p !== null && !entries[p]!.inDoc; p = entries[p]!.parent) d++;
    const parent = e.parent !== null ? entries[e.parent]! : null;
    const under = parent?.inDoc ? ` (under ${parent.title.slice(0, 50)})` : "";
    const line = `${"  ".repeat(d)}- ${e.title}${under}`;
    lines.push(line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS - 1)}…` : line);
  });
  return lines.join("\n");
}

/** The planned, unwritten entry a new section's title names, else null. */
export function matchPlanned(outline: Outline | null, title: string): number | null {
  if (!outline || !title.trim()) return null;
  const i = outline.entries.findIndex((e) => e.planned && sameSection(e.title, title));
  return i < 0 ? null : i;
}

/** One planned section of a proposal: the outline entry it fills and its own heading + body. */
export type OutlineChange = { id: string; entry: number; markdown: string };

export type PlacedOp =
  | { kind: "insert_after"; afterSid: string | null; markdown: string }
  | { kind: "append_to_section"; sid: string; expectHash: string; markdown: string };

/** A heading line that carries its sid, so a later op can place a section after it. */
export const headingLine = (level: number, title: string, sid: string): string =>
  `${"#".repeat(level)} ${title} ${idComment({ sid })}`;

/** The heading's id comments removed (for the preview card). */
export const withoutIds = (markdown: string): string =>
  markdown.replace(/[ \t]*<!-- ss \{[^\n]*?\} -->/g, "");

/**
 * Where each planned change goes, given the ones that will be written (in this order): after the nearest earlier
 * sibling that exists (in the document or written by an earlier change); else as the first subsection of its
 * parent; else with its missing parent heading created in front of it, placed the same way one level up.
 */
export function placePlanned(outline: Outline, changes: OutlineChange[]): Map<string, PlacedOp> {
  const { entries } = outline;
  const present = new Set(entries.filter((e) => e.inDoc).map((e) => e.sid));
  const out = new Map<string, PlacedOp>();

  const place = (i: number, markdown: string, created: string[]): PlacedOp => {
    const e = entries[i]!;
    created.push(e.sid);
    for (let j = i - 1; j >= 0; j--) {
      if (entries[j]!.parent === e.parent && present.has(entries[j]!.sid))
        return { kind: "insert_after", afterSid: entries[j]!.sid, markdown };
    }
    if (e.parent === null) return { kind: "insert_after", afterSid: null, markdown };
    const p = entries[e.parent]!;
    if (p.inDoc) return { kind: "append_to_section", sid: p.sid, expectHash: p.hash, markdown };
    if (present.has(p.sid)) return { kind: "insert_after", afterSid: p.sid, markdown };
    return place(e.parent, `${headingLine(p.level, p.title, p.sid)}\n\n${markdown}`, created);
  };

  for (const c of [...changes].sort((a, b) => a.entry - b.entry)) {
    const created: string[] = [];
    out.set(c.id, place(c.entry, c.markdown, created));
    for (const sid of created) present.add(sid);
  }
  return out;
}

/* ───────────────────────── new parts, in order ───────────────────────── */

/** The part number a title gives itself ("3. Pricing", "Part 3 — …", "3 · Pricing" → 3); a subsection's ("3.1") is null. */
export function partNumber(title: string): number | null {
  const n = titleNumber(title);
  if (!n) return null;
  const m = /^(?:part )?(\d+)$/.exec(n);
  return m ? Number(m[1]) : null;
}

/** One new section of an update, in the order the update writes them. */
export type NewPart = {
  id: string;
  title: string;
  level: number;
  /** The planner's anchor (a section of the map), else null. */
  afterSid: string | null;
  /** The id its heading carries, so a later new part can follow it; null when nothing may follow it. */
  sid: string | null;
  markdown: string;
};

export type PartOp =
  | { kind: "insert_after"; afterSid: string | null; markdown: string }
  | { kind: "insert_end"; markdown: string };

/**
 * Where each new section goes, so parts keep their order (several in one update keep theirs): a numbered part
 * ("3. …") goes after the highest-numbered part below it, else before the lowest-numbered part above it; any other
 * new section goes after the planner's anchor, else at the end of the report (before Sources). A new part written
 * earlier in the same update counts as a part when it carries a `sid`.
 */
export function placeNewParts(map: DocMap, parts: NewPart[]): Map<string, PartOp> {
  const numbered = map.sections.filter((s) => s.number && s.sid);
  const top = numbered.length
    ? Math.min(...numbered.map((s) => s.level))
    : Math.min(...parts.map((p) => p.level), 6);
  // The report's top-level parts in order, as this update builds them.
  const order: { sid: string; n: number | null }[] = numbered
    .filter((s) => s.level === top)
    .map((s) => ({ sid: s.sid, n: partNumber(s.title) }));
  const topOf = (sid: string): number => {
    const at = map.sections.findIndex((s) => s.sid === sid);
    for (let i = at; i >= 0; i--) {
      const k = order.findIndex((o) => o.sid === map.sections[i]!.sid);
      if (k >= 0) return k;
    }
    return -1;
  };
  const out = new Map<string, PartOp>();
  for (const p of parts) {
    const n = p.level === top ? partNumber(p.title) : null;
    const entry = { sid: p.sid ?? "", n };
    const add = (at: number) => {
      if (p.level === top && p.sid) order.splice(at, 0, entry);
    };
    if (n !== null) {
      let lower = -1;
      order.forEach((o, k) => {
        if (o.n !== null && o.n < n && (lower < 0 || o.n >= order[lower]!.n!)) lower = k;
      });
      if (lower >= 0) {
        out.set(p.id, { kind: "insert_after", afterSid: order[lower]!.sid, markdown: p.markdown });
        add(lower + 1);
        continue;
      }
      let higher = -1;
      order.forEach((o, k) => {
        if (o.n !== null && o.n > n && (higher < 0 || o.n < order[higher]!.n!)) higher = k;
      });
      if (higher >= 0) {
        const before = order[higher - 1];
        out.set(p.id, {
          kind: "insert_after",
          afterSid: before ? before.sid : null,
          markdown: p.markdown,
        });
        add(higher);
        continue;
      }
    }
    if (p.afterSid && map.sections.some((s) => s.sid === p.afterSid)) {
      out.set(p.id, { kind: "insert_after", afterSid: p.afterSid, markdown: p.markdown });
      add(topOf(p.afterSid) + 1);
      continue;
    }
    out.set(p.id, { kind: "insert_end", markdown: p.markdown });
    add(order.length);
  }
  return out;
}

/** A heading's id comment at the end of its line (a string: "<!--" may not open a regex literal in a module). */
const SS_TAIL = new RegExp("[ \\t]*<!-- ss (\\{[^\\n]*?\\}) -->[ \\t]*$");

/** The leading heading of `markdown` with this card headline (kept when the heading already has one). */
export function withHeadline(markdown: string, headline: string | null): string {
  if (!headline) return markdown;
  const lines = markdown.split("\n");
  const at = lines.findIndex((l) => l.trim());
  const line = lines[at];
  if (!line || !/^\s{0,3}#{1,6}\s/.test(line)) return markdown;
  const m = SS_TAIL.exec(line);
  let attrs: Record<string, unknown> = {};
  if (m) {
    try {
      attrs = JSON.parse(m[1]!) as Record<string, unknown>;
    } catch {
      return markdown;
    }
  }
  if (attrs.headline) return markdown;
  lines[at] = `${m ? line.slice(0, m.index) : line.trimEnd()} ${idComment({ ...attrs, headline })}`;
  return lines.join("\n");
}

/* ───────────────────────── figures the report already has ───────────────────────── */

/** A part that sums up the report: it keeps its key figures, with their sources, even when other parts state them. */
export const isSummaryPart = (title: string): boolean =>
  /\b(?:executive summary|summary|key findings|conclusions?|recommendations?)\b/i.test(title);

/** "part 3": a section as a part of the report (its own number, else the map's), for "repeats part 3". */
export function partName(map: DocMap, sid: string): string {
  const at = map.sections.findIndex((s) => s.sid === sid);
  const numbered = map.sections.filter((s) => s.number);
  const top = numbered.length ? Math.min(...numbered.map((s) => s.level)) : 2;
  for (let i = at; i >= 0; i--) {
    const s = map.sections[i]!;
    if (s.number && s.level === top) return `part ${partNumber(s.title) ?? s.number}`;
  }
  return whereOf(map.sections[at] ?? { number: "", title: "the simpledoc" });
}

/**
 * For each figure (from `figures`) the report already states, the section that states it: one per figure, in the
 * report's order. Same value and unit (`same` decides), however it is written.
 */
export function figuresInReport<F>(
  map: DocMap,
  figures: F[],
  read: (text: string) => F[],
  same: (a: F, b: F) => boolean
): { figure: F; sid: string; written: string }[] {
  const out: { figure: F; sid: string; written: string }[] = [];
  for (const f of figures) {
    for (const s of map.sections) {
      if (!s.sid || !s.number) continue;
      const hit = s.figures.find((x) => read(x.text).some((r) => same(f, r)));
      if (hit) {
        out.push({ figure: f, sid: s.sid, written: hit.text });
        break;
      }
    }
  }
  return out;
}
