/**
 * The facts a file is made from (a small slice of the later facts store): the analyst's request, the chat answer(s)
 * with their [n] citations, the analyst's uploads as stored (the original bytes), and every source those answers cite,
 * read again IN FULL (Moe keeps only ~12,000 characters of a page; the maker needs the whole table). Each source is
 * capped at 200,000 characters, and a cut or a fallback to the stored text is said in `notes` (the job's trace).
 *
 * Pure apart from `readFull` (injected): the job runner's services bind it to the readers below.
 */
import {
  buildMaterial,
  researchAnswers,
  stateOfSource,
  textOf,
  type SessionSourceRow,
  type ThreadMessage,
} from "../moe-next/update/material.js";
import {
  WHOLE_PAGE_CAP,
  readSourceFull,
  type FullRead,
  type ReadFull,
} from "../moe-next/readers/page.js";
import { PDF_STORED_CHARS } from "../moe-next/readers/types.js";
import type { SourceFigures } from "@simplesurface/shared/figures";
import { storedText } from "../moe-next/figures-ledger.js";
import type { SourcedFigure } from "../moe-next/sourced-figures.js";
import { normUrl } from "@simplesurface/shared";
import type { MakerSource, MakerUpload } from "./types.js";
import { defineNumber } from "../moe-content/store.js";

export const SOURCE_CAP_CHARS = WHOLE_PAGE_CAP;
/** The analyst's own file (a workspace file Moe read, at its document:// address): as much as the reader stores. */
export const OWN_FILE_CAP_CHARS = PDF_STORED_CHARS;
const isOwnFile = (url: string | null | undefined) => /^document:\/\//i.test(url ?? "");
/** Most sources one file reads in full (the answers rarely cite more; the rest keep their stored text). */
const MAX_FULL_READS = 12;
/** The store's read of it (setting:maker.max_full_reads), once per material gathered. */
const maxFullReads = defineNumber("setting:maker.max_full_reads", MAX_FULL_READS);
/**
 * How many answers a file is made from when the request names none (setting:maker.default_answers): the one the offer
 * sits under (else the newest) and the ones just before it. 1 = that answer alone.
 */
const defaultAnswers = defineNumber("setting:maker.default_answers", 1);

/** What Moe passes on from the analyst (make_file), kept on the offer. Their words, never invented. */
export type MakerRequest = {
  /** What the analyst asked for, in their words. */
  what: string;
  /** The analyst's assumptions for a model, in their words (growth, discount rate, price…). */
  assumptions?: string | null;
  /**
   * Figures Moe read in a source the chat read, checked at the offer (asks.ts offerArgs), each with the source's title
   * and page: source figures for the file, never assumptions.
   */
  figures?: SourcedFigure[] | null;
  /** Which answers of the chat to build from, by number (1 = the first answer); empty = the answer the offer sits under. */
  answers?: number[] | null;
  /** Which uploads (workspace files) to build from, by name. */
  uploads?: string[] | null;
  /** The slide maker's fields (slides, reader, edit…), kept as given. */
  extra?: Record<string, unknown>;
};

// The page readers moved to moe-next/readers/page.ts (the chat's read tool uses the same ones); re-exported here.
export { readSourceFull };
export type { FullRead, ReadFull };

export type GatheredMaterial = {
  /** The chosen answers as one Markdown text, with their sources listed at the end. */
  answer: string | null;
  /** Answer numbers used (1-based, thread order). */
  answerNumbers: number[];
  sources: MakerSource[];
  uploads: MakerUpload[];
  /**
   * Text the file's figures may also be traced to: every answer of the chat and the analyst's own messages. A figure
   * printed there is traced even when the file was made from one answer only.
   */
  alsoTraced?: string[];
  /** The analyst's own messages, joined: what a simplesheet's checks hold an input "the analyst's" to. */
  said?: string;
  /** Plain notes for the trace: a source cut at the cap, read from the stored text only, an upload not found. */
  notes: string[];
  /** Provider cost of the full re-reads. */
  usd: number;
};

