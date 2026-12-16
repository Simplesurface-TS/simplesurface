/**
 * Smart update — what the chat found that the document might take in ("the material").
 *
 * Read from the thread's stored messages, never re-researched. Only the answers since the last applied update
 * for this document count (the marker is stored on the applied proposal: `materialThroughSeq`); when there are
 * none — e.g. the analyst undid the last update — the newest answer is used again.
 *
 * Every cited source gets one local number for the whole update, newest answer first, so the newest answer's
 * numbers are the ones the analyst saw on screen. Citations are written as bare `[n]` for the model; code turns
 * them into links at the end (guards.ts). An exa.ai library summary (no original page) is a source like any other;
 * its label says what it is (shared helpers, CEO decision #53, 2026-10-07).
 *
 * Each answer is also cut into PARTS at its headings ("A1.1" the opening text, "A1.2" the first headed part, …) so
 * the planner can send each part to the one change it belongs to, and each writer reads only its own parts.
 */
import { normUrl, type IncomingSourceInput } from "@simplesurface/shared";
import { mapUnits } from "./guards.js";
import { readFigures } from "../numbers.js";
import type { Figure, SourceFigures, SourceState } from "@simplesurface/shared/figures";
import { writtenCalculations } from "../filing/figure-check.js";
import { ledgerFor } from "../figures-ledger.js";
import { passageLinks } from "../filing/self-source.js";
import { sameText } from "../filing/same-document.js";
import { defineNumber } from "../../moe-content/store.js";

/** The segment shapes stored on `moe_messages.segments` that matter here. */
export type StoredSegment =
  | { type: "text"; text: string }
  | { type: "cite"; sourceIds: string[] }
  | { type: "update_proposal"; proposalId: string }
  | { type: string; [k: string]: unknown };

export type StoredToolCall = { tool_use_id: string; name: string; output?: unknown };

export type ThreadMessage = {
  sequenceNum: number;
  role: "user" | "assistant";
  segments: StoredSegment[];
  toolCalls: StoredToolCall[];
};

export type SessionSourceRow = {
  sourceId: string;
  url: string;
  title: string;
  /** The short text Moe read from the source (moe_sources.excerpt), when there is one. */
  excerpt?: string | null;
  /** The page text Moe kept (moe_sources.body_text: the whole page up to 200,000 characters), when there is one. */
  bodyText?: string | null;
  /**
   * moe_sources.read_status: how much of the source the body is. "full" = the page read whole, "cut" = the fetch hit its
   * cap, "excerpt" = the passages Moe was shown of a page it read, "snippet" = Moe never opened the page and the body is
   * its search results. Null on a row from before: see
   * {@link stateOfSource}.
   */
  readStatus?: string | null;
  /** The source's figure ledger (moe_source_figures), when the loader has it; else rebuilt from the body. */
  figures?: SourceFigures | null;
  /** moe_sources.published_at: the date the page says it was published (web search's Exa publishedDate), when known. */
  publishedAt?: Date | null;
  /** moe_sources.created_at: when Moe fetched the source. A published date on or after this day is a crawl date. */
  fetchedAt?: Date | null;
};

/**
 * moe_sources.read_status of a web page Moe only saw as search results and never opened (wave 1.2 A5): its body is
 * those results.
 */
export const SNIPPET_ONLY_STATUS = "snippet";
/** moe_sources.read_status of a page read whole, and of one the fetch cut at its cap. */
export const FULL_STATUS = "full";
export const CUT_STATUS = "cut";
/** moe_sources.read_status of a page Moe read but whose text it did not keep whole: the body is the passages it was shown. */
export const EXCERPT_STATUS = "excerpt";

/** A body of exactly this many characters, with no read_status, was cut by the old 12,000-character storage limit. */
const LEGACY_CUT_BODY_CHARS = 12_000;

/**
 * How much of a source its stored body is. The read_status says so for rows written now; a row from before has none:
 * its body is read as cut when it is as long as the old storage limit, and as the page otherwise; no body at all is
 * an excerpt (the short text Moe saw).
 */
export function stateOfSource(row: {
  bodyText?: string | null;
  readStatus?: string | null;
}): SourceState {
  const body = row.bodyText?.trim();
  if (!body) return "excerpt";
  if (row.readStatus === SNIPPET_ONLY_STATUS) return "search";
  if (row.readStatus === CUT_STATUS) return "cut";
  if (row.readStatus === EXCERPT_STATUS) return "excerpt";
  if (row.readStatus === FULL_STATUS) return "full";
  return body.length >= LEGACY_CUT_BODY_CHARS ? "cut" : "full";
}

