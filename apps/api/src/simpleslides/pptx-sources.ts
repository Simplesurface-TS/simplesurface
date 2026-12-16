/**
 * The Sources slide of a deck's PowerPoint (export-pptx.ts): one slide for each Sources page the deck shows, never
 * more (26 Nov: a 6-slide deck opened as an 8-slide PPTX, its one Sources page continued on two more slides). The page
 * draws each source on one line cut with "…" (frame.ts .ss-ref-title, white-space: nowrap), so the browser's layout
 * holds each title's whole width and a placed text box ran past the slide (staging, 23 Nov: boxes to 21.9 in on a
 * 13.33 in slide). Here the list is drawn again from its rows, inside the slide's margins at the page's type size, in
 * the page's own form (full rows or title-only rows, in its columns):
 *
 *   1. every title wrapped within its column, when the list fits the one slide so;
 *   2. else each row on one line cut with "…", as the page draws it;
 *   3. a list the page closed on "+N more" is listed whole when the slide holds it, else as the page shows it.
 *
 * No type is set smaller, and no source is dropped from the file: the slide's notes list every source in full.
 */
import { parseDocument } from "htmlparser2";
import type { ChildNode, Element } from "domhandler";
import type pptxgenModule from "pptxgenjs";
import { sourceRowMeta, sourceRowTitle, type SourceRef } from "./assemble.js";

type Slide = ReturnType<InstanceType<typeof pptxgenModule>["addSlide"]>;

/**
 * One source as the slide lists it; `more` marks the row that closes a list cut short ("+N more", no number). `url`: the
 * page its domain links to (`link`, the domain as the meta line ends on it); a title-only row links its title. `n`: its
 * deck number, as the page prints it (W1-D); absent, the rows are numbered in order.
 */
export type SourceRow = {
  title: string;
  meta: string;
  more?: true;
  url?: string;
  link?: string;
  n?: number;
};

/** A deck's source with its deck number (deck.ts Rebuilt.sources), when the deck is numbered. */
export type NumberedSource = SourceRef & { n?: number };

/** A Sources page as its HTML lists it: its rows, how many more it says it left out, and its own form. */
type SourcePage = {
  rows: SourceRow[];
  more: number;
  /** The page's "+N more" row, in its own words. */
  moreLine?: string;
  /** Title-only rows (.ss-refs-c). */
  compact?: boolean;
  /** The page's columns (.ss-grid-2 / .ss-grid-3); 1 for a single list. */
  cols?: 1 | 2 | 3;
};

/** px on the 1280 x 720 page. */
export type SourceGeom = { x: number; y: number; w: number; h: number };

export type SourceStyle = {
  sans: string;
  mono: string;
  ink: string;
  faint: string;
  accent: string;
  grid: string;
};

const COL_GAP = 48;
const NUM_W = 28;
const NUM_GAP = 16;
const TITLE_PX = 15;
const TITLE_LH = 20;
const META_PX = 11;
const META_LH = 16;
const PAD = 8;
const PAD_COMPACT = 4;
/** The page's fixed rows (frame.ts REF_ROW, REF_ROW_C): a title line over a meta line, or the title line alone. */
const ROW_FULL = 54;
const ROW_COMPACT = 29;
/** Average glyph width in em: generous, so a title is given the lines it needs and never overflows its box. */
const TITLE_EM = 0.58;
const META_EM = 0.66;

const px2in = (px: number) => Math.round((px / 96) * 1000) / 1000;
const pt = (px: number) => Math.round(px * 0.75 * 10) / 10;

const isEl = (n: ChildNode): n is Element => n.type === "tag";
const classesOf = (e: Element) => new Set((e.attribs.class ?? "").split(/\s+/).filter(Boolean));
const textOf = (n: ChildNode): string =>
  n.type === "text"
    ? (n as unknown as { data: string }).data
    : isEl(n)
      ? n.children.map(textOf).join("")
      : "";
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Whether a page's HTML is a Sources page (it holds references rows). */
export const isSourcesHtml = (html: string) => /class="ss-ref"/.test(html);