/** The answers to build from: the ones the request names, else the answer the offer sits under, else the newest. */
export function pickAnswers(
  messages: ThreadMessage[],
  req: Pick<MakerRequest, "answers">,
  offerId: string | null
): { seqs: Set<number>; numbers: number[] } {
  const all = researchAnswers(messages);
  const bySeq = (seq: number) => all.findIndex((a) => a.m.sequenceNum === seq);
  const named = (req.answers ?? []).filter((n) => Number.isInteger(n) && n >= 1 && n <= all.length);
  if (named.length) {
    const numbers = [...new Set(named)].sort((a, b) => a - b);
    return { seqs: new Set(numbers.map((n) => all[n - 1]!.m.sequenceNum)), numbers };
  }
  if (!all.length) return { seqs: new Set(), numbers: [] };
  const holder = offerId
    ? messages.find((m) =>
        m.segments.some(
          (s) => s.type === "file_offer" && (s as { offerId?: string }).offerId === offerId
        )
      )
    : undefined;
  let pick = all.length - 1;
  if (holder) {
    const own = bySeq(holder.sequenceNum);
    if (own >= 0) pick = own;
    else {
      const before = all.filter((a) => a.m.sequenceNum < holder.sequenceNum);
      if (before.length) pick = all.indexOf(before[before.length - 1]!);
    }
  }
  const from = Math.max(0, pick - defaultAnswers() + 1);
  const picks = all.slice(from, pick + 1);
  return {
    seqs: new Set(picks.map((a) => a.m.sequenceNum)),
    numbers: picks.map((_, i) => from + i + 1),
  };
}