export type Answer = {
  /** "A1" … in thread order. */
  id: string;
  seq: number;
  /** The analyst's message this answers, if any. */
  question: string | null;
  /** The answer as Markdown with bare `[n]` citations in the update's numbering. */
  markdown: string;
  /** Local numbers this answer cites. */
  sourceNs: number[];
  /** The answer cut at its headings, in order; together they are the whole answer. */
  parts: AnswerPart[];
};

export type AnswerPart = {
  /** "A1.1", "A1.2", … */
  id: string;
  /** The part's heading text, or null for the opening text. */
  heading: string | null;
  markdown: string;
  sourceNs: number[];
};

export type Material = {
  /** Oldest first. The last one is the newest answer. */
  answers: Answer[];
  sources: IncomingSourceInput[];
  /** Sequence number of the newest message the material covers (the next update starts after it). */
  throughSeq: number;
  /** True when nothing was new since the last update and the newest answer was taken again. */
  reused: boolean;
  /** Answers newer than the ones read that did not fit (more than MAX_ANSWERS were unfiled); still unfiled. */
  leftBehind?: number;
  /**
   * Every figure the update may state comes from here: the thread's research answers in full (never the copies
   * clipped for the planner or a writer) and the excerpts of the sources they cite. Checks only, never sent.
   */
  figureText: string;
  /**
   * The figure ledger of each numbered source (by local number): the records of its page text, else its excerpt, and
   * the state they were read in (full, cut, search, excerpt). The filing's figure check looks figures up in it
   * (filing/figure-check.ts). Checks only, never sent.
   */
  sourceFigures?: Record<number, SourceFigures>;
  /** The session's source id behind each local number (to find what Moe stored for it). */
  sourceIds?: Record<number, string>;
  /**
   * The results of the calculations Moe ran, one per line, in each unit each was stated in ("7,258.4 INR million =
   * 725.8 INR crore"). A figure that is one of them is backed by it. Checks only, never sent.
   */
  calcText?: string;
  /**
   * The same calculations as figure records (ids `t<seq>.C2`, with their expression and operands), from the answers'
   * run summaries. Checks only, never sent.
   */
  calcRecords?: Figure[];
  /**
   * What the analyst wrote in the chat, oldest first: a forecast worked out from a sourced figure at a growth rate they
   * gave ("growing 6% a year") is backed by it (filing/derived.ts). Checks only, never sent.
   */
  said?: string[];
};

export const UPDATE_TOOL = "moe_update";
export const UPDATE_RESULT_TOOL = "moe_update_result";
/** Filing (LEAD-CONTRACT.md Appendix F): one assistant message per filing, and one per thread for the report state. */
export const FILE_TOOL = "moe_file";
export const FILE_STATE_TOOL = "moe_file_state";
const OWN_TOOLS = new Set([UPDATE_TOOL, UPDATE_RESULT_TOOL, FILE_TOOL, FILE_STATE_TOOL]);

/** Most answers one update reads (the oldest unfiled first); the rest wait for the next one, and the filing says so. */
export const MAX_ANSWERS = 8;
/** One answer's text at most (~10k tokens); a longer one is cut at a paragraph. */
const MAX_ANSWER_CHARS = 40_000;
// content/quickwins: how much one filing reads (setting:update.max_answers, setting:update.max_answer_chars).
const maxAnswers = defineNumber("setting:update.max_answers", MAX_ANSWERS);
const maxAnswerChars = defineNumber("setting:update.max_answer_chars", MAX_ANSWER_CHARS);

/** A message as the answer count reads it: its role, its segments and the tool calls stored on it. */
type CountedMessage = {
  role: "user" | "assistant";
  segments: readonly { type: string; text?: unknown }[];
  toolCalls?: readonly { name: string }[];
};

/** True for the messages /update itself writes (the ask, the proposal, the outcome). */
export function isUpdateMessage(m: CountedMessage): boolean {
  if (m.segments.some((s) => s.type === "update_proposal")) return true;
  if ((m.toolCalls ?? []).some((t) => OWN_TOOLS.has(t.name))) return true;
  return m.role === "user" && /^\s*\/update\b/i.test(textOf(m));
}

/** A message's words: its text segments, never a note code wrote under it (a stored check line, persistence.ts). */
export function textOf(m: {
  segments: readonly { type: string; text?: unknown; note?: unknown }[];
}): string {
  return m.segments
    .map((s) => (s.type === "text" && typeof s.text === "string" && !s.note ? s.text : ""))
    .join("")
    .trim();
}

type StoredUpdateOutput = {
  status?: string;
  materialThroughSeq?: number;
  proposal?: { documentId?: string | null };
  result?: { documentId?: string; applied?: string[] };
};