/** The rows a Sources page's HTML lists, in order, how many more it says it left out ("+N more", no number), its form. */
export function sourceRowsOf(html: string): SourcePage {
  const rows: SourceRow[] = [];
  let more = 0;
  let moreLine: string | undefined;
  let compact = false;
  let cols: 1 | 2 | 3 = 1;
  const walk = (n: ChildNode) => {
    if (!isEl(n)) return;
    const c = classesOf(n);
    if (c.has("ss-refs-c")) compact = true;
    if (c.has("ss-grid-3")) cols = 3;
    else if (c.has("ss-grid-2") && cols < 2) cols = 2;
    if (n.name === "li" && c.has("ss-ref")) {
      let num = "";
      let title = "";
      let meta = "";
      let url = "";
      let link = "";
      const anchor = (m: ChildNode) => {
        if (!isEl(m)) return;
        if (m.name === "a" && classesOf(m).has("ss-ref-link") && m.attribs.href) {
          url = m.attribs.href;
          link = squash(textOf(m));
        } else m.children.forEach(anchor);
      };
      const inner = (m: ChildNode) => {
        if (!isEl(m)) return;
        const k = classesOf(m);
        if (k.has("ss-ref-n")) num = squash(textOf(m));
        else if (k.has("ss-ref-title")) title = squash(textOf(m));
        else if (k.has("ss-ref-meta")) {
          meta = squash(textOf(m));
          m.children.forEach(anchor);
        } else m.children.forEach(inner);
      };
      n.children.forEach(inner);
      if (num && title)
        rows.push({
          title,
          meta,
          ...(url && link ? { url, link } : {}),
          ...(/^\d+$/.test(num) ? { n: Number(num) } : {}),
        });
      else if (title) {
        more = Number(/\d+/.exec(title)?.[0] ?? 0);
        moreLine = title;
      }
      return;
    }
    n.children.forEach(walk);
  };
  (parseDocument(html, { decodeEntities: true }).children as ChildNode[]).forEach(walk);
  return { rows, more, ...(moreLine ? { moreLine } : {}), compact, cols };
}

/** A source's meta line as its Sources row shows it (assemble.ts sourcesPages): publisher · date · domain. */
const metaOf = (s: SourceRef) => [...sourceRowMeta(s), ...(s.host ? [s.host] : [])].join(" · ");

/** A source's link as a row carries it: its page, and the domain the meta line ends on. */
const linkOf = (s: SourceRef): Pick<SourceRow, "url" | "link"> =>
  s.url && s.host ? { url: s.url, link: s.host } : {};

/**
 * The page's own rows (its words, as it shows them), then the sources it closed on "+N more" instead of listing: the
 * first `more` of the deck's sources the page does not name. A title-only row has no link on the page (it has no meta
 * line): it takes its source's, found by the title the page drew for it.
 */
function withAllSources(
  page: Pick<SourcePage, "rows" | "more" | "compact">,
  all: readonly NumberedSource[]
): SourceRow[] {
  const compact = !!page.compact;
  // Only a title one source alone is drawn with: two sources of one title (on two sites) can't be told apart by it, so
  // neither row is linked rather than both to the first one's page.
  const byTitle = new Map<string, SourceRef | null>();
  for (const s of all) {
    const t = squash(sourceRowTitle(s, compact));
    if (t) byTitle.set(t, byTitle.has(t) ? null : s);
  }
  const out = page.rows.map((r) => {
    const s = r.url ? undefined : byTitle.get(r.title);
    return s && compact ? { ...r, ...linkOf(s) } : r;
  });
  if (!page.more) return out;
  const have = new Set(page.rows.map((r) => r.title));
  let left = page.more;
  for (const s of all) {
    const title = squash(sourceRowTitle(s, compact));
    if (!left) break;
    if (title && !have.has(title)) {
      have.add(title);
      out.push({ title, meta: metaOf(s), ...linkOf(s), ...(s.n ? { n: s.n } : {}) });
      left--;
    }
  }
  return out;
}

