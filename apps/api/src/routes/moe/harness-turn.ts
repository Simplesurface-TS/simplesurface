/**
 * MO-3 — the bridge between the lab harness (`moe-next/run.ts`) and the chat shell.
 *
 * The harness researches in memory and returns an answer with passage citations ([S3.1]), the evidence it read, the
 * checker's verdict per claim and a cost trace. The shell speaks in session sources (s1, s2…), message segments
 * (text / cite), trust labels and metered usage events. These pure functions translate one into the other.
 */
import {
  RUN_SUMMARY_MAX_CALCS,
  analystOwnWords,
  type MoeCitationLabel,
  type MoeCitationLabelEntry,
  type MoeQuotePlace,
  type MoeRunSummary,
  type Source,
} from "@simplesurface/shared";
import type { CitedPassage, MessageSegment, MessageSegmentQuote } from "./persistence.js";
import type { Figure, SourceFigures } from "@simplesurface/shared/figures";
import {
  calcResults,
  jobUrl,
  normUrl,
  offerUrl,
  passagesOf,
  remapLedger,
  type EvidenceStore,
  type Passage,
} from "../../moe-next/evidence.js";
import { passageForClaim } from "../../moe-next/claim-span.js";
import type { Claim, Verdict } from "../../moe-next/cite.js";
import type { TurnStep } from "../../moe-next/run.js";
import { MODELS, type Host, type ModelInfo } from "../../moe-next/models.js";
import {
  CUT_STATUS,
  EXCERPT_STATUS,
  FULL_STATUS,
  SNIPPET_ONLY_STATUS,
  answerNumbers,
} from "../../moe-next/update/material.js";
import { tidyAfterMarkers } from "../../moe-next/update/guards.js";
import { HISTORY_MARKERS, withoutMarkers } from "../../moe-next/history-markers.js";
import type { EarlierTurn } from "../../moe-next/history-did.js";
import { sanitizeStringForJsonb } from "../../lib/sanitize-jsonb.js";
import { PDF_STORED_CHARS } from "../../moe-next/readers/types.js";
import { defineNumber, defineTable, fill } from "../../moe-content/store.js";

/** Same marker grammar as `moe-next/cite.ts`: [S3.1], [S3.1, S7], [C2], [F1.4], [I1.2]. */
const MARKER = /\[(\s*[SFCI]\d+(?:\.\d+)?(?:\s*[,;]\s*[SFCI]\d+(?:\.\d+)?)*\s*)\]/g;

const EXCERPT_CHARS = 400;
/** The excerpt a source and a citation card keep (content/quickwins); read once per call. */
const excerptChars = defineNumber("setting:persist.excerpt_chars", EXCERPT_CHARS);
/** The most of a page `moe_sources.body_text` keeps (the record's cap; the old 12,000-character limit is gone). */
export const STORED_PAGE_CHARS = 200_000;

export type MintedSources = {
  /** Harness web source id (S3) → session source id (s7). */
  idMap: Map<string, string>;
  minted: Source[];
  /**
   * Session source id → `moe_sources.body_text`: the whole page when the turn kept it (reading order, "Page N:" labels
   * intact, at most 200,000 characters), else the passages Moe read from it.
   */
  bodies: Map<string, string>;
  /**
   * Session source id → `moe_sources.read_status`: "full" or "cut" for a page kept whole, SNIPPET_ONLY_STATUS for a web
   * page Moe never opened, EXCERPT_STATUS for a web page or file whose body is the passages Moe was shown. An image has
   * no status (its write-up is all there is of it: read as before, see stateOfSource).
   */
  readStatus: Map<string, string>;
  /** Session source id → the source's figure ledger under the session id (`moe_source_figures`). */
  ledgers: Map<string, SourceFigures>;
  /** Harness passage id ("F1.7", "S3.12") → the page it sits on, for a passage a PDF reader labelled "Page N:". */
  pages: Map<string, number>;
};

/** The page a passage sits on, when its reader labelled it ("Page 124: …"). */
const PAGE_LABEL = /^Page (\d+):/;

/**
 * Registers every web page the turn read, every attached image it read (at its `attachment://` address, its
 * write-up as the body) and every workspace file it read (at its `document://<documentId>` address, the passages
 * it read as the body) as a session source, in the order the harness found them. Calculations, and text with no
 * document behind it (a canvas block, a slide under review), have nothing to open, so they are not minted. Callers
 * await `evidence.settled()` first, so every page's figures are in the ledgers.
 */