/** Sequence number after which the chat is new to this document (0 = never updated from this thread). */
export function lastUpdateSeq(messages: ThreadMessage[], documentId: string | null): number {
  if (!documentId) return 0;
  let seq = 0;
  for (const m of messages) {
    for (const t of m.toolCalls) {
      if (t.name !== UPDATE_TOOL) continue;
      const o = (t.output ?? {}) as StoredUpdateOutput;
      // An update where nothing went in (all skipped, or every section changed meanwhile) moves nothing forward.
      if (o.status !== "applied" || (o.result?.applied?.length ?? 0) === 0) continue;
      const doc = o.result?.documentId ?? o.proposal?.documentId ?? null;
      if (doc === documentId) seq = Math.max(seq, o.materialThroughSeq ?? m.sequenceNum);
    }
  }
  return seq;
}

/**
 * The one numbering of the chat's answers (C1): answer n is the n-th assistant message with text that /update did not
 * write. A turn stopped or failed before its answer, and a card's or a job's own row, have no text and no number; a turn
 * that wrote one line and showed a card has text, so it is an answer. Keyed by the message's index in `messages`, which
 * the caller passes in the chat's order (sequence order). The history's `[Answer n]`, the briefing's THREAD list, the
 * outline's `from.answers` and the spreadsheet's "answer 2" all read this.
 */
export function answerNumbers(messages: readonly CountedMessage[]): Map<number, number> {
  const out = new Map<number, number>();
  messages.forEach((m, i) => {
    if (m.role === "assistant" && !isUpdateMessage(m) && textOf(m)) out.set(i, out.size + 1);
  });
  return out;
}

/** Research answers in the thread (no /update messages), oldest first, each with the question it answers. */
export function researchAnswers(
  messages: ThreadMessage[]
): { m: ThreadMessage; question: string | null }[] {
  const sorted = [...messages].sort((a, b) => a.sequenceNum - b.sequenceNum);
  const numbered = answerNumbers(sorted);
  const out: { m: ThreadMessage; question: string | null }[] = [];
  let question: string | null = null;
  sorted.forEach((m, i) => {
    if (m.role === "user" && !isUpdateMessage(m)) question = textOf(m) || null;
    else if (numbered.has(i)) out.push({ m, question });
  });
  return out;
}

/** Local citation numbers written in a Markdown text: "[3]", "[1, 2]". */
export function citedIn(markdown: string): number[] {
  const ns = new Set<number>();
  for (const m of markdown.matchAll(/\[(\d{1,4}(?:\s*,\s*\d{1,4})*)\](?!\()/g))
    for (const n of m[1]!.split(",")) ns.add(Number(n.trim()));
  return [...ns].sort((a, b) => a - b);
}

/** An answer cut at its headings (outside code fences). The opening text, if any, is the first part. */
export function partsOf(answerId: string, markdown: string): AnswerPart[] {
  const chunks: { heading: string | null; lines: string[] }[] = [{ heading: null, lines: [] }];
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const h = !fenced && /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) chunks.push({ heading: h[1]!, lines: [line] });
    else chunks[chunks.length - 1]!.lines.push(line);
  }
  return chunks
    .map((c) => ({ heading: c.heading, markdown: c.lines.join("\n").trim() }))
    .filter((c) => c.markdown)
    .map((c, k) => ({
      id: `${answerId}.${k + 1}`,
      heading: c.heading,
      markdown: c.markdown,
      sourceNs: citedIn(c.markdown),
    }));
}

const cut = (text: string, max: number): string => {
  if (text.length <= max) return text;
  const at = text.lastIndexOf("\n\n", max);
  return text.slice(0, at > max / 2 ? at : max).trimEnd();
};

/**
 * Builds the material for one update. `sources` are the thread's session sources (moe_sources rows).
 */
