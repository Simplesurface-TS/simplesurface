// Everything Moe has actually read in a conversation, with stable ids. A citation may only point at an id here, and
// every id resolves to the exact text the model saw — that is what a citation chip opens.
//   S3      a web source          S3.2  one passage of it (the text the model was shown)
//   F1      an uploaded file      F1.4  one passage of it
//   I1      an attached image     I1.2  one passage of what the image reader wrote out from it
//   C2      a calculation Moe ran (expression + result)

import { normUrl } from "@simplesurface/shared";
import { sanitizeStringForJsonb as clean } from "../lib/sanitize-jsonb.js";
import {
  EXTRACTOR_VERSION,
  extractFigures,
  extractFiguresAsync,
  figureIndex,
  measureOf,
  readFigures,
  readUnit,
  withUnit,
  type Figure,
  type FigureHow,
  type FigureIndex,
  type SourceFigures,
  type SourceHead,
  type SourceState,
} from "@simplesurface/shared/figures";

export type SourceKind = "web" | "file" | "calc" | "image";
export type Source = {
  id: string;
  kind: SourceKind;
  title: string;
  url?: string;
  site?: string;
  published?: string;
  fileId?: string;
  fileName?: string;
  /** A workspace file's kind ("simpledoc", "xlsx", "pdf" …), when its reader said. */
  fileKind?: string;
  expression?: string;
  result?: string;
  /** What a calculation's result is, with no units ("Mordor size in rupees"). */
  label?: string;
  percent?: string;
  /** The unit a calculation's result is in, as code writes it ("INR million"). */
  unit?: string;
  /** The result restated in the unit asked for ("725.8 INR crore"). */
  converted?: string;
  /** 'snippet' = only search passages seen; 'page' = the page was read. */
  depth?: "snippet" | "page";
  /**
   * The workspace saved source (workspace_sources.id) this web source is: its page is the saved copy, and a later read
   * of it reads that copy again, never the live page.
   */
  saved?: string;
};
export type Passage = {
  id: string;
  sourceId: string;
  text: string;
  /**
   * The simpledoc (its source id) this passage was read in, when it is a simpledoc's sentence given under the source it
   * links (tools.ts readWorkspaceFile): the simpledoc's wording of the page, not the page's. The claim check reads the
   * page itself when this turn read it, and never calls a claim supported on the simpledoc's say-so alone.
   */
  via?: string;
};

/** The whole text of a source as it was fetched, and how much of the source it is. Never shown to a model. */
export type StoredPage = {
  text: string;
  state: SourceState;
  /** What a reader said it left out ("Read pages 1–40 of 212."), kept so a later `pages` read can say so truthfully. */
  note?: string;
};

export type EvidenceStore = {
  sources: Source[];
  passages: Passage[];
  next: { S: number; F: number; C: number; I: number };
  /**
   * Every figure that entered the turn: those of shown passages (ids "S3.2#118"), of whole pages (ids "s7@45012"
   * style, by source id) and of calculations ("C2"). Memory only.
   */
  figures: Figure[];
  /** Whole pages by source id, kept for the record and the checks. Nothing here ever reaches a prompt. */
  pages: Record<string, StoredPage>;
  /** The figures by value. */
  index: FigureIndex;
  /** Keeps a source's whole page and schedules reading its figures (async, in slices); see `settled`. */
  setPage(
    sourceId: string,
    text: string,
    opts: { state: SourceState; how?: FigureHow; note?: string }
  ): void;
  /** Resolves when every scheduled extraction is done. Awaited before the claim check and before anything stores. */
  settled(): Promise<void>;
  /**
   * A source's figures as a ledger (state, length, extractor, head), or null when it has none and no page. `own`: only
   * what the source itself gave, never a simpledoc's sentence given under it (`Passage.via`): what is stored for the
   * page, so a later turn never reads the simpledoc's words as the page's.
   */
  ledger(sourceId: string, opts?: { own?: boolean }): SourceFigures | null;
  /** For addPassage: reads a new passage's figures, or tags the page's when the page already holds the passage. */
  onPassage(source: Source, passage: Passage, raw: string, how: FigureHow): void;
  /**
   * A source read in an earlier turn comes back with its stored ledger (ids of the stored session: "s7@45012"): its
   * figures are taken in under this store's id for the source, and the passages added for it are not read again.
   */
  loadFigures(source: Source, ledger: SourceFigures): void;
  addFigures(figures: readonly Figure[]): void;
};