export function mintEvidenceSources(
  evidence: EvidenceStore,
  mint: (raw: Omit<Source, "source_id">) => Source
): MintedSources {
  const idMap = new Map<string, string>();
  const minted: Source[] = [];
  const bodies = new Map<string, string>();
  const readStatus = new Map<string, string>();
  const ledgers = new Map<string, SourceFigures>();
  const pages = new Map<string, number>();
  const excerptMax = excerptChars();
  for (const p of evidence.passages) {
    const n = PAGE_LABEL.exec(p.text)?.[1];
    if (n) pages.set(p.id, Number(n));
  }
  for (const s of evidence.sources) {
    if ((s.kind !== "web" && s.kind !== "image" && s.kind !== "file") || !s.url) continue;
    if (!/^(https?|attachment|document):\/\//i.test(s.url)) continue;
    // What the source itself gave: a simpledoc's sentence given under it (Passage.via) is never stored as the page's.
    const passages = passagesOf(evidence, s.id)
      .filter((p) => !p.via)
      .map((p) => p.text);
    const src = mint({
      title: s.title || s.site || s.url,
      url: s.url,
      published_at: s.published ?? null,
      excerpt: (passages[0] ?? "").slice(0, excerptMax),
      // The publisher, as the harness found it; a file or an image has none.
      site: s.kind === "web" && s.site ? s.site : null,
    });
    idMap.set(s.id, src.source_id);
    minted.push(src);
    // Only seen in search results: its body is those results, never the page.
    const page = evidence.pages[s.id];
    if (s.kind === "web" && s.depth === "snippet" && !page)
      readStatus.set(src.source_id, SNIPPET_ONLY_STATUS);
    else if (page) readStatus.set(src.source_id, page.state === "cut" ? CUT_STATUS : FULL_STATUS);
    // A web page or a file Moe read whose text was not kept whole (the body is the passages shown): said so, so a
    // later reader never takes a short body for the page. (An image's write-up is all there is of it: no status.)
    else if (s.kind === "web" || s.kind === "file") readStatus.set(src.source_id, EXCERPT_STATUS);
    // The page as it was fetched; a source with no page keeps the passages Moe was shown. Cleaned of what Postgres
    // cannot store (a null byte, a lone surrogate, one a cut at the cap can leave), after the cut.
    const text = page ? page.text : passages.join("\n\n");
    // A paged file (a PDF read in full) keeps every page up to the reader's cap; any other page keeps 200,000.
    const cap = PAGE_LABEL.test(text) ? PDF_STORED_CHARS : STORED_PAGE_CHARS;
    const body = sanitizeStringForJsonb(text.slice(0, cap));
    if (body) bodies.set(src.source_id, body);
    const ledger = evidence.ledger(s.id, { own: true });
    if (ledger) ledgers.set(src.source_id, remapLedger(ledger, src.source_id));
  }
  return { idMap, minted, bodies, readStatus, ledgers, pages };
}

/**
 * The results of the turn's calculations, for the answer's run summary (`calcs`), after any an earlier round of the
 * same answer kept. A calculation is not minted (it has no page to open), so this is how its result reaches the
 * filing: a figure in the report that is one of them is backed by it (update/material.ts calcText). Undefined when
 * there are none.
 */
export function summaryCalcs(
  evidence: EvidenceStore,
  earlier: string[] = []
): string[] | undefined {
  const all = [...new Set([...earlier, ...calcResults(evidence).map((c) => c.slice(0, 300))])];
  return all.length ? all.slice(0, RUN_SUMMARY_MAX_CALCS) : undefined;
}

/**
 * The turn's calculations as figure records for the run summary, beside {@link summaryCalcs}' strings: each result,
 * converted and percent form with its expression and operands, ids `t<seq>.C2` (the answer's message number, then the
 * calculation's). `after` holds the records an earlier round of the same answer kept; a correction round's ids carry
 * `c` after the number (`t7c.C1`) since its calculations count from C1 again. Undefined when there are none.
 */
export function summaryCalcRecords(
  evidence: EvidenceStore,
  seq: number,
  opts: { round?: "correction"; earlier?: readonly Figure[] } = {}
): Figure[] | undefined {
  const prefix = `t${seq}${opts.round === "correction" ? "c" : ""}.`;
  const own = evidence.figures
    .filter((f) => f.how === "calculate")
    .map((f) => ({ ...f, id: `${prefix}${f.id}`, sourceId: `${prefix}${f.sourceId}` }));
  const all = [...(opts.earlier ?? []), ...own];
  return all.length ? all.slice(0, RUN_SUMMARY_MAX_CALCS * 3) : undefined;
}

const LABEL: Record<Verdict, MoeCitationLabel | null> = {
  supported: "grounded",
  partial: "partial",
  unsupported: "inferred",
  unchecked: null,
};

/** Markdown blocks whose structure a mid-line citation chip would break. */
const isStructuredLine = (line: string) =>
  /^\s*(\||[-*+]\s|\d+[.)]\s|#{1,6}\s|>)/.test(line) || /^\s*```/.test(line);

const markerSourceIds = (inner: string, idMap: Map<string, string>) => {
  const out: string[] = [];
  for (const raw of inner.split(/[,;]/)) {
    const sourceId = /^[SIF]\d+/.exec(raw.trim())?.[0];
    const mapped = sourceId ? idMap.get(sourceId) : undefined;
    if (mapped && !out.includes(mapped)) out.push(mapped);
  }
  return out;
};

/** The pages the passages of a marker sit on ("[F1.7, F1.9]"), once each, in the order cited. */
const markerPages = (inner: string, pages: ReadonlyMap<string, number> | undefined): number[] => {
  const out: number[] = [];
  for (const raw of inner.split(/[,;]/)) {
    const page = pages?.get(raw.trim());
    if (page !== undefined && !out.includes(page)) out.push(page);
  }
  return out;
};

/** A passage's page, from its "Page N:" label (a PDF's places); null for any other kind of place. */
const pageOfPassage = (text: string): number | null => {
  const m = /^\s*Page (\d{1,5}):/.exec(text);
  return m ? Number(m[1]) : null;
};

/** The passage text with its "Page N:" label taken off, cut to the length a citation card shows. */
const passageExcerpt = (text: string, max: number): string =>
  text
    .replace(/^\s*(?:Page|Slide) \d{1,5}:\s*/, "")
    .trim()
    .slice(0, max);

/**
 * A harness passage's text by id ("S3.1"). Given the claim it was cited for and the most a card shows, the part of
 * the passage's page that holds the claim's figures (claim-span.ts); else the passage as Moe was shown it.
 */
export type PassageText = (passageId: string, claim?: string, max?: number) => string | undefined;

/**
 * The passages a marker names ("[S3.1, S7.2]" → S3.1 and S7.2), as the chat's session sources: each with the page it
 * sits on (a PDF) and its own words, so a citation opens the passage it was written for, not the source's first.
 * A marker that names a whole source ("[S3]") names no passage.
 */
const markerPassages = (
  inner: string,
  idMap: Map<string, string>,
  passageText: PassageText | undefined,
  excerptMax: number,
  /** The claim the marker was written for: its card quotes the part of the passage's page that holds its figures. */
  claim?: string
): CitedPassage[] => {
  if (!passageText) return [];
  const out: CitedPassage[] = [];
  for (const raw of inner.split(/[,;]/)) {
    const id = /^[SIF]\d+\.\d+/.exec(raw.trim())?.[0];
    const sourceId = id ? idMap.get(id.split(".")[0]!) : undefined;
    const text = id ? passageText(id, claim, excerptMax) : undefined;
    if (!id || !sourceId || !text) continue;
    const excerpt = passageExcerpt(text, excerptMax);
    const page = pageOfPassage(text);
    if (!excerpt && page === null) continue;
    if (out.some((p) => p.sourceId === sourceId && p.excerpt === excerpt)) continue;
    out.push({ sourceId, ...(page !== null ? { page } : {}), ...(excerpt ? { excerpt } : {}) });
  }
  return out;
};

/** A removed marker's leftovers put right (never a stop glued to a name: "the .docx" stays "the .docx"). */
const tidy = (text: string) => tidyAfterMarkers(text).replace(/[ \t]+$/gm, "");

/**
 * Citations written inside bold ("**… 15 Oct 2026[S22.1]):**") go right after it: a chip inside would split the bold
 * across two pieces of text, and the chat would show its "**" as written.
 */
const citesAfterBold = (line: string): string =>
  line.replace(/\*\*(?=\S)([^*]+?)\*\*/g, (whole, inner: string) => {
    const marks = inner.match(MARKER);
    return marks ? `**${tidy(inner.replace(MARKER, "")).trimEnd()}**${marks.join("")}` : whole;
  });

const TABLE_SEP = /^\s*\|?\s*:?-{2,}/;
const cellsOf = (row: string): string[] =>
  row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

/**
 * A table whose rows cite sources, with each row's sources in a Source column ("[2, 3]", the chat's numbers): the
 * column the table already has, else a new last one. Null when the block is not one table or no row cites anything.
 */
function withSourceColumn(
  block: string[],
  idMap: Map<string, string>,
  numberFor: (sourceId: string) => number
): string | null {
  if (block.length < 3 || !block.every((l) => /^\s*\|/.test(l)) || !TABLE_SEP.test(block[1]!))
    return null;
  const rowIds = block.map((line) =>
    [...line.matchAll(MARKER)].flatMap((m) => markerSourceIds(m[1]!, idMap))
  );
  if (!rowIds.slice(2).some((ids) => ids.length)) return null;
  const header = cellsOf(block[0]!.replace(MARKER, ""));
  let col = header.findIndex((c) => /^\**sources?\**$/i.test(c));
  const add = col < 0;
  if (add) col = header.length;
  return block
    .map((line, r) => {
      const cells = cellsOf(tidy(line.replace(MARKER, "")));
      if (r === 0) return `| ${(add ? [...cells, "Source"] : cells).join(" | ")} |`;
      if (r === 1) return `| ${(add ? [...cells, "---"] : cells).join(" | ")} |`;
      const ns = [...new Set(rowIds[r]!)].map(numberFor);
      const cite = ns.length ? `[${ns.join(", ")}]` : "";
      while (cells.length < col) cells.push("");
      cells[col] = [cells[col] ?? "", cite].filter(Boolean).join(" ");
      return `| ${cells.join(" | ")} |`;
    })
    .join("\n");
}

/**
 * Turns the harness answer into chat segments. In prose, each citation becomes a chip where it was written. In
 * tables, lists, headings and quotes a chip would split the block, so the block's citations are gathered into one
 * chip after it; a table also keeps each row's own sources, as numbers in a Source column. Citations to web pages, attached images and workspace files become chips; citations to
 * calculations, or to text with no document behind it, have nothing to open and are dropped from the chips (the
 * activity log shows them). Each chip carries the checker's verdict for its claim as a trust label.
 */
export function answerToSegments(
  answer: string,
  claims: Claim[],
  idMap: Map<string, string>,
  toolUseIdPrefix: string,
  /** Passage id → page (MintedSources.pages): a chip citing a PDF passage carries the page it is on. */
  pages?: ReadonlyMap<string, number>,
  /** The text of a harness passage ("S3.1"), so a chip can carry the passage (and page) it was written for. */
  passageText?: PassageText
): { segments: MessageSegment[]; labels: MoeCitationLabelEntry[] } {
  const segments: MessageSegment[] = [];
  const labels: MoeCitationLabelEntry[] = [];
  let n = 0;
  const excerptMax = excerptChars();

  const pushText = (text: string) => {
    if (!text) return;
    const last = segments[segments.length - 1];
    if (last?.type === "text")
      segments[segments.length - 1] = { type: "text", text: last.text + text };
    else segments.push({ type: "text", text });
  };
  // Sources in the order the chat numbers them (first appearance across the chips), for a table's Source column.
  const shown: string[] = [];
  // The claim a marker belongs to: the one whose text, in this line or block, spans the marker's position.
  const claimAt = (context: string, at: number) =>
    claims.find((c) => {
      if (!c.raw) return false;
      const start = context.indexOf(c.raw);
      return start >= 0 && start <= at && at < start + c.raw.length;
    });
  const pushCite = (
    sourceIds: string[],
    context: string,
    at: number,
    onPages: number[] = [],
    passages: CitedPassage[] = []
  ) => {
    if (!sourceIds.length) return;
    for (const id of sourceIds) if (!shown.includes(id)) shown.push(id);
    const claim = claimAt(context, at);
    const toolUseId = `${toolUseIdPrefix}-${++n}`;
    const label = claim?.verdict ? LABEL[claim.verdict] : null;
    segments.push({
      type: "cite",
      toolUseId,
      sourceIds,
      ...(claim ? { claim: claim.text } : {}),
      ...(label ? { label } : {}),
      // The page of a cited PDF passage, so a click opens the source there and never at its first page.
      ...(onPages.length ? { page: onPages[0]! } : {}),
      ...(onPages.length > 1 ? { pages: onPages } : {}),
      ...(passages.length ? { passages } : {}),
    });
    if (label) labels.push({ toolUseId, label });
  };

  // Group consecutive structured lines into one block so their citations land after the whole table or list.
  const lines = answer.split("\n");
  let i = 0;
  while (i < lines.length) {
    const nl = i < lines.length - 1 ? "\n" : "";
    if (!isStructuredLine(lines[i])) {
      const line = citesAfterBold(lines[i]);
      let last = 0;
      for (const m of line.matchAll(MARKER)) {
        pushText(tidy(line.slice(last, m.index)));
        pushCite(
          markerSourceIds(m[1], idMap),
          line,
          m.index!,
          markerPages(m[1], pages),
          markerPassages(m[1], idMap, passageText, excerptMax, claimAt(line, m.index!)?.text)
        );
        last = m.index! + m[0].length;
      }
      pushText(tidy(line.slice(last)) + nl);
      i++;
      continue;
    }
    const block: string[] = [];
    while (i < lines.length && isStructuredLine(lines[i])) block.push(lines[i++]);
    const raw = block.join("\n");
    const ids: string[] = [];
    const onPages: number[] = [];
    const blockPassages: CitedPassage[] = [];
    for (const m of raw.matchAll(MARKER)) {
      for (const id of markerSourceIds(m[1], idMap)) if (!ids.includes(id)) ids.push(id);
      for (const n of markerPages(m[1], pages)) if (!onPages.includes(n)) onPages.push(n);
      for (const p of markerPassages(
        m[1],
        idMap,
        passageText,
        excerptMax,
        claimAt(raw, m.index!)?.text
      ))
        if (!blockPassages.some((q) => q.sourceId === p.sourceId && q.excerpt === p.excerpt))
          blockPassages.push(p);
    }
    // A table keeps each row's own sources: a Source column with the numbers the chip after it shows (its sources
    // are numbered in the same order the chip registers them).
    const next = [...shown];
    const table = withSourceColumn(block, idMap, (id) => {
      if (!next.includes(id)) next.push(id);
      return next.indexOf(id) + 1;
    });
    pushText((table ?? tidy(raw.replace(MARKER, ""))) + (i < lines.length ? "\n" : ""));
    if (ids.length) {
      pushCite(ids, raw, raw.search(MARKER), onPages, blockPassages);
      pushText("\n");
    }
  }
  // C1 (§8.4): the marks of Moe's own view (addresses, [Answer n], a card's or a job's mark, the history's lines) never
  // reach the analyst. Taken out of the text only, after the chips are placed, so a claim still finds its words.
  const visible: MessageSegment[] = [];
  for (const s of segments) {
    if (s.type !== "text") visible.push(s);
    else {
      const text = withoutMarkers(s.text);
      if (text) visible.push(text === s.text ? s : { ...s, text });
    }
  }
  return { segments: visible, labels };
}

export type MeteredStep = {
  provider: string;
  model: string | null;
  operation: string;
  providerCostUsd: number;
  units: Record<string, number | string>;
};

/**
 * One metered event per paid step of the turn: model calls at their host, searches and page reads at Exa, drawn
 * images at their provider (`image.generate`, the cost and profitability pages' own row).
 */
export function meteredSteps(trace: TurnStep[]): MeteredStep[] {
  const out: MeteredStep[] = [];
  for (const s of trace) {
    if (!(s.usd > 0)) continue;
    if (s.step === "draw" && s.meter) {
      out.push({
        provider: s.meter.provider,
        model: s.meter.model,
        operation: "image.generate",
        providerCostUsd: s.usd,
        units: s.meter.units,
      });
      continue;
    }
    if (s.step === "search" || s.step === "read") {
      out.push({
        provider: "exa",
        model: null,
        operation: s.step === "search" ? "exa.search" : "exa.contents",
        providerCostUsd: s.usd,
        units: { calls: 1 },
      });
      continue;
    }
    const hostModel =
      s.modelKey && s.host ? (MODELS[s.modelKey] as ModelInfo).hosts[s.host as Host] : undefined;
    out.push({
      provider: s.host ?? "unknown",
      model: hostModel?.id ?? s.model ?? null,
      operation: `llm.${s.step}`,
      providerCostUsd: s.usd,
      units: {
        inputTokens: s.tokens?.in ?? 0,
        cachedInputTokens: s.tokens?.cached ?? 0,
        outputTokens: s.tokens?.out ?? 0,
      },
    });
  }
  return out;
}

type CiteSegment = Extract<MessageSegment, { type: "cite" }>;

/**
 * A re-flowed answer's cites (the chat voice, moe-next/voice.ts) keep the ids, claims and labels of the original's,
 * matched in order on their sources, so the chat's labels still apply. A cite with no match keeps its own.
 */
export function carryCites(
  original: MessageSegment[],
  reflowed: MessageSegment[]
): MessageSegment[] {
  const pool = original.filter((s): s is CiteSegment => s.type === "cite");
  const used = new Set<number>();
  const key = (ids: string[]) => ids.join(",");
  return reflowed.map((s) => {
    if (s.type !== "cite") return s;
    const i = pool.findIndex((c, k) => !used.has(k) && key(c.sourceIds) === key(s.sourceIds));
    if (i < 0) return s;
    used.add(i);
    const c = pool[i]!;
    return {
      ...s,
      toolUseId: c.toolUseId,
      ...(c.claim ? { claim: c.claim } : {}),
      ...(c.label ? { label: c.label } : {}),
      ...(c.passages && !s.passages ? { passages: c.passages } : {}),
    };
  });
}

/** The text of a harness passage ("S3.1") in this turn's evidence, for {@link answerToSegments}. */
export function passageTextFrom(evidence: EvidenceStore): PassageText {
  let byId: Map<string, Passage> | undefined;
  return (passageId, claim, max) => {
    byId ??= new Map(evidence.passages.map((p) => [p.id, p]));
    const p = byId.get(passageId);
    if (!p) return undefined;
    // With the claim it was cited for: the part of its page that holds the claim's figures (claim-span.ts).
    return claim && max ? passageForClaim(evidence, p, claim, max, { narrow: true }) : p.text;
  };
}

/**
 * The earlier sources a turn is shown, at most `max`: those its history cites first, so their citations survive
 * (historyFromMessages), then the newest; each group newest first ("s41" before "s3").
 */
export function earlierFirst<T extends { sourceId: string }>(
  rows: T[],
  cited: ReadonlySet<string>,
  max: number
): T[] {
  const ordinal = (id: string) => Number(id.replace(/^s/, "")) || 0;
  return [...rows]
    .sort(
      (a, b) =>
        Number(cited.has(b.sourceId)) - Number(cited.has(a.sourceId)) ||
        ordinal(b.sourceId) - ordinal(a.sourceId)
    )
    .slice(0, max);
}

/** The session sources the answers among `messages` cite. */
export const citedSourceIds = (
  messages: readonly { segments: readonly { type: string; sourceIds?: string[] }[] }[]
): Set<string> =>
  new Set(
    messages.flatMap((m) =>
      m.segments.flatMap((s) => (s.type === "cite" ? (s.sourceIds ?? []) : []))
    )
  );

/**
 * The ids a turn gives the sources it read earlier (moe-next/run.ts, "Sources you read earlier"): S1, S2, … in the
 * order given, one per page. Keyed by session source id, so the history can keep an earlier answer's citations.
 */
export function earlierSourceIds(
  earlier: { source: { source_id: string; url: string } }[]
): Map<string, string> {
  const byUrl = new Map<string, string>();
  const out = new Map<string, string>();
  for (const { source } of earlier) {
    const key = normUrl(source.url);
    if (!byUrl.has(key)) byUrl.set(key, `S${byUrl.size + 1}`);
    out.set(source.source_id, byUrl.get(key)!);
  }
  return out;
}

/**
 * The prose a turn that ends before it has answered keeps for later turns. An analyst stop (Stop, before an
 * answer) keeps none of it: the partial comparison would otherwise be the next turn's history. The done line is
 * stored beside this, as the run summary. A failure after an answer keeps the prose.
 */
export function proseKeptWhenTurnEnds<T>(input: {
  analystStopped: boolean;
  prose: readonly T[];
}): T[] {
  return input.analystStopped ? [] : [...input.prose];
}

/** A line code puts in front of an earlier answer (moe-next/history-did.ts: what its turn did), and that turn's record. */
export type HistoryNote = { text: string; did?: EarlierTurn };

/** The card or job marks a message carries, in code's labels (moe-next/history-markers.ts). */
function fileMarks(segments: readonly { type: string }[]): string[] {
  return segments.flatMap((s) => {
    const x = s as { type: string; offerId?: unknown; jobId?: unknown };
    if (x.type === "file_offer" && typeof x.offerId === "string" && x.offerId)
      return [HISTORY_MARKERS.card(offerUrl(x.offerId))];
    if (x.type === "file_job" && typeof x.jobId === "string" && x.jobId)
      return [HISTORY_MARKERS.job(jobUrl(x.jobId))];
    return [];
  });
}

/**
 * Earlier turns as plain text for the harness: what the analyst asked and what Moe answered. With `citeIds` (the
 * turn's ids for its earlier sources), an answer keeps its citations ("… 53,704 in 2021 [S12, S9]."), so a figure Moe
 * states again keeps the source it came from instead of being cited to a new search. `notes` (by message index) go in
 * front of an answer; a message with no text of its own keeps its note alone (a turn stopped before its answer).
 *
 * C1: each answer carries its number (`[Answer n]`, after its note, before its words), from `numbers` (by message index;
 * answerNumbers over these messages when not given), and a card or a job keeps its mark (`[Card offer://…]`,
 * `[File job job://…, started from its card]`) after the words it came with, or alone on a row that has no text.
 */
export function historyFromMessages(
  messages: readonly {
    id?: string;
    role: "user" | "assistant";
    segments: readonly (MessageSegment | MessageSegmentQuote)[];
    /** The saved tool calls: an edit_file call carries what the editor did with the edit. */
    toolCalls?: readonly { name: string; input?: unknown; output?: unknown }[];
  }[],
  citeIds?: ReadonlyMap<string, string>,
  notes?: ReadonlyMap<number, HistoryNote>,
  numbers: ReadonlyMap<number, number> = answerNumbers(messages)
): { role: "user" | "assistant"; text: string; did?: EarlierTurn }[] {
  const labels = answerLabels(messages);
  return messages
    .map((m, i) => {
      const text = m.segments
        .map((s) => {
          if (s.type === "text") return s.text;
          if (s.type !== "cite" || !citeIds) return "";
          const ids = [...new Set(s.sourceIds.flatMap((id) => citeIds.get(id) ?? []))];
          return ids.length ? ` [${ids.join(", ")}]` : "";
        })
        .join("")
        .replace(/[ \t]+ \[S/g, " [S")
        .trim();
      // A message that replied to passages keeps them, marked as passages, so Moe's later turns know what "this" was.
      // Shortened in later turns: the opening of each passage is enough to say what "this" was.
      const quotes = m.role === "user" ? quotesOf(m.segments).map(shortQuote) : [];
      const note = m.role === "assistant" ? notes?.get(i) : undefined;
      // A message of cards only (no words typed) still reads: its passages and the analyst's comments on them.
      const said = text || quotes.length ? questionWithQuotes(text, quotes, labels) : "";
      const n = m.role === "assistant" && said ? numbers.get(i) : undefined;
      const marks = m.role === "assistant" ? fileMarks(m.segments) : [];
      return {
        role: m.role,
        text: [
          note?.text,
          n !== undefined ? `${HISTORY_MARKERS.answer(n)}\n${said}` : said,
          ...marks,
        ]
          .filter(Boolean)
          .join("\n\n"),
        ...(note?.did ? { did: note.did } : {}),
        marksOnly: !note && !said && marks.length > 0,
      };
    })
    .filter((m) => m.text.length > 0)
    .reduce<{ role: "user" | "assistant"; text: string; did?: EarlierTurn }[]>((out, m) => {
      const { marksOnly, ...item } = m;
      const prev = out[out.length - 1];
      // A card's or a job's own row joins the answer before it: two Moe messages in a row are refused by some hosts.
      if (marksOnly && prev?.role === "assistant") prev.text = `${prev.text}\n\n${item.text}`;
      else out.push(item);
      return out;
    }, []);
}

/** How much of an earlier message's passage later turns keep. */
export const HISTORY_QUOTE_CHARS = 300;
const historyQuoteChars = defineNumber("setting:quotes.history_chars", HISTORY_QUOTE_CHARS);

const shortQuote = (q: QuotedPassage): QuotedPassage => {
  const max = historyQuoteChars();
  // A file passage's paragraphs were the file as it was then: later turns keep only where it came from.
  const out = q.place ? { ...q, place: { ...q.place, paragraphs: [] } } : q;
  return out.text.length > max ? { ...out, text: `${out.text.slice(0, max - 1).trimEnd()}…` } : out;
};

/** A passage's words with anything that could close or open a passage block taken apart. */
const passageBody = (text: string) => text.replace(/<(\/?)passage/gi, "&lt;$1passage");

/** One passage a user message replied to: its words and the answer, or the file open in the editor, it came from. */
export type QuotedPassage = {
  text: string;
  messageId?: string;
  place?: MoeQuotePlace;
  /** What the analyst wrote about the passage: their words, shown to Moe after the passage, never inside it. */
  comment?: string;
};

/**
 * How Moe reads a passage the analyst selected in a file open in the editor ("Ask Moe" in the DOCX editor): which
 * file, and the paragraphs it sits in, whole, each with its place (¶). Bench content (prompt:quotes.FILE_PASSAGE).
 */
export const FILE_PASSAGE = {
  head_one: "The analyst selected this passage in a file open in the editor:",
  head_many:
    "The analyst is referring to these {{n}} passages, from files open in the editor or earlier answers of yours:",
  from: "the {{kind}} “{{name}}” (document://{{id}})",
  paragraphs:
    "The paragraphs it sits in, whole, as the file had them when the analyst asked (¶ is the paragraph's place in the file):",
  /** After a paragraph that holds more than text: rewriting it whole would drop those (edit_file refuses it). */
  rich: "(also holds: {{kinds}}; add after it rather than rewrite it)",
};
const filePassage = defineTable("prompt:quotes.FILE_PASSAGE", FILE_PASSAGE);
/**
 * The same for a passage selected in a simpledoc ("Ask Moe" in the simpledoc): where it came from. Its blocks, with
 * their codes for edit_simpledoc, follow the question (routes/moe/edit-simpledoc.ts). Bench content
 * (prompt:quotes.SIMPLEDOC_PASSAGE).
 */
const simpledocPassage = defineTable("prompt:quotes.SIMPLEDOC_PASSAGE", {
  from: "the simpledoc “{{name}}” (document://{{id}})",
});

/**
 * The same for a slide of a deck (3.5.12, "Ask Moe" on a slide or on a part of it, or the slide shown in the open deck):
 * which deck, which slide as the deck shows it, which part, and that "this" means it, so a change asked of it is
 * make_file's `edit` of that deck naming that slide. Bench content (prompt:quotes.SLIDES_PASSAGE).
 */
export const SLIDES_PASSAGE = {
  from: "slide {{n}} of the deck “{{name}}” (document://{{id}})",
  slide: "slide {{n}}",
  title: "the title of slide {{n}}",
  words: "these words on slide {{n}}",
  figure: "the figure {{ref}} on slide {{n}}",
  chart: "the chart on slide {{n}}",
  means:
    "The analyst selected {{what}} of this deck (1 is the cover). In their message “this”, “it” and “here” mean {{what}} of document://{{id}}; every slide they do not name stays as it is.",
};
const slidesPassage = defineTable("prompt:quotes.SLIDES_PASSAGE", SLIDES_PASSAGE);

/** What of the slide the analyst selected, in the Bench's words: the slide, its title, words, a figure or a chart. */
function slidePart(place: MoeQuotePlace): string {
  const w = slidesPassage();
  const n = String(place.slide?.n ?? "");
  const part = place.slide?.part;
  if (!part) return fill(w.slide, { n });
  return fill(w[part.kind], { n, ref: part.ref ?? "" });
}

/** Where a passage of a file came from, in the Bench's words for its kind. */
function placeFrom(place: MoeQuotePlace, words: typeof FILE_PASSAGE): string {
  const vars = { kind: place.kind.toUpperCase(), name: place.name, id: place.documentId };
  if (place.kind === "simpleslides" && place.slide)
    return fill(slidesPassage().from, { ...vars, n: String(place.slide.n) });
  return fill(place.kind === "simpledoc" ? simpledocPassage().from : words.from, vars);
}

/** After a slide's passage: what the analyst selected, and that "this" in their message means it. */
function slideMeans(place: MoeQuotePlace): string[] {
  if (place.kind !== "simpleslides" || !place.slide) return [];
  return [fill(slidesPassage().means, { what: slidePart(place), id: place.documentId })];
}

/**
 * How Moe reads passages of earlier answers the analyst replied to (H3: prompt:quotes.ANSWER_PASSAGE, same words as
 * before): the head, where a passage with no named answer came from, and the line before their message.
 */
const ANSWER_PASSAGE = {
  head_one: "The analyst is referring to this passage of an earlier answer of yours:",
  head_many: "The analyst is referring to these {{n}} passages of earlier answers of yours:",
  from_answer: "an earlier answer",
  message: "Their message: {{message}}",
  /**
   * After a passage, when the analyst commented on any passage of the message (the box at the highlight): their words
   * about passage {{n}}, outside the passage so they are never read as Moe's.
   */
  comment: "Their comment on passage {{n}}: {{comment}}",
  /** The same line for a passage they left without a comment. */
  no_comment: "Their comment on passage {{n}}: (no comment)",
  /** In place of the message line when they typed nothing: the passages (and any comments) are the message. */
  no_message: "Their message: (nothing typed beyond the passages above)",
};
const answerPassage = defineTable("prompt:quotes.ANSWER_PASSAGE", ANSWER_PASSAGE);

/** The passages a user message replied to, in the order the analyst added them. */
export function quotesOf(segments: readonly { type: string }[]): QuotedPassage[] {
  return segments.flatMap((s) => {
    if (s.type !== "quote") return [];
    const q = s as MessageSegmentQuote;
    return typeof q.text === "string" && q.text.trim()
      ? [
          {
            text: q.text.trim(),
            ...(q.messageId ? { messageId: q.messageId } : {}),
            ...(q.place ? { place: q.place } : {}),
            ...(typeof q.comment === "string" && q.comment.trim()
              ? { comment: q.comment.trim() }
              : {}),
          },
        ]
      : [];
  });
}

/**
 * Which answer each message id is, as Moe can tell it apart: the analyst's question it answered ("your answer to
 * “How big is the market?”"). Keyed by the answer's message id; answers with no question before them are left out.
 */
export function answerLabels(
  messages: readonly {
    id?: string;
    role: "user" | "assistant";
    segments: readonly { type: string }[];
  }[]
): Map<string, string> {
  const out = new Map<string, string>();
  let lastAsk: string | null = null;
  for (const m of messages) {
    const text = analystTextOf(m.segments as { type: string; text?: unknown }[]);
    if (m.role === "user") {
      if (text) lastAsk = text;
      continue;
    }
    if (m.id && text && lastAsk) {
      const ask = lastAsk.replace(/\s+/g, " ");
      out.set(m.id, `your answer to “${ask.length > 120 ? `${ask.slice(0, 119)}…` : ask}”`);
    }
  }
  return out;
}

/**
 * What the analyst said, without any passage they replied to: the text the code checks read (the file ask, the
 * go-ahead, what they have said in the chat). Moe's quoted words are never the analyst's ask.
 */
export function analystTextOf(segments: readonly { type: string; text?: unknown }[]): string {
  const typed = segments
    .map((s) => (s.type === "text" && typeof s.text === "string" ? s.text : ""))
    .join("")
    .trim();
  // A message of cards only: their comments on the passages are what they said (shared analystOwnWords).
  return analystOwnWords(typed, quotesOf(segments));
}

/**
 * The question as Moe reads it when the analyst replied to passages of earlier answers: the passages, numbered and
 * clearly marked as the ones they are referring to, each with the answer it came from, then their message. Without
 * passages, the message as typed.
 */
export function questionWithQuotes(
  prompt: string,
  quotes: readonly QuotedPassage[],
  labels: ReadonlyMap<string, string> = new Map()
): string {
  if (!quotes.length) return prompt;
  const one = quotes.length === 1;
  const words = quotes.some((q) => q.place) ? filePassage() : null;
  const said = answerPassage();
  // The analyst's comments, each after its passage and outside it: only when they commented on any passage, so a
  // message without comments (an older one, an "Ask Moe" from the editor) reads exactly as before.
  const commented = quotes.some((q) => q.comment?.trim());
  const commentLine = (q: QuotedPassage, n: number): string[] => {
    if (!commented) return [];
    const comment = q.comment?.trim();
    if (comment) return [fill(said.comment, { n: String(n), comment: passageBody(comment) })];
    // A file passage ("Ask Moe" in the editor) has no comment box: no line for it.
    return q.place ? [] : [fill(said.no_comment, { n: String(n) })];
  };
  return [
    words
      ? one
        ? words.head_one
        : fill(words.head_many, { n: String(quotes.length) })
      : one
        ? said.head_one
        : fill(said.head_many, { n: String(quotes.length) }),
    ...quotes.flatMap((q, i) => {
      const from =
        q.place && words
          ? placeFrom(q.place, words)
          : (q.messageId && labels.get(q.messageId)) || said.from_answer;
      const paragraphs =
        q.place?.paragraphs.length && words
          ? [
              words.paragraphs,
              ...q.place.paragraphs.map(
                (p) =>
                  `[¶${p.index}] ${passageBody(p.text)}${p.rich?.length ? ` ${fill(words.rich ?? FILE_PASSAGE.rich, { kinds: p.rich.join(", ") })}` : ""}`
              ),
            ]
          : [];
      return [
        `<passage n="${i + 1}" from="${from.replace(/"/g, "'")}">`,
        passageBody(q.text),
        ...paragraphs,
        ...(q.place ? slideMeans(q.place) : []),
        "</passage>",
        ...commentLine(q, i + 1),
      ];
    }),
    prompt.trim() ? fill(said.message, { message: prompt }) : said.no_message,
  ].join("\n");
}

/** A fact step of the run as the orchestrator records it: a search's step also keeps its number of results. */
export type RunStep = MoeRunSummary["steps"][number] & { count?: number };

/**
 * The run's steps as its summary keeps them: at most `max`, in order. Searches that found nothing fold: they are
 * dropped when a later search in the turn found results, else one stays ("Searched the web · no results"). A long
 * run keeps its first steps and its last one (the check that came just before the answer).
 */
export function summarySteps(steps: RunStep[], max: number): MoeRunSummary["steps"] {
  let lastHit = -1;
  steps.forEach((s, i) => {
    if (s.kind === "search" && s.count !== 0) lastHit = i;
  });
  let emptyKept = false;
  const folded = steps
    .filter((s, i) => {
      if (s.kind !== "search" || s.count !== 0) return true;
      if (i < lastHit || emptyKept) return false;
      emptyKept = true;
      return true;
    })
    .map(({ count: _count, ...s }) => s);
  if (folded.length <= max) return folded;
  return [...folded.slice(0, max - 1), folded[folded.length - 1]!];
}

/** The input tokens the hosts read from their prompt cache, over the turn's paid steps: for the run summary log line. */
export function cachedInputTokensOf(steps: readonly TurnStep[]): number {
  return steps.reduce((n, s) => n + (s.tokens?.cached ?? 0), 0);
}

/** The chat voice's moments a run asks for (moe-next/voice.ts): the ack, the round lines, the "so far" lines. */
type VoiceLineMoment = "start" | "round" | "sofar";
/**
 * Per moment, the voice lines the analyst saw and those dropped (no reply in time, an unusable reply, or a reply that
 * came after the answer started): logged on the run summary so the next study reads the drop rate from one line.
 */
type VoiceTally = Record<VoiceLineMoment, { shown: number; dropped: number }>;

export const newVoiceTally = (): VoiceTally => ({
  start: { shown: 0, dropped: 0 },
  round: { shown: 0, dropped: 0 },
  sofar: { shown: 0, dropped: 0 },
});

/** Counts one voice line: shown, or dropped. */
export function tallyVoice(t: VoiceTally, moment: VoiceLineMoment, shown: boolean): void {
  t[moment][shown ? "shown" : "dropped"]++;
}

/** The tally as the run summary logs it: totals first, then each moment. */
export function voiceSummary(t: VoiceTally): {
  voiceShown: number;
  voiceDropped: number;
  voiceLines: VoiceTally;
} {
  const all = Object.values(t);
  return {
    voiceShown: all.reduce((n, m) => n + m.shown, 0),
    voiceDropped: all.reduce((n, m) => n + m.dropped, 0),
    voiceLines: t,
  };
}