export function buildMaterial(input: {
  messages: ThreadMessage[];
  sources: SessionSourceRow[];
  documentId: string | null;
  /** Filing: the newest sequence number already filed (the marker is the greater of this and the /update one). */
  sinceSeq?: number;
  /** Filing: only these answers (by sequence number) — "Add to report" names one; a detour names a few. */
  onlySeqs?: ReadonlySet<number>;
  /** Filing: when nothing is new, take nothing (never the newest answer again). */
  noReuse?: boolean;
}): Material {
  const all = researchAnswers(input.messages);
  const since = Math.max(lastUpdateSeq(input.messages, input.documentId), input.sinceSeq ?? 0);
  let picked = input.onlySeqs
    ? all.filter((a) => input.onlySeqs!.has(a.m.sequenceNum))
    : all.filter((a) => a.m.sequenceNum > since);
  const reused = !input.onlySeqs && !input.noReuse && picked.length === 0 && all.length > 0;
  if (reused) picked = all.slice(-1);
  // More than fit: the oldest MAX_ANSWERS are read and the watermark stops after them, so the rest are still unfiled for
  // the next one (they were once marked filed and never written).
  const most = maxAnswers();
  const leftBehind = Math.max(0, picked.length - most);
  picked = picked.slice(0, most);

  const through = sourcesThrough(input.sources, input.documentId);
  // One local number per source (by session id, or by address for a source a passage of the simpledoc itself cites),
  // newest answer first; a source carried over from an earlier answer (below) is numbered after them.
  const numberOf = new Map<string, number>();
  const sources: IncomingSourceInput[] = [];
  const numberFor = (key: string): number | undefined => {
    const entry = through.entry(key);
    if (!entry) return undefined;
    if (!numberOf.has(key)) {
      const n = sources.length + 1;
      numberOf.set(key, n);
      sources.push({ localN: n, title: entry.title.slice(0, 1000), url: entry.url });
    }
    return numberOf.get(key);
  };
  for (const { m } of [...picked].reverse())
    for (const seg of m.segments)
      if (seg.type === "cite") for (const key of through.keys(seg)) numberFor(key);

  // Every figure the thread's answers state with a source: an answer that states one again without a source gets
  // the earlier answer's sources (a contents list typed again with no citations keeps its trail).
  const cited = citedFigures(all.map(({ m }) => m));

  const answers: Answer[] = picked.map(({ m, question }, i) => {
    let body = "";
    const ns = new Set<number>();
    const display = displayNumbers(m);
    for (const seg of m.segments) {
      if (seg.type === "text") {
        // A note code wrote under the answer (the check's "Not done: …", persistence.ts `note`) is not Moe's answer:
        // never material for a filing, a deck or a change.
        if ((seg as { note?: unknown }).note) continue;
        // A table's Source column carries the chat's numbers (harness-turn.ts): the update's numbers here.
        body += sourceColumn((seg as { text: string }).text, (k) => {
          const id = display.get(k);
          const key = id === undefined ? undefined : through.keyOf(id);
          return key === undefined ? undefined : numberOf.get(key);
        });
        continue;
      }
      if (seg.type !== "cite") continue;
      const marks: number[] = [];
      for (const key of through.keys(seg)) {
        const n = numberOf.get(key);
        if (n !== undefined && !marks.includes(n)) marks.push(n);
      }
      if (!marks.length) continue;
      marks.sort((a, b) => a - b).forEach((n) => ns.add(n));
      body = withCite(body, `[${marks.join(", ")}]`, (line) => LOCAL_CITE.test(line));
    }
    const id = `A${i + 1}`;
    const carried = carryOver(
      cut(body.replace(/[ \t]+$/gm, "").trim(), maxAnswerChars()),
      cited.filter((c) => c.seq < m.sequenceNum),
      // An earlier answer's citation of this simpledoc carries what it resolved to, never the simpledoc itself.
      (id) => {
        const key = through.keyOf(id);
        return key === undefined ? undefined : numberFor(key);
      }
    );
    carried.ns.forEach((n) => ns.add(n));
    return {
      id,
      seq: m.sequenceNum,
      question,
      markdown: carried.markdown,
      sourceNs: [...ns].sort((a, b) => a - b),
      parts: partsOf(id, carried.markdown),
    };
  });

  const throughSeq = picked.length ? picked[picked.length - 1]!.m.sequenceNum : since;
  const citedIds = new Set(
    all.flatMap(({ m }) =>
      m.segments.flatMap((seg) =>
        seg.type === "cite" ? ((seg as { sourceIds: string[] }).sourceIds ?? []) : []
      )
    )
  );
  const figureText = [
    ...all.map(({ m }) => textOf(m)),
    ...input.sources.filter((s) => citedIds.has(s.sourceId) && s.excerpt).map((s) => s.excerpt!),
  ].join("\n\n");
  // Each numbered source's ledger: its persisted records when it has them, else rebuilt from the text Moe stored
  // (figures-ledger.ts). The state says how much of the page they cover; a source with no text has no ledger.
  const sourceFigures: Record<number, SourceFigures> = {};
  const sourceIds: Record<number, string> = {};
  for (const [key, n] of numberOf) {
    const entry = through.entry(key);
    if (entry?.row) sourceIds[n] = entry.row.sourceId;
    const ledger = entry?.ledger() ?? null;
    if (ledger) sourceFigures[n] = ledger;
  }
  const { calcText, calcRecords } = answersCalcs(all);
  const said = analystSaid(input.messages);
  return {
    answers,
    sources,
    throughSeq,
    reused,
    ...(leftBehind ? { leftBehind } : {}),
    figureText,
    sourceFigures,
    sourceIds,
    ...(calcText ? { calcText } : {}),
    ...(calcRecords.length ? { calcRecords } : {}),
    ...(said.length ? { said } : {}),
  };
}