export async function gatherMaterial(input: {
  messages: ThreadMessage[];
  sessionSources: SessionSourceRow[];
  req: MakerRequest;
  offerId: string | null;
  uploads: MakerUpload[];
  readFull: ReadFull;
  signal?: AbortSignal;
}): Promise<GatheredMaterial> {
  const notes: string[] = [];
  const picked = pickAnswers(input.messages, input.req, input.offerId);
  let answer: string | null = null;
  const sources: MakerSource[] = [];
  let usd = 0;
  if (picked.seqs.size) {
    const m = buildMaterial({
      messages: input.messages,
      sources: input.sessionSources,
      documentId: null,
      onlySeqs: picked.seqs,
    });
    const blocks = m.answers.map((a, i) => {
      const n = picked.numbers[i] ?? i + 1;
      const q = a.question
        ? `\n\nThe analyst asked: ${a.question.replace(/\s+/g, " ").slice(0, 600)}`
        : "";
      return `## Answer ${n}${q}\n\n${a.markdown}`;
    });
    // A web source with its link; the analyst's own file by its name only (its document:// address is ours).
    const list = m.sources.map((s) =>
      /^https?:\/\//i.test(s.url ?? "")
        ? `[${s.localN}] ${s.title} — ${s.url}`
        : `[${s.localN}] ${s.title} (the analyst's file)`
    );
    answer = `${blocks.join("\n\n")}${list.length ? `\n\n## Sources\n${list.join("\n")}` : ""}`;
    let reads = 0;
    const readsMax = maxFullReads();
    for (const s of m.sources) {
      input.signal?.throwIfAborted();
      const row = input.sessionSources.find((r) => r.sourceId === m.sourceIds?.[s.localN]);
      const state = row ? stateOfSource(row) : null;
      const stored = row && state ? storedText(row, state) : null;
      let text = "";
      let how = "";
      let figures: SourceFigures | null = null;
      if (state === "full" && stored?.text) {
        // The session already read this page whole: its text and its figure records are the facts. No second read.
        text = stored.text;
        figures = m.sourceFigures?.[s.localN] ?? null;
      } else if (s.url && /^https?:\/\//i.test(s.url) && reads < readsMax) {
        reads++;
        const full = await input.readFull(s.url, input.signal).catch(() => null);
        // A Stop during the read must end the gather. Swallowing it used to let the file keep going.
        input.signal?.throwIfAborted();
        if (full && full.text.trim()) {
          usd += full.usd;
          text = full.text;
          how = full.how;
        }
      }
      if (!text && stored?.text) {
        text = stored.text;
        if (stored.partial)
          notes.push(
            `Source [${s.localN}] couldn't be opened again, so the file uses what the chat answer quoted from it.`
          );
      }
      if (!text) {
        notes.push(`Source [${s.localN}] has no text the file could use.`);
        continue;
      }
      // A web page is cut at the page cap. The analyst's own file is our stored text of it (every page the reader
      // read, no fetch, no cost): it goes whole, so a figure on page 120 of an annual report is there to find.
      const cap = isOwnFile(s.url) ? OWN_FILE_CAP_CHARS : SOURCE_CAP_CHARS;
      if (text.length > cap) {
        notes.push(
          `Source [${s.localN}] was cut at ${cap.toLocaleString("en-US")} of ${text.length.toLocaleString("en-US")} characters.`
        );
        text = text.slice(0, cap);
      }
      sources.push({
        n: s.localN,
        title: s.title,
        url: s.url,
        text,
        ...(figures ? { figures } : {}),
      });
      void how;
    }
  }
  // A source the request's figures name that the answers picked do not cite (a figure read in an earlier answer): its
  // text is material too, so the figure is found and its totals tied (walk 11 Nov). Its stored text, no new read.
  const have = new Set(sources.map((s) => normUrl(s.url)));
  for (const url of new Set((input.req.figures ?? []).flatMap((f) => (f.url ? [f.url] : [])))) {
    if (have.has(normUrl(url))) continue;
    const row = input.sessionSources.find((r) => normUrl(r.url) === normUrl(url));
    const state = row ? stateOfSource(row) : null;
    const stored = row && state ? storedText(row, state) : null;
    if (!row || !stored?.text) {
      notes.push(
        `The source of a figure in the request (${url}) has no stored text the file could use.`
      );
      continue;
    }
    have.add(normUrl(url));
    const cap = isOwnFile(url) ? OWN_FILE_CAP_CHARS : SOURCE_CAP_CHARS;
    sources.push({
      n: Math.max(0, ...sources.map((s) => s.n)) + 1,
      title: row.title,
      url: row.url,
      text: stored.text.slice(0, cap),
      named: true,
    });
  }
  // The chat in its own words: the analyst's figures and every answer are material the file may be traced to.
  const alsoTraced = input.messages
    .map((m) => textOf(m).slice(0, 40_000))
    .filter((t) => t)
    .slice(-60);
  const said = input.messages
    .filter((m) => m.role === "user")
    .map((m) => textOf(m).slice(0, 20_000))
    .filter((t) => t)
    .join("\n\n");
  return {
    answer,
    answerNumbers: picked.numbers,
    sources,
    uploads: input.uploads,
    alsoTraced,
    said,
    notes,
    usd,
  };
}

/** The uploads the request names, matched to the workspace's files by name (case and extension forgiving). */
export function matchUploads<T extends { name: string }>(
  files: T[],
  names: string[] | null | undefined
): { found: T[]; missing: string[] } {
  const norm = (s: string) => s.trim().toLowerCase();
  const stem = (s: string) => norm(s).replace(/\.[a-z0-9]{1,5}$/, "");
  const found: T[] = [];
  const missing: string[] = [];
  for (const raw of names ?? []) {
    const hit =
      files.find((f) => norm(f.name) === norm(raw)) ??
      files.find((f) => stem(f.name) === stem(raw));
    if (hit && !found.includes(hit)) found.push(hit);
    else if (!hit) missing.push(raw);
  }
  return { found, missing };
}
