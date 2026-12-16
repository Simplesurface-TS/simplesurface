/**
 * The figure check after Make (error analysis 28 Nov, types T5 and T4): every figure a finished deck shows that carries
 * a citation is looked up in the text Moe stored for the source it cites (moe_sources.body_text, through the source's
 * figure ledger, moe_source_figures, which is derived from that text). The model infers; code verifies. Nothing on a
 * slide is ever changed here: a figure that is not in its cited source, whose year the source does not give it, that its
 * cited page only quotes, or whose source has no stored text, is named in one plain line on the deck's result line, and
 * counted in the job's record, so the rate can be measured.
 *
 *   absent   the cited source's text holds no figure of that value (23% where the source says 22%), within the
 *            rounding the slide shows. Formats are read alike: 23% / 23 per cent / 0.23; 2.31m / 2.31 million /
 *            2,310,000; scale words and table-header scales (the shared figure reader).
 *   year     the source holds the value, but only for another year (22% shown for 2023, the source's 22% is 2024).
 *   quoted   the source holds the value only in a sentence that credits someone else ("according to McKinsey"): the
 *            line names who originates it.
 *   no_text  no text is stored for the cited source, so the figure cannot be checked.
 *
 * Pure apart from the Bench words: no model, no spend, no write. A page drawn from an analyst's own file (a primary
 * source names itself) and a figure worked out by code carry no citation, and are not checked.
 */
import {
  backs,
  readFigures,
  sentenceAt,
  type Figure,
  type ReadFigure,
  type SourceFigures,
} from "@simplesurface/shared/figures";
import { defineTable, defineText, fill } from "../moe-content/store.js";
import { ledgerFor } from "../moe-next/figures-ledger.js";
import { stateOfSource, type SessionSourceRow } from "../moe-next/update/material.js";
import type { Facts, FactFigure } from "../slide-maker/facts.js";
import type { SourceRef } from "./assemble.js";

/* ── Words (Bench) ──────────────────────────────────────────────── */

/**
 * The lines the check says on the deck's result line (copy:slides.FIGURE_CHECK). `{{n}}` the slide number, `{{figure}}`
 * the figure as the slide shows it, `{{source}}` the cited source as the slide's foot names it, `{{year}}` the year the
 * deck gives the figure, `{{source_year}}` the year(s) the source gives it, `{{origin}}` who the source credits.
 */
const FIGURE_CHECK_LINES = {
  absent: "Slide {{n}}: {{figure}} isn't in the cited source ({{source}}).",
  absent_many: "Slide {{n}}: {{figure}} isn't in the cited sources ({{source}}).",
  year: "Slide {{n}}: {{figure}} is for {{source_year}} in the cited source ({{source}}), not {{year}}.",
  quoted:
    "Slide {{n}}: {{figure}} is {{origin}}'s figure, quoted by {{source}}; cite {{origin}} itself.",
  no_text:
    "Slide {{n}}: {{figure}} couldn't be checked; no text is stored for its source ({{source}}).",
  more: "{{n}} more figures to check against their sources.",
  more_one: "1 more figure to check against its source.",
};
const figureCheckLines = defineTable("copy:slides.FIGURE_CHECK", FIGURE_CHECK_LINES);

/**
 * Make's writer, on a slide whose facts credit a figure to someone other than the page it was read on (type T4): say
 * whose figure it is in the slide's words, as the source line names only the page (prompt:slides.WRITE_ORIGIN).
 */
const WRITE_ORIGIN = `Some facts above credit a figure to someone else ("according to McKinsey", "IEA data show"): that figure is theirs, and the slide's source line names only the page it was read on. Keep their name with the figure in your words ("McKinsey's survey found …"), never as if the page had found it.`;
export const writeOrigin = defineText("prompt:slides.WRITE_ORIGIN", WRITE_ORIGIN);

/** How many notes the result line names; the rest are counted. */
const SHOWN = 3;

/* ── Who a sentence credits ─────────────────────────────────────── */

/** A name as a sentence writes it: capitalised words, with "of", "for", "and", "&" between them. */
const NAME = String.raw`((?:[Tt]he\s+)?[A-Z][\p{L}\p{N}&.'’-]*(?:\s+(?:of|for|and|&|on|de)\s+[A-Z][\p{L}\p{N}&.'’-]*|\s+[A-Z][\p{L}\p{N}&.'’-]*){0,5})`;