/** The address a document is read at (evidence.ts documentUrl), compared as a source's address is. */
const docKey = (documentId: string): string => normUrl(`document://${documentId}`);

/** One source as the simpledoc lists it: its entry, the session row when the chat stored it, and its ledger. */
type ThroughEntry = {
  title: string;
  url: string;
  row?: SessionSourceRow;
  ledger: () => SourceFigures | null;
};

/**
 * The sources a cite segment stands for in the simpledoc `documentId` (null: none yet), and each one's list entry and
 * ledger. A session source is itself, unless it is that simpledoc: a simpledoc is never its own source (staging 12 Nov,
 * thread 152cf6dd: a table filed into a simpledoc cited the simpledoc as its source). Then the passages the segment
 * cites stand for the sources they link to (keys "url:<address>"), each checked against the page Moe stored when the
 * chat has it, else against what Moe read of the simpledoc; for nothing, when they link to none.
 */
function sourcesThrough(
  rows: readonly SessionSourceRow[],
  documentId: string | null
): {
  keys: (seg: StoredSegment) => string[];
  /** A session id as a table's Source column names it: itself, or what its cite segments resolved it to. */
  keyOf: (id: string) => string | undefined;
  entry: (key: string) => ThroughEntry | undefined;
} {
  const byId = new Map(rows.map((r) => [r.sourceId, r]));
  const byUrl = new Map(rows.map((r) => [normUrl(r.url), r]));
  const self = documentId ? docKey(documentId) : null;
  const isSelf = (url: string) => !!self && normUrl(url) === self;
  // A workspace file that is a web page of the chat (the analyst uploaded the PDF Moe read online) is that page: one
  // document, listed once (filing/same-document.ts).
  const pageOf = new Map<string, string>();
  for (const r of rows) {
    if (!r.url.startsWith("document://") || isSelf(r.url)) continue;
    const page = rows.find((w) => /^https?:\/\//i.test(w.url) && sameText(w.bodyText, r.bodyText));
    if (page) pageOf.set(r.sourceId, page.sourceId);
  }
  const asPage = (id: string) => pageOf.get(id) ?? id;
  // The addresses the simpledoc's passages link to, each with the simpledoc's own row (what Moe read of it).
  const linked = new Map<string, { url: string; self: SessionSourceRow }>();
  // What each citation of the simpledoc resolved to, by its session id.
  const resolved = new Map<string, string[]>();
  return {
    keys: (seg) => {
      const cite = seg as {
        sourceIds?: string[];
        passages?: { excerpt?: unknown; sourceId?: unknown }[];
      };
      return (cite.sourceIds ?? []).flatMap((id) => {
        const row = byId.get(id);
        if (!row) return [];
        if (!isSelf(row.url)) return [asPage(id)];
        const texts = (cite.passages ?? []).flatMap((p) =>
          p.sourceId === id && typeof p.excerpt === "string" ? [p.excerpt] : []
        );
        // Read in the simpledoc's text as Moe read it: a chip's excerpt is clipped, often mid-link.
        const whole = row.bodyText ?? row.excerpt ?? null;
        const urls = [...new Set(texts.flatMap((t) => passageLinks(t, whole, isSelf)))];
        const keys = urls.map((u) => {
          const key = `url:${normUrl(u)}`;
          if (!linked.has(key)) linked.set(key, { url: u, self: row });
          return key;
        });
        resolved.set(id, [...new Set([...(resolved.get(id) ?? []), ...keys])]);
        return keys;
      });
    },
    keyOf: (id) => {
      const row = byId.get(id);
      if (!row) return undefined;
      return isSelf(row.url) ? resolved.get(id)?.[0] : asPage(id);
    },
    entry: (key) => {
      if (!key.startsWith("url:")) {
        const row = byId.get(key);
        if (!row || isSelf(row.url)) return undefined;
        return {
          title: row.title || row.url,
          url: row.url,
          row,
          ledger: () => ledgerFor(row, stateOfSource(row)),
        };
      }
      const found = linked.get(key);
      if (!found) return undefined;
      const row = byUrl.get(normUrl(found.url));
      return {
        title: row?.title || found.url,
        url: found.url,
        ...(row ? { row } : {}),
        // The page itself when the chat stored it, else what Moe read of the simpledoc, which states the figure with
        // that citation.
        ledger: () => ledgerFor(row ?? found.self, stateOfSource(row ?? found.self)),
      };
    },
  };
}

/** What the analyst wrote in a chat, oldest first (never Moe's words, never an update's own message). */
export function analystSaid(messages: readonly ThreadMessage[]): string[] {
  return [...messages]
    .sort((a, b) => a.sequenceNum - b.sequenceNum)
    .flatMap((m) => (m.role === "user" && !isUpdateMessage(m) && textOf(m) ? [textOf(m)] : []));
}

/** The calculations of one answer, as its run summary keeps them (strings and records). */
export type TurnCalcs = { calcs?: readonly string[]; calcRecords?: readonly Figure[] };

/**
 * The material with the calculations of the answer being filed as it is saved (routes/moe/orchestrator.ts): the
 * answer's run summary, where its calculations are kept, is written after the filing it asked for (staging 12 Nov,
 * thread 8fbc4efa: the forecast rows of a table Moe had worked out with calculate were all left out). Same lines and
 * records the summary will hold; none counted twice.
 */
export function withTurnCalcs(material: Material, turn: TurnCalcs | undefined): Material {
  if (!turn?.calcs?.length && !turn?.calcRecords?.length) return material;
  const lines = [
    ...new Set([
      ...(material.calcText ? material.calcText.split("\n") : []),
      ...(turn.calcs ?? []),
    ]),
  ];
  const ids = new Set((material.calcRecords ?? []).map((f) => f.id));
  const records = [
    ...(material.calcRecords ?? []),
    ...(turn.calcRecords ?? []).filter((f) => !ids.has(f.id)),
  ];
  return {
    ...material,
    ...(lines.length ? { calcText: lines.join("\n") } : {}),
    ...(records.length ? { calcRecords: records } : {}),
  };
}

/**
 * The results of the calculations the thread's answers ran, kept on each answer's run summary (`calcs`), and of those
 * an answer writes out ("92,500 ÷ 95.15"), one per line; and the same calculations as figure records (ids t<seq>.C2),
 * for the ledger's lookup of a worked-out figure. A figure that is one of them is backed by it, whichever answer states
 * it (buildMaterial), or whichever simpledoc part it was filed in (document-agents/deck-material.ts).
 */
export function answersCalcs(answers: readonly { m: ThreadMessage }[]): {
  calcText: string;
  calcRecords: Figure[];
} {
  return {
    calcText: [
      ...new Set(answers.flatMap(({ m }) => [...calcsOf(m), ...writtenCalculations(textOf(m))])),
    ].join("\n"),
    calcRecords: answers.flatMap(({ m }) => calcRecordsOf(m)),
  };
}

/**
 * The calculation results saved on an answer's run summary (routes/moe/harness-turn.ts summaryCalcs): the strings
 * (`calcs`), else, for a summary that has only records, the line each record's result stands for.
 */
function calcsOf(m: ThreadMessage): string[] {
  return m.segments.flatMap((seg) => {
    if (seg.type !== "run_summary") return [];
    const summary = (seg as { summary?: { calcs?: unknown; calcRecords?: unknown } }).summary;
    if (Array.isArray(summary?.calcs))
      return summary.calcs.filter((c): c is string => typeof c === "string");
    return calcRecordsOf(m)
      .filter((f) => !f.id.includes(":"))
      .map((f) => f.sentence);
  });
}

/** The calculations saved on an answer's run summary as figure records (ids `t<seq>.C2`), for the ledger. */
export function calcRecordsOf(m: ThreadMessage): Figure[] {
  return m.segments.flatMap((seg) => {
    if (seg.type !== "run_summary") return [];
    const records = (seg as { summary?: { calcRecords?: unknown } }).summary?.calcRecords;
    return Array.isArray(records)
      ? records.filter((f): f is Figure => !!f && typeof (f as Figure).id === "string")
      : [];
  });
}

/* ───────────────────────── sources carried with their figures ───────────────────────── */

/** A figure an answer states with a source: its value and unit, the answer, the session sources. */
type CitedFigure = { seq: number; value: number; unit: string | null; ids: string[] };

/** The chat's citation numbers of one answer, in order of first appearance (as the web numbers them). */
function displayNumbers(m: ThreadMessage): Map<number, string> {
  const out = new Map<number, string>();
  const seen = new Set<string>();
  for (const seg of m.segments)
    if (seg.type === "cite")
      for (const id of (seg as { sourceIds: string[] }).sourceIds ?? [])
        if (!seen.has(id)) {
          seen.add(id);
          out.set(seen.size, id);
        }
  return out;
}

/** Table rows' "[k]" citations rewritten through `map` (a number it does not know is dropped). */
function sourceColumn(text: string, map: (k: number) => number | undefined): string {
  if (!text.includes("|")) return text;
  return text
    .split("\n")
    .map((line) =>
      /^\s*\|/.test(line)
        ? line.replace(/\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\](?!\()/g, (_m, list: string) => {
            const ns = list
              .split(",")
              .map((k) => map(Number(k.trim())))
              .filter((n): n is number => n !== undefined);
            return ns.length ? `[${[...new Set(ns)].join(", ")}]` : "";
          })
        : line
    )
    .join("\n");
}

const LIST_LINE = /^\s*(?:[-*+]|\d+[.)])\s+\S/;
const LOCAL_CITE = /\[\d{1,4}(?:\s*,\s*\d{1,4})*\](?!\()/;

/**
 * A citation added to an answer's text. The chat gives a list one citation for the whole list, after it (one chip
 * after the block, harness-turn.ts): those sources belong to every item of the list, so the citation goes at the
 * end of each item that cites nothing itself (#97: never "no source" for an item its list gave sources, never a
 * lone line of citations). Elsewhere it goes where it was written, after the text so far.
 */
export function withCite(body: string, cite: string, cites: (line: string) => boolean): string {
  const text = body.replace(/[ \t]+$/, "");
  const nl = text.endsWith("\n");
  const lines = (nl ? text.slice(0, -1) : text).split("\n");
  let start = lines.length;
  while (start > 0 && LIST_LINE.test(lines[start - 1]!)) start--;
  if (start === lines.length) return `${text} ${cite}`;
  const items = Array.from({ length: lines.length - start }, (_, k) => start + k);
  const bare = items.filter((k) => !cites(lines[k]!));
  for (const k of bare.length ? bare : items) lines[k] = citeLine(lines[k]!, cite);
  return lines.join("\n") + (nl ? "\n" : "");
}

/** A citation at the end of a line, before its closing full stop ("… CAGR [3]."): the sentence it backs. */
export function citeLine(line: string, cite: string): string {
  const stop = /([.!?]["”’)]*)?\s*$/.exec(line)!;
  return `${line.slice(0, stop.index).trimEnd()} ${cite}${stop[1] ?? ""}`;
}

/** The figures each answer states with a source, sentence by sentence (table rows by their row's sources). */
function citedFigures(messages: ThreadMessage[]): CitedFigure[] {
  const out: CitedFigure[] = [];
  for (const m of messages) {
    const display = displayNumbers(m);
    let text = "";
    for (const seg of m.segments) {
      if (seg.type === "text")
        text += sourceColumn((seg as { text: string }).text, (k) =>
          display.has(k) ? k : undefined
        ).replace(
          /\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\](?!\()/g,
          (_m, list: string) =>
            ` ⟦${list
              .split(",")
              .map((k) => display.get(Number(k.trim())))
              .filter(Boolean)
              .join(",")}⟧`
        );
      else if (seg.type === "cite")
        text = withCite(
          text,
          `⟦${((seg as { sourceIds: string[] }).sourceIds ?? []).join(",")}⟧`,
          (line) => line.includes("⟦")
        );
    }
    mapUnits(text, (unit, _kind, row) => {
      if (row?.header) return undefined;
      const ids = [...unit.matchAll(/⟦([^⟧]*)⟧/g)].flatMap((x) => x[1]!.split(",").filter(Boolean));
      if (!ids.length) return undefined;
      for (const f of readFigures(unit.replace(/⟦[^⟧]*⟧/g, " ")))
        out.push({ seq: m.sequenceNum, value: f.value, unit: f.unit, ids });
      return undefined;
    });
  }
  return out;
}

/**
 * Each sentence or table row of an answer that states a figure with no citation, when an earlier answer stated the
 * same figure (same value, same unit) with sources: those sources are cited for it. Returns the new local numbers.
 */
function carryOver(
  markdown: string,
  earlier: CitedFigure[],
  numberFor: (id: string) => number | undefined
): { markdown: string; ns: number[] } {
  const ns = new Set<number>();
  if (!earlier.length) return { markdown, ns: [] };
  const out = mapUnits(markdown, (unit, kind, row) => {
    if (row?.header || /\[\d{1,4}(?:\s*,\s*\d{1,4})*\](?!\()/.test(unit)) return undefined;
    const figures = readFigures(unit);
    const ids = new Set(
      earlier
        .filter((c) => figures.some((f) => f.value === c.value && f.unit === c.unit))
        .flatMap((c) => c.ids)
    );
    const marks = [...ids]
      .map(numberFor)
      .filter((n): n is number => n !== undefined)
      .sort((a, b) => a - b);
    if (!marks.length) return undefined;
    marks.forEach((n) => ns.add(n));
    const cite = `[${[...new Set(marks)].join(", ")}]`;
    if (kind === "row") return unit.replace(/\s*\|\s*$/, ` ${cite} |`);
    const stop = /([.!?]["”’)]*)?\s*$/.exec(unit)!;
    return `${unit.slice(0, stop.index).trimEnd()} ${cite}${stop[1] ?? ""}`;
  });
  return { markdown: out, ns: [...ns].sort((a, b) => a - b) };
}

/**
 * An older answer, shortened deterministically for the planner: its headings and its first paragraph.
 * (v1 — no model call. The writer still gets the full text of any answer the planner picks.)
 */
export function summarizeAnswer(a: Answer, maxChars = 700): string {
  const lines = a.markdown.split("\n");
  const headings = lines
    .filter((l) => /^#{1,6}\s/.test(l))
    .map((l) => l.replace(/^#{1,6}\s+/, "").trim())
    .slice(0, 8);
  const firstPara =
    a.markdown
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .find((p) => p && !/^#{1,6}\s/.test(p) && !/^\|/.test(p)) ?? "";
  const parts = [
    firstPara.length > 400 ? `${firstPara.slice(0, 400).trimEnd()}…` : firstPara,
    headings.length ? `Headings: ${headings.join(" · ")}` : "",
  ].filter(Boolean);
  const out = parts.join("\n");
  return out.length > maxChars ? `${out.slice(0, maxChars).trimEnd()}…` : out;
}

/**
 * A title for a new document from the material: a short cut of the newest answer's first heading, else of its first
 * sentence. The analyst's question is the last resort only (an answer with no text), and never with its question mark:
 * a simpledoc is named for the work, not for what was asked (11 Nov).
 */
export function titleFromMaterial(material: Material, instructions: string): string {
  const newest = material.answers[material.answers.length - 1];
  return titleOfText(newest?.markdown ?? "", newest?.question || instructions || null);
}

/** The longest a title code makes runs (a new simpledoc's name): cut at a word. */
const SHORT_TITLE_CHARS = 70;

/** The words of a line as a title reads them: links, marks and citations out. */
const plainText = (s: string): string =>
  s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s*\[(?:[SFCI]?\d{1,4}(?:\.\d+)?(?:\s*,\s*)?)+\]/g, "")
    .replace(/[*_`~]/g, "")
    .trim();

/**
 * A short title from markdown: its first heading, else its first sentence of prose (headings, tables, code and
 * pictures skipped), else `fallback` (a question: its "?" goes), each cut short by shortTitle.
 */
export function titleOfText(markdown: string, fallback: string | null): string {
  const heading = markdown
    .split("\n")
    .map((l) => /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(l)?.[1])
    .find((h): h is string => !!h && !!plainText(h));
  if (heading) return shortTitle(heading);
  const prose = markdown
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter((b) => b && !/^(?:#|\||```|<!--|!\[)/.test(b))
    .map((b) => b.split("\n")[0]!.replace(/^(?:[-*+]|\d+[.)])\s+/, ""))
    .find((b) => plainText(b));
  return shortTitle(prose ?? fallback ?? "");
}

/**
 * A title cut short: plainTitle's first sentence with no question mark at its end, at most SHORT_TITLE_CHARS, cut at a
 * word (a dangling "and", "of" … goes with the cut).
 */
export function shortTitle(text: string): string {
  const t =
    plainTitle(text)
      .replace(/\s*\?+$/, "")
      .trim() || plainTitle("");
  if (t.length <= SHORT_TITLE_CHARS) return t;
  const at = t.slice(0, SHORT_TITLE_CHARS).lastIndexOf(" ");
  return t
    .slice(0, at > 20 ? at : SHORT_TITLE_CHARS)
    .replace(/[\s.,;:!?…–—-]+$/, "")
    .replace(/\s+(?:and|or|but|of|in|on|for|to|the|a|an|with|by|from|at|as|how|what|which)$/i, "");
}

/**
 * A report's title from a heading or a message, by a plain rule: links, markup and citations out, its first sentence
 * when that is not too short, at most 120 characters cut at a word. "Report" when nothing is left.
 */
export function plainTitle(text: string): string {
  const raw = text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s*\[(?:[SFCI]?\d{1,4}(?:\.\d+)?(?:\s*,\s*)?)+\]/g, "")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const first = raw.split(/(?<=[.!?])\s+/)[0] ?? raw;
  const base = first.length >= 12 ? first : raw;
  if (base.length <= 120) return base.replace(/[.,;:]+$/, "") || "Report";
  const at = base.slice(0, 120).lastIndexOf(" ");
  return base.slice(0, at > 20 ? at : 120).replace(/[\s.,;:!?…-]+$/, "") || "Report";
}