/** How the slide draws its rows: full (title over meta) or title-only, in columns, each wrapped or on one line. */
type Form = { cols: 2 | 3; compact: boolean; oneLine: boolean };

const colW = (g: SourceGeom, cols: number) => (g.w - (cols - 1) * COL_GAP) / cols;
const textW = (g: SourceGeom, cols: number) => colW(g, cols) - NUM_W - NUM_GAP;

const linesFor = (text: string, em: number, size: number, w: number) =>
  Math.max(1, Math.ceil((text.length * size * em) / w));

/** A line cut with "…" to what its width holds, as the page's text-overflow: ellipsis draws it. */
function cutToLine(text: string, em: number, size: number, w: number): string {
  const most = Math.max(1, Math.floor(w / (size * em)));
  return text.length <= most ? text : `${text.slice(0, Math.max(0, most - 1)).trimEnd()}…`;
}

/** A row's height in a form: its title lines (over its meta lines in a full row), padded above and below. */
function heightIn(r: SourceRow, g: SourceGeom, f: Form): number {
  const full = !f.compact && !!r.meta;
  if (f.oneLine) return full ? ROW_FULL : ROW_COMPACT;
  const w = textW(g, f.cols);
  const title = linesFor(r.title, TITLE_EM, TITLE_PX, w) * TITLE_LH;
  return full
    ? title + linesFor(r.meta, META_EM, META_PX, w) * META_LH + 2 * PAD
    : title + 2 * PAD_COMPACT;
}

type Placed = {
  row: SourceRow;
  /** Its number on the page; 0 for the "+N more" row. */
  n: number;
  x: number;
  y: number;
  /** The column's width. */
  w: number;
  h: number;
  /** The title (and meta) on one line, cut with "…". */
  oneLine: boolean;
  /** The meta line is drawn. */
  meta: boolean;
};

/** The rows in this form on the one slide (down a column, then the next), or null when the slide can't hold them so. */
function placeIn(rows: readonly SourceRow[], g: SourceGeom, f: Form): Placed[] | null {
  const out: Placed[] = [];
  const cw = colW(g, f.cols);
  // On one line every row is the page's fixed height: split evenly into the columns, as the page splits them.
  const per = f.oneLine ? Math.max(1, Math.ceil(rows.length / f.cols)) : Infinity;
  let col = 0;
  let y = 0;
  let n = 0;
  for (const [i, row] of rows.entries()) {
    const h = heightIn(row, g, f);
    if ((y > 0 && y + h > g.h) || (i > 0 && i % per === 0)) {
      col += 1;
      y = 0;
    }
    if (col >= f.cols || h > g.h) return null;
    if (!row.more) n += 1;
    out.push({
      row,
      n: row.more ? 0 : (row.n ?? n),
      x: g.x + col * (cw + COL_GAP),
      y: g.y + y,
      w: cw,
      h,
      oneLine: f.oneLine,
      meta: !f.compact && !!row.meta,
    });
    y += h;
  }
  return out;
}

/** The "+N more" row in the page's own words, for `n` left out. */
const moreRow = (page: SourcePage, n: number): SourceRow => ({
  title: page.moreLine ? page.moreLine.replace(/\d+/, String(n)) : `+${n} more`,
  meta: "",
  more: true,
});

/**
 * One Sources page's rows on its one slide: the whole list when the deck's sources fill in what the page closed on
 * "+N more" and the slide holds them, else the page's own rows and its "+N more" row; wrapped when they fit so, else
 * on one line as the page draws them. Never a second slide: a slide that holds fewer rows than the page (its body
 * shorter than the page's) ends on how many more there are, as the page does.
 */