/** A passage shown to the model is read synchronously up to this many characters; longer ones wait for settled(). */
const SYNC_PASSAGE_CHARS = 1_400;

/** The passage's words as a pattern over a page's text (any whitespace between words), or null when it has none. */
function patternOf(text: string): RegExp | null {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, (c) => `\\${c}`);
  return new RegExp(words.map(escape).join("\\s+"));
}

/** What the ledger keeps of the passages shown from a source: the first few, as they were shown. */
const SHOWN_PASSAGES = 3;
const SHOWN_CHARS = 900;

/**
 * A ledger under another id for its source ("s7" stored, "S5" in this turn, or back): its figures' ids take the new
 * prefix, and a figure's passage (memory only) is dropped. Pure.
 */
export function remapLedger(l: SourceFigures, to: string): SourceFigures {
  const from = l.sourceId;
  const reid = (id: string) => (id.startsWith(from) ? to + id.slice(from.length) : `${to}:${id}`);
  return {
    ...l,
    sourceId: to,
    figures: l.figures.map((f) => {
      const { passage: _passage, ...rest } = f;
      void _passage;
      return { ...rest, sourceId: to, id: reid(f.id) };
    }),
  };
}

export function newEvidence(): EvidenceStore {
  const index = figureIndex();
  /** Sources whose ledger came from storage: (state, length, head) as stored. */
  const loaded = new Map<string, Pick<SourceFigures, "state" | "chars" | "head">>();
  const pending = new Set<Promise<void>>();
  const heads = new Map<string, SourceHead>();
  /** Sources whose page figures are in. */
  const pageReady = new Set<string>();
  const track = (job: Promise<void>) => {
    const done = job.catch(() => undefined).finally(() => pending.delete(done));
    pending.add(done);
  };
  const ev: EvidenceStore = {
    sources: [],
    passages: [],
    next: { S: 1, F: 1, C: 1, I: 1 },
    figures: [],
    pages: {},
    index,
    addFigures(figures) {
      // A record is in the store once: one that arrives again (a long passage read in slices that lands after the page
      // that holds it was reconciled) is skipped by its id.
      const have = new Set(ev.figures.map((f) => f.id));
      const fresh: Figure[] = [];
      for (const f of figures)
        if (!have.has(f.id)) {
          have.add(f.id);
          fresh.push(f);
        }
      for (const f of fresh) ev.figures.push(f);
      index.add(fresh);
    },
    setPage(sourceId, rawText, opts) {
      // What Postgres cannot store (a null byte, a lone surrogate) never enters the record: the stored body and the
      // ledger's offsets then describe the same text.
      const text = clean(rawText);
      const previous = ev.pages[sourceId];
      // A fuller read of the same source replaces a shorter one; a shorter one never replaces a fuller.
      if (previous && previous.text.length > text.length) return;
      ev.pages[sourceId] = { text, state: opts.state, ...(opts.note ? { note: opts.note } : {}) };
      pageReady.delete(sourceId);
      loaded.delete(sourceId);
      const src = getSource(ev, sourceId);
      const how = opts.how ?? (src?.kind === "file" ? "file" : "read");
      track(
        extractFiguresAsync(text, {
          sourceId,
          how,
          head: {
            ...(src?.title ? { title: src.title } : {}),
            ...(src?.site ? { site: src.site } : {}),
          },
        }).then((r) => {
          // The page may have been replaced by a fuller one while this was running.
          if (ev.pages[sourceId]?.text !== text) return;
          heads.set(sourceId, r.head);
          // Passages shown to the model that the page holds: their figures are the page's, tagged.
          const held = new Set<string>();
          for (const p of ev.passages) {
            if (p.sourceId !== sourceId) continue;
            const m = patternOf(p.text)?.exec(text);
            if (!m) continue;
            held.add(p.id);
            for (const f of r.figures)
              if (f.at >= m.index && f.end <= m.index + m[0].length) f.passage = p.id;
          }
          // Earlier page figures of this source go, and so do the figures read from passages the page holds.
          const drop = (f: Figure) =>
            f.sourceId === sourceId &&
            f.how !== "calculate" &&
            (f.id.includes("#") ? held.has(f.passage ?? "") : true);
          ev.figures = ev.figures.filter((f) => !drop(f));
          index.remove(drop);
          ev.addFigures(r.figures);
          pageReady.add(sourceId);
        })
      );
    },
    async settled() {
      while (pending.size) await Promise.all([...pending]);
    },
    ledger(sourceId, opts) {
      const src = getSource(ev, sourceId);
      const page = ev.pages[sourceId];
      const via = opts?.own
        ? new Set(ev.passages.filter((p) => p.sourceId === sourceId && p.via).map((p) => p.id))
        : null;
      const figures = ev.figures.filter(
        (f) => f.sourceId === sourceId && !(via && f.passage && via.has(f.passage))
      );
      const from = loaded.get(sourceId);
      const theirs = ev.passages.filter((p) => p.sourceId === sourceId && !(via && via.has(p.id)));
      // A source with passages shown has a ledger even with no figure: it carries the passages (`shown`).
      if (!src || (!figures.length && !page && !from && !theirs.length)) return null;
      const state: SourceState = page
        ? page.state
        : from
          ? from.state
          : src.kind === "web"
            ? src.depth === "snippet"
              ? "search"
              : "excerpt"
            : "full";
      const mine = theirs;
      const chars = page
        ? page.text.length
        : from
          ? from.chars
          : mine.reduce((n, p) => n + p.text.length, 0);
      const shown = mine.slice(0, SHOWN_PASSAGES).map((p) => p.text.slice(0, SHOWN_CHARS));
      return {
        sourceId,
        state,
        chars,
        extractor: EXTRACTOR_VERSION,
        head: {
          ...(from?.head ?? {}),
          ...(heads.get(sourceId) ?? {
            ...(src.title ? { title: src.title } : {}),
            ...(src.site ? { site: src.site } : {}),
          }),
          ...(shown.length ? { shown } : from?.head.shown ? { shown: from.head.shown } : {}),
        },
        figures,
      };
    },
    loadFigures(source, ledger) {
      const mine = remapLedger(ledger, source.id);
      loaded.set(source.id, { state: ledger.state, chars: ledger.chars, head: ledger.head });
      // The stored ledger covers what the shown passages would give.
      const drop = (f: Figure) => f.sourceId === source.id && f.id.includes("#");
      ev.figures = ev.figures.filter((f) => !drop(f));
      index.remove(drop);
      ev.addFigures(mine.figures);
    },
    onPassage(source, passage, raw, how) {
      if (loaded.has(source.id) && !ev.pages[source.id]) return;
      // The page is read and holds the passage: its figures are the passage's, tagged, not read twice.
      const tagged = () => {
        const page = ev.pages[source.id];
        if (!page || !pageReady.has(source.id)) return false;
        const m = patternOf(passage.text)?.exec(page.text);
        if (!m) return false;
        for (const f of ev.figures)
          if (
            f.sourceId === source.id &&
            !f.id.includes("#") &&
            f.at >= m.index &&
            f.end <= m.index + m[0].length
          )
            f.passage = passage.id;
        return true;
      };
      if (tagged()) return;
      const opts = { sourceId: source.id, how, passage: passage.id };
      if (raw.length <= SYNC_PASSAGE_CHARS) {
        ev.addFigures(extractFigures(raw, opts).figures);
        return;
      }
      // A long passage is read in slices; if the page was reconciled meanwhile (it holds the passage), the page's
      // figures are the passage's and these are not added a second time.
      track(
        extractFiguresAsync(raw, opts).then((r) => {
          if (!tagged()) ev.addFigures(r.figures);
        })
      );
    },
  };
  return ev;
}