/**
 * The phrases that say a figure is someone else's: "according to X", "data from X", "reported by X", "X's survey
 * found", "Source: X". Each pattern's first group is who.
 */
const CREDITS: readonly RegExp[] = [
  new RegExp(String.raw`\b[Aa]ccording\s+to\s+${NAME}`, "u"),
  new RegExp(
    String.raw`\b(?:[Dd]ata|[Ff]igures|[Ee]stimates|[Nn]umbers|[Rr]esearch|[Aa]n?\s+(?:survey|report|study|analysis)|[Tt]he\s+(?:survey|report|study|analysis))\s+(?:from|by)\s+${NAME}`,
    "u"
  ),
  new RegExp(
    String.raw`\b(?:[Rr]eported|[Pp]ublished|[Ee]stimated|[Cc]ompiled|[Cc]ited|[Qq]uoted|[Ff]orecast|[Ss]urveyed)\s+by\s+${NAME}`,
    "u"
  ),
  new RegExp(String.raw`\b[Ss]ources?\s*:\s*${NAME}`, "u"),
  new RegExp(
    String.raw`${NAME}(?:'s|’s)\s+(?:latest\s+|own\s+|annual\s+|new\s+)?(?:data|figures|survey|report|study|research|analysis|estimates?|forecasts?|statistics)\b`,
    "u"
  ),
];

/** Words a capitalised run may start with that name nobody ("The survey found", "Its data"). */
const NOBODY = new Set([
  "the",
  "this",
  "that",
  "these",
  "those",
  "its",
  "our",
  "their",
  "his",
  "her",
  "a",
  "an",
  "in",
  "on",
  "by",
  "last",
  "next",
  "new",
  "latest",
  "annual",
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
]);