export function placeSources(
  page: SourcePage,
  all: readonly NumberedSource[],
  g: SourceGeom
): Placed[] {
  const cols: 2 | 3 = page.cols === 3 ? 3 : 2;
  const compact = !!page.compact;
  const forms: Form[] = [
    { cols, compact, oneLine: false },
    { cols, compact, oneLine: true },
  ];
  const whole = withAllSources(page, all);
  // The page's own rows, with the links a title-only row takes from its source.
  const own = whole.slice(0, page.rows.length);
  const lists: SourceRow[][] = [];
  if (whole.length === page.rows.length + page.more) lists.push(whole);
  if (page.more) lists.push([...own, moreRow(page, page.more)]);
  for (const rows of lists)
    for (const f of forms) {
      const placed = placeIn(rows, g, f);
      if (placed) return placed;
    }
  const f: Form = { cols: 3, compact: true, oneLine: true };
  const most = Math.max(1, Math.floor(g.h / ROW_COMPACT) * f.cols - 1);
  const kept = own.slice(0, most);
  const left = page.rows.length - kept.length + page.more;
  return placeIn(left ? [...kept, moreRow(page, left)] : kept, g, f) ?? [];
}

/** The Sources slide's notes: every source in full, one a line, so nothing the slide cuts or leaves out is lost. */
export function sourcesNotes(page: SourcePage, all: readonly NumberedSource[]): string {
  const rows = withAllSources(page, all);
  if (!rows.length) return "";
  return [
    "Sources",
    ...rows.map(
      (r, i) =>
        `${r.n ?? i + 1}. ${r.title}${r.meta ? ` (${r.meta})` : ""}${r.url ? ` ${r.url}` : ""}`
    ),
  ].join("\n");
}

/** One slide's rows as text boxes (a number, the title over its meta) and the hairline under each. */
export function drawSourceRows(slide: Slide, placed: readonly Placed[], st: SourceStyle): void {
  for (const p of placed) {
    const pad = p.meta ? PAD : PAD_COMPACT;
    const w = p.w - NUM_W - NUM_GAP;
    const title = p.oneLine ? cutToLine(p.row.title, TITLE_EM, TITLE_PX, w) : p.row.title;
    const meta = !p.meta ? "" : p.oneLine ? cutToLine(p.row.meta, META_EM, META_PX, w) : p.row.meta;
    if (p.n)
      slide.addText(String(p.n).padStart(2, "0"), {
        x: px2in(p.x),
        y: px2in(p.y + pad),
        w: px2in(NUM_W),
        h: px2in(TITLE_LH),
        margin: 0,
        valign: "top",
        wrap: true,
        fit: "none",
        fontFace: st.mono,
        fontSize: pt(13),
        color: st.accent,
      });
    const url = p.row.more ? undefined : p.row.url;
    const metaStyle = { fontFace: st.mono, fontSize: pt(META_PX), color: st.faint };
    // The domain the meta line ends on links to its page, as on the page; one cut by "…" is not the domain: no link.
    const link = url && p.row.link && meta.endsWith(p.row.link) ? p.row.link : "";
    const lead = link ? meta.slice(0, meta.length - link.length) : meta;
    const runs = [
      {
        text: title,
        options: {
          fontFace: st.sans,
          fontSize: pt(TITLE_PX),
          color: p.row.more ? st.faint : st.ink,
          ...(meta ? { breakLine: true } : {}),
          // A title-only row has no domain: its title links to the page.
          ...(url && !p.meta ? { hyperlink: { url } } : {}),
        },
      },
      ...(lead ? [{ text: lead, options: metaStyle }] : []),
      ...(link ? [{ text: link, options: { ...metaStyle, hyperlink: { url: url! } } }] : []),
    ];
    slide.addText(runs, {
      x: px2in(p.x + NUM_W + NUM_GAP),
      y: px2in(p.y + pad),
      w: px2in(w),
      h: px2in(p.h - 2 * pad),
      margin: 0,
      valign: "top",
      wrap: true,
      fit: "none",
      lineSpacing: pt(TITLE_LH),
      paraSpaceBefore: 0,
      paraSpaceAfter: 0,
    });
    slide.addShape("line", {
      x: px2in(p.x),
      y: px2in(p.y + p.h),
      w: px2in(p.w),
      h: 0,
      line: { color: st.grid, width: 0.75 },
    });
  }
}