// normUrl moved to @simplesurface/shared (simple.docs' Sources merge uses the same key); re-exported so
// existing imports keep working.
export { normUrl };
const normText = (t: string) => t.replace(/\s+/g, " ").trim();

export function siteOf(url: string) {
  if (!/^https?:\/\//i.test(url)) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function webSource(
  ev: EvidenceStore,
  s: { url: string; title?: string; published?: string }
): Source {
  const key = normUrl(s.url);
  const hit = ev.sources.find((x) => x.kind === "web" && x.url && normUrl(x.url) === key);
  if (hit) {
    if (!hit.published && s.published) hit.published = s.published;
    return hit;
  }
  const src: Source = {
    id: `S${ev.next.S++}`,
    kind: "web",
    url: s.url,
    site: siteOf(s.url),
    title: (s.title || siteOf(s.url) || s.url).trim().slice(0, 200),
    published: s.published?.slice(0, 10),
    depth: "snippet",
  };
  ev.sources.push(src);
  return src;
}

/** The address of a workspace document Moe read, which the chat opens as a document tab. */
export const documentUrl = (documentId: string) => `document://${documentId}`;
/** The address of a file offer (a card) of this chat, as the briefing and the history name it. */
export const offerUrl = (offerId: string) => `offer://${offerId}`;
/** The address of a file job of this chat, as the briefing and the history name it. */
export const jobUrl = (jobId: string) => `job://${jobId}`;
/** The address of a workspace saved source (workspace_sources.id), as the briefing's SAVED SOURCES lists it. */
export const savedUrl = (savedId: string) => `saved://${savedId}`;
/** The saved source id a `saved://` address names, else null. */
export function savedIdOf(ref: string): string | null {
  const raw = ref.trim().replace(/^["'“”‘’<]+|["'“”‘’>]+$/g, "");
  if (!raw.toLowerCase().startsWith("saved://")) return null;
  return raw.slice("saved://".length).split(/[/?#\s]/)[0] ?? "";
}

/** The bare id a workspace document is named by: a leading `document://` stripped (as workspace-read.ts reads it). */
export function documentIdOf(ref: string): string {
  const raw = ref.trim();
  return raw.toLowerCase().startsWith("document://")
    ? (raw.slice("document://".length).split(/[/?#\s]/)[0] ?? "")
    : raw;
}

/** A file given with the question. `url`, when the file is a workspace document, is its address
 *  (`document://<documentId>`), so the chat can list it as a source and open it. */
export function fileSource(
  ev: EvidenceStore,
  fileId: string,
  fileName: string,
  url?: string,
  kind?: string
): Source {
  // The same workspace file read twice in a turn (attached, then read again) is one source.
  const hit = ev.sources.find(
    (x) => x.kind === "file" && (x.fileId === fileId || (!!url && x.url === url))
  );
  if (hit) return hit;
  const src: Source = {
    id: `F${ev.next.F++}`,
    kind: "file",
    fileId,
    fileName,
    title: fileName,
    ...(kind ? { fileKind: kind } : {}),
    ...(url ? { url } : {}),
    depth: "page",
  };
  ev.sources.push(src);
  return src;
}

/** An image the user attached. `url` is its stable attachment address (the image bytes are not stored). */
export function imageSource(ev: EvidenceStore, url: string, title: string): Source {
  const hit = ev.sources.find((x) => x.kind === "image" && x.url === url);
  if (hit) return hit;
  const src: Source = { id: `I${ev.next.I++}`, kind: "image", url, title, depth: "page" };
  ev.sources.push(src);
  return src;
}

export function calcSource(
  ev: EvidenceStore,
  calc: {
    expression: string;
    result: string;
    label: string;
    percent?: string;
    unit?: string;
    converted?: string;
  }
): Source {
  const src: Source = {
    id: `C${ev.next.C++}`,
    kind: "calc",
    title: calc.label || calc.expression,
    expression: calc.expression,
    result: calc.result,
    label: calc.label,
    ...(calc.percent ? { percent: calc.percent } : {}),
    ...(calc.unit ? { unit: calc.unit } : {}),
    ...(calc.converted ? { converted: calc.converted } : {}),
  };
  ev.sources.push(src);
  ev.addFigures(calcFigures(ev, src));
  return src;
}

/**
 * The ids of the figures an expression is worked from: for each number in it, the figure it is (same value), else
 * the figure whose digits it is (a bare "23.28" for "USD 23.28 Billion"), found in the store.
 */
function operandsOf(ev: EvidenceStore, expression: string): string[] {
  const out: string[] = [];
  for (const o of readFigures(expression, { every: true })) {
    const slack = Math.max(o.tolerance, 1e-9);
    const hit =
      ev.index.find(o.value, slack)[0] ??
      ev.figures.find(
        (f) => Math.abs(f.shown - o.shown) <= Math.max(slack, f.tolerance / (f.scale || 1))
      );
    if (hit && !out.includes(hit.id)) out.push(hit.id);
  }
  return out;
}

/**
 * A calculation's figures: its result ("C2"), the result restated in the unit asked for ("C2:converted") and its
 * percentage form ("C2:percent"), each carrying the expression and the ids of the figures it was worked from.
 */
function calcFigures(ev: EvidenceStore, src: Source): Figure[] {
  const derived = {
    expression: src.expression ?? "",
    operands: operandsOf(ev, src.expression ?? ""),
  };
  const one = (id: string, text: string): Figure[] => {
    const f = readFigures(text, { every: true })[0];
    if (!f) return [];
    const { start: _s, end: _e, ...rest } = f;
    void _s;
    void _e;
    return [
      {
        ...rest,
        id,
        sourceId: src.id,
        how: "calculate",
        at: 0,
        end: 0,
        measure: measureOf(f),
        period: null,
        sentence: calcLine(src).slice(0, 240),
        hints: src.label ? { heading: src.label } : {},
        derived,
      },
    ];
  };
  const stated = src.unit ? withUnit(src.result ?? "", readUnit(src.unit)) : (src.result ?? "");
  return [
    ...one(src.id, stated),
    ...(src.converted ? one(`${src.id}:converted`, src.converted) : []),
    ...(src.percent ? one(`${src.id}:percent`, src.percent) : []),
  ];
}

/**
 * A calculation's result as code states it, built from its parts (never from the label): "7,258.4 INR million =
 * 725.8 INR crore"; with no unit, the number and its percentage form when it has one ("0.125 (12.5%)").
 */
export function calcResult(s: Source): string {
  if (!s.unit) return `${s.result}${s.percent ? ` (${s.percent})` : ""}`;
  const stated = s.unit === "%" ? `${s.result}%` : `${s.result} ${s.unit}`;
  return `${stated}${s.converted ? ` = ${s.converted}` : ""}`;
}

/**
 * Every calculation's result in a store, as code stated it, one per calculation: what backs a figure in a filing
 * that is one of them (the answer's run summary keeps them, `calcs`; put_in_report reads them here).
 */
export const calcResults = (ev: EvidenceStore): string[] =>
  ev.sources.filter((s) => s.kind === "calc").map(calcResult);

/** The calculation as the [Cn] passage and the facts state it: "87.45 * 83 = 7,258.4 INR million = 725.8 INR crore". */
export const calcLine = (s: Source): string => `${s.expression} = ${calcResult(s)}`;

/** The calculation's step in the chat: what it is, then the arithmetic's result ("Worked out Mordor size in rupees ·
 *  7,258.4 INR million = 725.8 INR crore"). The label never stands where a unit would. */
export const calcStep = (s: Source): string =>
  `Worked out ${s.label || s.expression} · ${s.unit ? calcResult(s) : s.percent || s.result}`;

/** Adds a passage to a source (or returns the existing one with the same text). `keepLines` keeps line breaks, so a
 *  markdown table stays a table. */
export function addPassage(
  ev: EvidenceStore,
  source: Source,
  text: string,
  opts?: { keepLines?: boolean; how?: FigureHow; via?: string }
): Passage {
  text = clean(text);
  const t = normText(text);
  const hit = ev.passages.find((p) => p.sourceId === source.id && normText(p.text) === t);
  if (hit) return hit;
  const n = ev.passages.filter((p) => p.sourceId === source.id).length + 1;
  const kept = opts?.keepLines
    ? text
        .split("\n")
        .map((l) => l.replace(/[ \t]+/g, " ").trim())
        .filter(Boolean)
        .join("\n")
    : t;
  const p: Passage = {
    id: `${source.id}.${n}`,
    sourceId: source.id,
    text: kept,
    ...(opts?.via ? { via: opts.via } : {}),
  };
  ev.passages.push(p);
  // Its figures are read here, from the raw text, before the newlines collapse: a table stays a table.
  const how: FigureHow =
    source.kind === "file" ? "file" : source.kind === "image" ? "image" : (opts?.how ?? "read");
  ev.onPassage(source, p, text, how);
  return p;
}

export const getSource = (ev: EvidenceStore, id: string) => ev.sources.find((s) => s.id === id);
const getPassage = (ev: EvidenceStore, id: string) => ev.passages.find((p) => p.id === id);
export const passagesOf = (ev: EvidenceStore, sourceId: string) =>
  ev.passages.filter((p) => p.sourceId === sourceId);

/** A citation id resolves to the passages it points at: a passage id → that passage; a source id → all its passages. */
export function resolveCitation(
  ev: EvidenceStore,
  id: string
): { source: Source; passages: Passage[] } | null {
  const pid = /^([SFI]\d+)\.(\d+)$/.exec(id);
  if (pid) {
    const p = getPassage(ev, id);
    const s = getSource(ev, pid[1]);
    return p && s ? { source: s, passages: [p] } : null;
  }
  const s = getSource(ev, id);
  if (!s) return null;
  if (s.kind === "calc")
    return {
      source: s,
      passages: [
        {
          id: s.id,
          sourceId: s.id,
          text: calcLine(s),
        },
      ],
    };
  const ps = passagesOf(ev, id);
  return ps.length ? { source: s, passages: ps } : null;
}