/** Who a sentence credits for its figure ("According to McKinsey, 88% …" → "McKinsey"), else null. */
export function creditedIn(sentence: string): string | null {
  for (const re of CREDITS) {
    const m = re.exec(sentence);
    const who = m?.[1]
      ?.replace(/^[Tt]he\s+/, "")
      .replace(/[.,;:'’-]+$/, "")
      .trim();
    if (!who) continue;
    const words = who.split(/\s+/);
    if (words.every((w) => NOBODY.has(w.toLowerCase()))) continue;
    if (NOBODY.has(words[0]!.toLowerCase())) continue;
    return who.slice(0, 60);
  }
  return null;
}

/** Whether a fact's text credits any of its figures to someone else: what the writer's origin line waits for. */
export const creditsSomeone = (text: string): boolean => creditedIn(text) !== null;

/** The words of a name that identify it, lower case, two letters or more. */
const tokensOf = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 2 && !NOBODY.has(t));

/** Whether `who` is the source itself (its name, title, publisher or host names it): a page citing its own data. */
function isItself(who: string, src: CheckedSource): boolean {
  const hay = [
    src.name,
    src.title,
    src.publisher,
    src.url,
    src.ledger?.head.title,
    src.ledger?.head.site,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return tokensOf(who).some((t) => hay.includes(t));
}

/* ── Figures and years ──────────────────────────────────────────── */

/** What the comparison needs of a figure on a slide. */
type Claim = {
  value: number;
  shown: number;
  scale: number;
  unit: string | null;
  tolerance: number;
};

/** A year-shaped whole number written alone is a date, not a figure. */
const isYear = (r: Pick<ReadFigure, "unit" | "scale" | "value">) =>
  r.unit === null &&
  r.scale === 1 &&
  Number.isInteger(r.value) &&
  r.value >= 1900 &&
  r.value <= 2100;

/** A fact's figure as the comparison reads it: its value as the facts hold it, the rounding its writing shows. */
function claimOf(f: FactFigure): Claim {
  const read = readFigures(f.written, { every: true }).find((r) => !isYear(r));
  const scale = f.scale || 1;
  const decimals = /\d(?:\.(\d+))?\D*$/.exec(f.written.replace(/,/g, ""))?.[1]?.length ?? 0;
  const tolerance =
    read && Math.abs(read.value - f.value) <= Math.abs(f.value) * 1e-9 + read.tolerance
      ? read.tolerance
      : 0.5 * 10 ** -decimals * scale;
  return { value: f.value, shown: f.value / scale, scale, unit: f.unit, tolerance };
}

/** A per cent written as a share of one ("0.23" for 23%), or the other way round. */
function asShare(claim: Claim, r: Pick<Figure, "value" | "unit" | "scale">): boolean {
  if (claim.unit === "%" && r.unit === null && r.scale === 1 && Math.abs(r.value) <= 1.5)
    return Math.abs(r.value * 100 - claim.value) <= claim.tolerance;
  if (claim.unit === null && claim.scale === 1 && Math.abs(claim.value) <= 1.5 && r.unit === "%")
    return Math.abs(claim.value * 100 - r.value) <= claim.tolerance * 100;
  return false;
}

/** Whether a record of the source holds the claim's figure. */
const holds = (claim: Claim, r: Figure): boolean =>
  backs(claim, r) || backs(claim, { ...r, value: -r.value }) || asShare(claim, r);

/** The year a fact gives its figure: its own period's, else the one year its paragraph leads with. */
function yearOf(f: Pick<FactFigure, "period" | "leadYears">): number | null {
  const y =
    /(?:19|20)\d{2}/.exec(f.period ?? "")?.[0] ??
    (f.leadYears.length === 1 ? f.leadYears[0] : undefined);
  return y ? Number(/(?:19|20)\d{2}/.exec(y)?.[0] ?? NaN) || null : null;
}

/**
 * The year a source gives one of its records: its own period's, else the one year its sentence states ("… a 22% drop
 * to 2.31 million units in 2024."). Null when its sentence states none, or more than one.
 */
function recordYear(r: Pick<Figure, "period" | "sentence">): number | null {
  if (r.period) return r.period.year;
  const years = [...new Set(r.sentence.match(/\b(?:19|20)\d{2}\b/g) ?? [])];
  return years.length === 1 ? Number(years[0]) : null;
}

/* ── The sources ─────────────────────────────────────────────────── */

/** A cited source as the check reads it: its stored text and ledger, and its name as the slide's foot gives it. */
type CheckedSource = {
  /** The name the slide's foot gives it ("EHPA 2024"). */
  name: string;
  title?: string;
  url?: string;
  publisher?: string;
  /** The text Moe stored for it (moe_sources.body_text, else its excerpt); null when there is none. */
  text: string | null;
  /** Its figure ledger, read from that text (the persisted one when current). */
  ledger: SourceFigures | null;
};

/** An address compared loosely: no fragment, no trailing slash, the host in lower case. */
const urlKey = (u: string | undefined | null): string =>
  (u ?? "")
    .trim()
    .replace(/#.*$/, "")
    .replace(/\/+$/, "")
    .replace(/^(https?:\/\/)?(?:www\.)?([^/]+)/i, (_m, _s: string, host: string) =>
      host.toLowerCase()
    );

/**
 * The chat's stored sources by address: what a citation's URL finds (an answer's and a simpledoc's citations alike carry
 * the address of the page they cite). Of two rows at one address, the one with the longer stored text.
 */
function sourcesByUrl(rows: readonly SessionSourceRow[]): Map<string, SessionSourceRow> {
  const out = new Map<string, SessionSourceRow>();
  const len = (r: SessionSourceRow) => (r.bodyText?.trim() || r.excerpt?.trim() || "").length;
  for (const r of rows) {
    const k = urlKey(r.url);
    if (!k) continue;
    const had = out.get(k);
    if (!had || len(r) > len(had)) out.set(k, r);
  }
  return out;
}

/** A stored source row as the check reads it. Null text when Moe stored none. */
function checkedSource(
  row: SessionSourceRow | undefined,
  named: { name: string; title?: string; url?: string; publisher?: string }
): CheckedSource {
  const text = row ? row.bodyText?.trim() || row.excerpt?.trim() || null : null;
  return {
    name: named.name,
    ...(named.title ? { title: named.title } : {}),
    ...(named.url ? { url: named.url } : {}),
    ...(named.publisher ? { publisher: named.publisher } : {}),
    text,
    ledger: row && text ? ledgerFor(row, stateOfSource(row)) : null,
  };
}

/* ── The check ───────────────────────────────────────────────────── */

export type FigureNoteKind = "absent" | "year" | "quoted" | "no_text";

/** One figure the check names. */
export type FigureNote = {
  slide: number;
  kind: FigureNoteKind;
  /** The figure as the slide shows it. */
  figure: string;
  /** The cited source(s), as the foot names them. */
  sources: string[];
  /** year: the year the deck gives it, and the year(s) the source gives it. */
  year?: number;
  sourceYears?: number[];
  /** quoted: who the source credits. */
  origin?: string;
};

/** What the check found: how many cited figures it read, how many their sources hold, and what it names. */
type FigureCheck = { checked: number; held: number; notes: FigureNote[] };

/**
 * A drawn title's own words: its HTML with every figure code printed taken out (a fact's or a worked-out one's: each
 * is a `span.fig`, with its unit inside it and any unit word after it), so what figures are left were typed, as an
 * analyst's own title keeps them. A figure's source number (its `sup.ss-cite`, W1-D) is code's too.
 */
export const typedTitleText = (titleHtml: string): string =>
  titleHtml
    .replace(/<sup class="ss-cite">[^<]*<\/sup>/g, "")
    .replace(
      /<span class="fig"[^>]*>[^<]*(?:<span class="fig-u">[^<]*<\/span>)?<\/span>(?:<span class="ss-unit">[^<]*<\/span>)?/g,
      " "
    )
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

/** One page of a finished deck, as the check reads it. */
export type CheckedPage = {
  /** Its slide number (the cover is 1). */
  slide: number;
  /** Every ref the page shows (title, body and charts: Assembled.refs). */
  refs: readonly string[];
  /** The title's own words, without the figures code printed (typedTitleText): what is left was typed. */
  typedTitle: string;
};

/** A figure to check: how the slide shows it, what it is, the year the deck gives it, and the marks it carries. */
type Shown = { written: string; claim: Claim; year: number | null; cites: number[] };

/** How one figure stands against its cited sources. */
function verdict(
  fig: Shown,
  sources: readonly CheckedSource[]
): (Omit<FigureNote, "slide" | "figure" | "sources"> & { sources?: string[] }) | null {
  const withText = sources.filter((s) => s.text);
  if (!withText.length) return { kind: "no_text", sources: sources.map((s) => s.name) };
  const holding: { src: CheckedSource; recs: Figure[] }[] = [];
  for (const src of withText) {
    const recs = recordsHolding(fig.claim, src);
    if (recs.length) holding.push({ src, recs });
  }
  if (!holding.length) return { kind: "absent", sources: withText.map((s) => s.name) };
  // The year: only when every record that holds the value is dated, and none is dated the deck's year.
  const recs = holding.flatMap((h) => h.recs);
  const years = recs.map(recordYear);
  if (fig.year !== null && years.every((y) => y !== null) && !years.includes(fig.year)) {
    const sourceYears = [...new Set(years as number[])].sort((a, b) => a - b);
    return { kind: "year", year: fig.year, sourceYears, sources: holding.map((h) => h.src.name) };
  }
  // Who originates it: a page whose every sentence holding the figure credits someone else only quotes it. A source
  // that states it in its own words (or credits itself) originates it, and the figure stands.
  let quoted: { origin: string; source: string } | null = null;
  for (const h of holding) {
    const own = h.recs.filter((r) => fig.year === null || [null, fig.year].includes(recordYear(r)));
    const credited = own.map((r) => creditedIn(r.sentence));
    if (credited.some((c) => c === null || isItself(c, h.src))) return null;
    quoted ??= { origin: credited[0]!, source: h.src.name };
  }
  return quoted ? { kind: "quoted", origin: quoted.origin, sources: [quoted.source] } : null;
}

/** The records of a source's text that hold the claim: from its ledger, else (a ledger cut at its cap) the text read. */
function recordsHolding(claim: Claim, src: CheckedSource): Figure[] {
  const fromLedger = (src.ledger?.figures ?? []).filter((r) => holds(claim, r));
  if (fromLedger.length || !src.text || (src.ledger && !src.ledger.truncated)) return fromLedger;
  return readFigures(src.text, { every: true })
    .filter((r) => !isYear(r))
    .map(
      (r): Figure => ({
        ...r,
        id: "",
        sourceId: "",
        how: "read",
        at: r.start,
        end: r.end,
        period: null,
        sentence: sentenceAt(src.text!, r.start, r.end),
        hints: {},
      })
    )
    .filter((r) => holds(claim, r));
}

/**
 * The deck's figures against their cited sources. `sourceOf(n)` is citation mark n's source (its stored text and the
 * name the foot gives it), null when the deck's citations have no such mark. A figure is checked once per slide.
 */
export function checkDeckFigures(args: {
  facts: Facts;
  pages: readonly CheckedPage[];
  sourceOf: (n: number) => CheckedSource | null;
}): FigureCheck {
  const { facts, pages, sourceOf } = args;
  const out: FigureCheck = { checked: 0, held: 0, notes: [] };
  for (const page of pages) {
    const figs = page.refs
      .map((k) => facts.figures.get(k))
      .filter((f): f is FactFigure => !!f && f.cites.length > 0);
    const shown: Shown[] = figs.map((f) => ({
      written: f.written,
      claim: claimOf(f),
      year: yearOf(f),
      cites: f.cites,
    }));
    // A figure the title types itself (an analyst's own title kept as written) stands for the page's citations. Read
    // as the figure reader reads a figure: years, small whole counts and numbers in a name are not figures.
    const pageCites = [...new Set(figs.flatMap((f) => f.cites))];
    if (pageCites.length) {
      const years = [...new Set(page.typedTitle.match(/\b(?:19|20)\d{2}\b/g) ?? [])];
      for (const r of readFigures(page.typedTitle)) {
        if (isYear(r)) continue;
        shown.push({
          written: r.raw.trim(),
          claim: {
            value: r.value,
            shown: r.shown,
            scale: r.scale,
            unit: r.unit,
            tolerance: r.tolerance,
          },
          year: years.length === 1 ? Number(years[0]) : null,
          cites: pageCites,
        });
      }
    }
    const seen = new Set<string>();
    for (const fig of shown) {
      const key = `${fig.claim.value}|${fig.claim.unit}|${fig.year}|${fig.cites.join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const sources = fig.cites.map(sourceOf).filter((s): s is CheckedSource => !!s);
      if (!sources.length) continue;
      out.checked++;
      const v = verdict(fig, sources);
      if (!v || v.kind === "quoted") out.held++;
      if (v)
        out.notes.push({
          slide: page.slide,
          figure: fig.written,
          ...v,
          sources: [...new Set(v.sources ?? sources.map((s) => s.name))],
        });
    }
  }
  return out;
}

/** The check's notes as the result line says them: up to three, then how many more. Empty when there are none. */
export function figureCheckLine(check: Pick<FigureCheck, "notes">): string {
  const w = figureCheckLines();
  const line = (x: FigureNote) =>
    fill(
      x.kind === "absent" && x.sources.length > 1
        ? w.absent_many
        : x.kind === "absent"
          ? w.absent
          : x.kind === "year"
            ? w.year
            : x.kind === "quoted"
              ? w.quoted
              : w.no_text,
      {
        n: String(x.slide),
        figure: x.figure,
        source: x.sources.join("; "),
        year: String(x.year ?? ""),
        source_year: (x.sourceYears ?? []).join(" and "),
        origin: x.origin ?? "",
      }
    );
  const rest = check.notes.length - SHOWN;
  return [
    ...check.notes.slice(0, SHOWN).map(line),
    rest > 1 ? fill(w.more, { n: String(rest) }) : rest === 1 ? w.more_one : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** The check's counts for the job's record: what was checked, held, and named by kind (the rate we measure). */
export function figureCheckRecord(check: FigureCheck): Record<string, number> {
  const by = (k: FigureNoteKind) => check.notes.filter((x) => x.kind === k).length;
  return {
    checked: check.checked,
    held: check.held,
    absent: by("absent"),
    year: by("year"),
    quoted: by("quoted"),
    no_text: by("no_text"),
  };
}

/**
 * Citation mark n's source for a deck: the chat's stored row at the address the citation names (a web page, or a
 * workspace file's document:// address), named as the slide's foot names it. Null when the deck's citations have no
 * such mark.
 */
export function deckSourceOf(
  citations: readonly { n: number; title: string; url?: string }[],
  rows: readonly SessionSourceRow[],
  footName: (n: number) => SourceRef | null
): (n: number) => CheckedSource | null {
  const byUrl = sourcesByUrl(rows);
  const byN = new Map(citations.map((c) => [c.n, c]));
  const memo = new Map<number, CheckedSource | null>();
  return (n) => {
    if (memo.has(n)) return memo.get(n)!;
    const c = byN.get(n);
    const ref = c ? footName(n) : null;
    const got = c
      ? checkedSource(c.url ? byUrl.get(urlKey(c.url)) : undefined, {
          name: ref?.name || c.title,
          title: c.title,
          ...(c.url ? { url: c.url } : {}),
          ...(ref?.publisher ? { publisher: ref.publisher } : {}),
        })
      : null;
    memo.set(n, got);
    return got;
  };
}
