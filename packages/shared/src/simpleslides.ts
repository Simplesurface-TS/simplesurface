/**
 * simpleslides: a deck Moe makes as HTML pages, stored as one JSON file on a `documents` row of format "simpleslides".
 * The API writes it (apps/api/src/simpleslides); the web shows each page in a sandboxed frame. Every page's HTML is the
 * server's: sanitised by an allowlist, its figures written by code from their sources.
 *
 * Deck v2 (editing, phase 0): each page also keeps its written form (`env`: words with figures as tokens, chart specs)
 * and the outline row it was written for (`row`), slides have stable ids, and the material the deck was made from is
 * kept frozen beside it (`kit`). Code draws every page from these through the same guard, so a page can be drawn again,
 * moved, removed or copied at no model cost. A v1 deck (made before editing) stays readable and is never changed.
 */

import { isSimpleslidesChart, type SimpleslidesChartKind } from "./design/chart-kinds.js";
import { isSlideType, type SlideType } from "./moe/slides-bench.js";

/** The stored file's MIME type. */
export const SIMPLESLIDES_MIME = "application/vnd.simplesurface.simpleslides+json";

/** The size every page is drawn at; the viewer scales it. */
export const SIMPLESLIDES_PAGE = { w: 1280, h: 720 } as const;

/**
 * W2-A: the body's column on a page, by the form its section's classes name (a Style's rail or side panel moves it; the
 * API's frame.ts FORM_GEOMETRY draws it, and a test there holds the two together): its left edge and width, in page px.
 */
export function simpleslidesColumnOf(sectionClasses: string): { x: number; w: number } {
  const c = sectionClasses.split(/\s+/);
  if (c.includes("ss-form-rail")) return { x: 392, w: 840 };
  if (c.includes("ss-form-panel"))
    return c.includes("ss-side-right") ? { x: 64, w: 752 } : { x: 464, w: 752 };
  return { x: 64, w: 1152 };
}

/**
 * A page's written form (deck v2): the reply its HTML was assembled from, as the writer (or a later change) wrote it.
 * Words with every figure as a token ("{A2:n7}"), chart slots with their specs, the facts the page declared. Code draws
 * the page from it through the same guard every time (apps/api/src/simpleslides/deck.ts rebuildDeck); HTML is never
 * stored any other way.
 */
export type SimpleEnvelope = {
  label?: string;
  title: string;
  html: string;
  charts?: unknown[];
  facts?: unknown[];
  ground?: unknown;
};

/** The outline row a page was written for (deck v2): its title, the title as code settled it, and its sources. */
export type SimpleSlideRow = {
  title: string;
  /** The row's title with no typed figure (make.ts settledTitle): what a page with no usable reply shows. */
  settled: string;
  /** The material's source ids the page may draw on ("A1", "S3"). */
  sources: string[];
  /** The kind of point the outline row asked for, when it named one. */
  message?: string;
};

/** The cover's written form (deck v2): its one sentence (figures as tokens), and the date it was made on. */
export type SimpleCoverForm = {
  sentence: string | null;
  date: string;
  /** The cover's picture (a key of deck.pictures), drawn full-bleed behind the cover's words; absent: none. */
  picture?: string;
};

/**
 * A picture a deck holds (slides with pictures, 23 Nov): its bytes are stored once, beside the deck's kit, named by the
 * SHA-256 of the re-encoded bytes (apps/api/src/simpleslides/pictures.ts). A page shows one only in its kit's slot
 * (`<figure class="ss-picture" data-picture="p_…">`), which code fills: the stored HTML never holds an image.
 */
export type SimplePicture = {
  sha: string;
  mime: SimplePictureMime;
  w: number;
  h: number;
  /** Who put it in: Moe drew it, the analyst uploaded it, or it came from the workspace's files (a logo). */
  by: "moe" | "hand" | "file";
  /** What it shows, in a sentence (the frame's alt text). */
  alt: string;
  /**
   * The picture as a data: URI (base64), set only by the server when it hands a deck to a viewer, never stored (the
   * store drops it). The frame's CSP allows data: images only, so the frame makes no request at all.
   */
  src?: string;
};

export type SimplePictureMime = "image/jpeg" | "image/png";

/** A picture's id: "p_" and 8 hex digits. Any other value names no picture. */
export const SIMPLE_PICTURE_ID = /^p_[0-9a-f]{8}$/;
/** A picture's data: URI as the server writes it: one of the two types, base64 only. */
const PICTURE_SRC = /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/;

/** A deck's pictures as stored (no `src`): every id a picture id, every field checked. */
function readPictures(v: unknown): Record<string, SimplePicture> | undefined {
  const o = obj(v);
  if (!o) return undefined;
  const out: Record<string, SimplePicture> = {};
  for (const [id, raw] of Object.entries(o)) {
    const p = obj(raw);
    if (!SIMPLE_PICTURE_ID.test(id) || !p) continue;
    if (typeof p.sha !== "string" || !/^[0-9a-f]{64}$/.test(p.sha)) continue;
    if (p.mime !== "image/jpeg" && p.mime !== "image/png") continue;
    const w = Number(p.w);
    const h = Number(p.h);
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) continue;
    out[id] = {
      sha: p.sha,
      mime: p.mime,
      w,
      h,
      by: p.by === "moe" || p.by === "file" ? p.by : "hand",
      alt: str(p.alt).slice(0, 500),
      ...(typeof p.src === "string" && PICTURE_SRC.test(p.src) ? { src: p.src } : {}),
    };
  }
  return Object.keys(out).length ? out : undefined;
}

/** The picture ids a page's HTML (or a written form's) places, in order, once each. */
export function pictureIdsIn(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/\bdata-picture="(p_[0-9a-f]{8})"/g))
    if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

const escAttr = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * A page's picture slots filled: each slot code wrote (`<figure class="ss-picture…" data-picture="p_…">`, empty) gets
 * its picture as an <img> with a data: URI, when the deck holds that picture with its `src`; a slot whose picture has
 * no `src` stays empty (the kit draws it as a quiet box). Only code calls this, on code's own HTML; the src is checked
 * again here, so nothing but a data: image of our two types ever goes in.
 */
export function fillPictures(
  html: string,
  pictures: Readonly<Record<string, SimplePicture>> | undefined
): string {
  if (!pictures || !html.includes("data-picture=")) return html;
  return html.replace(
    /(<figure\b[^>]*\bdata-picture="(p_[0-9a-f]{8})"[^>]*>)(<\/figure>)/g,
    (all, open: string, id: string, close: string) => {
      const p = Object.prototype.hasOwnProperty.call(pictures, id) ? pictures[id] : undefined;
      if (!p?.src || !PICTURE_SRC.test(p.src)) return all;
      return `${open}<img class="ss-picture-img" src="${p.src}" alt="${escAttr(p.alt)}">${close}`;
    }
  );
}

/**
 * A change Moe made to a slide that waits for Keep or Undo (phase 2): the filing it belongs to, Moe's one line on what
 * changed (it becomes Moe's reply when the change resolves a comment), and the version saved before it.
 */
export type SimpleSlideMark = {
  filingId: string;
  line: string;
  beforeVersion: number;
};

export type SimpleSlide = {
  /**
   * The slide's id. Deck v2: stable ("s_8f2c01ab"), never renumbered when slides move. A v1 deck's ids are positions
   * ("p1" for the cover, "p2" …).
   */
  id: string;
  /** The page's HTML (the house frame around the body); shown only inside a sandboxed frame with the deck's css. */
  html: string;
  /**
   * The deck stylesheet's embedded faces this page draws in (faceKey: "Geist|normal|400"), worked out when it was
   * drawn (API faces.ts), so its frame embeds those and no others (slideCss). Absent: every face (a page drawn before).
   */
  faces?: string[];
  /** The figure refs the page shows ("A2:n7"). */
  refs: string[];
  /** The ids of the charts code drew on it. */
  charts: string[];
  /** Deck v2, every page but the cover: its written form. */
  env?: SimpleEnvelope;
  /** Deck v2, every page but the cover: the outline row it was written for. */
  row?: SimpleSlideRow;
  /** Deck v2, the cover only: its written form. */
  cover?: SimpleCoverForm;
  /** Who changed it last, when anyone did after it was made. */
  by?: "moe" | "hand";
  /** A change of Moe's waiting for Keep or Undo (phase 2). */
  mark?: SimpleSlideMark;
  /**
   * Figures the analyst typed by hand and kept (founder, 17 Nov), as typed ("40%"). The editor marks each "typed by
   * hand, no source"; the mark is never the client's (a share copy leaves it out), and Moe is told of them.
   */
  typed?: string[];
  /**
   * Deck v2, the deck's last slide when it has one (G1, 18 Nov): "sources", every source the deck's slides cite, drawn
   * by code each time the deck is drawn. It has no written form, stays last, and is never moved, removed, copied or
   * edited. A list one page cannot hold goes on over more Sources pages, all last. Appendix pages: the deck's count
   * and its page marks leave them out.
   */
  end?: "sources";
  /**
   * Hidden by hand (deck v2, a page only: never the cover or a Sources page): the slide stays in the editor, dimmed,
   * and keeps its written form, but the deck as shown leaves it out. Present, the PDF, the PPTX and a share link skip
   * it, and the page marks, the cover's counts and the Sources list are drawn without it (deck.ts rebuildDeck), so the
   * deck shown reads whole. Unhiding puts it back as it was.
   */
  hidden?: true;
  /**
   * Parts of the page moved or resized by hand (3.5.13), deck v2 pages only. Code draws them (deck.ts framedPage): each
   * part's shift and width go on its own element as a style code writes, never the caller's HTML. Dropped when the page
   * is drawn into other parts than it had when they were placed (a page written again).
   */
  place?: SimplePlace;
};

/**
 * One part of a page placed by hand (3.5.13), in the page's own pixels (1280 × 720): its shift from where the page lays
 * it out (`dx`, `dy`) and, when resized, the width it is drawn at (`w`). Its words and figures are the page's as ever.
 */
export type SimplePartPlace = { dx: number; dy: number; w?: number };

/**
 * A page's parts placed by hand: `parts` by part key (the title "t", a body block "b1" …; deck.ts withPartKeys), and
 * `sig`, the page's parts as drawn when they were placed (deck.ts partSig), so placements never land on another block.
 */
export type SimplePlace = { sig: string; parts: Record<string, SimplePartPlace> };

/** A part a hand placement may name: the title, or a top-level body block. */
export const SIMPLE_PART_KEY = /^(?:t|b[1-9][0-9]?)$/;

/** The bounds of a hand placement: how far a part may be shifted (any way), and the narrowest and widest it is drawn. */
export const SIMPLE_PLACE_BOUNDS = { shiftX: 1280, shiftY: 720, minW: 80, maxW: 1280 } as const;

/** A part's placement read from anything, or null when it is not one (out of bounds, not finite). */
export function readPartPlace(v: unknown): SimplePartPlace | null {
  const p = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  if (!p) return null;
  const B = SIMPLE_PLACE_BOUNDS;
  const n = (x: unknown, lo: number, hi: number) =>
    typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi;
  if (!n(p.dx, -B.shiftX, B.shiftX) || !n(p.dy, -B.shiftY, B.shiftY)) return null;
  if (p.w !== undefined && !n(p.w, B.minW, B.maxW)) return null;
  const r = (x: number) => Math.round(x);
  return {
    dx: r(p.dx as number),
    dy: r(p.dy as number),
    ...(p.w !== undefined ? { w: r(p.w as number) } : {}),
  };
}

/** A page's stored placements, or undefined when there are none (or they are not placements). */
function readPlace(v: unknown): SimplePlace | undefined {
  const p = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  if (!p || typeof p.sig !== "string" || p.sig.length > 2_000) return undefined;
  const raw = p.parts && typeof p.parts === "object" ? (p.parts as Record<string, unknown>) : {};
  const parts: Record<string, SimplePartPlace> = {};
  for (const [key, val] of Object.entries(raw)) {
    const got = SIMPLE_PART_KEY.test(key) ? readPartPlace(val) : null;
    if (got) parts[key] = got;
  }
  return Object.keys(parts).length ? { sig: p.sig, parts } : undefined;
}

/**
 * One row of a deck's plan (step B): what one outline row's slide is for, as the planning call wrote it and code checked
 * it (one row per outline row, every ref a figure of the row's own facts, every example a Bench example's name).
 */
export type SimplePlanRow = {
  /** The slide's job in the argument ("Show the gap is closing"). */
  job: string;
  /** Its claim: the draft action title, figures as tokens. */
  claim: string;
  /** The figure refs it will use ("A2:n7"). */
  refs: string[];
  /** The example slide it adapts (a Bench example's name, "example-kpi-band"). */
  example: string;
  /** Its exhibit, in words ("Column chart of utilisation, 2021-2024, 2024 in focus"). */
  exhibit: string;
  /**
   * G2: the deck type's section it serves (a slides:section id), its pieces (a main piece and its companions, slides:piece
   * ids) and its layout. The planner writes them when its deck type shows it the sections; else code takes them from the
   * example the row adapts. Absent on a deck made before G2.
   */
  section?: string;
  pieces?: { main: string; companions: string[] };
  layout?: string;
  /**
   * The picture the slide asks Moe to draw, in one line ("A wind farm at dusk, flat illustration"), when the deck may
   * have pictures and the row's example has a picture slot. Absent: no picture.
   */
  picture?: string;
  /**
   * Wave 1: the slide's type, one of the 12 (SLIDE_TYPES): the planner's, or code's where code makes the page (a long
   * deck's opener and summary, a slide added by hand). Every row made since carries one; absent on a deck made before.
   */
  type?: SlideType;
  /** Wave 1: the chart kind its exhibit draws, as the planner named it; absent: no chart. The writer is held to it. */
  chart?: SimpleslidesChartKind;
};

/** The deck's plan as the job makes it: rows by position (page 2 is rows[0]). A v1 deck stores it so. */
export type SimplePlan = {
  v: 1;
  /** One row per outline row, in order (page 2 is rows[0]). */
  rows: SimplePlanRow[];
  /** The cover's one sentence as the planner wrote it (tokens for figures), when it wrote one. */
  cover?: string;
  /** The cover's picture Moe is asked to draw, in one line, when the planner asked for one. */
  coverPicture?: string;
};

/** A v2 deck's stored plan: each row under its slide's id, so it follows the slide wherever it moves. */
export type SimpleDeckPlan = {
  v: 2;
  rows: Record<string, SimplePlanRow>;
  cover?: string;
};

export type SimpleDeck = {
  kind: "simpleslides";
  /**
   * 1: pages as HTML only (made before editing; read only). 2: each page also keeps its written form, slides have
   * stable ids, and the material is kept frozen beside the deck (`kit`), so code can draw any page again.
   */
  v: 1 | 2;
  /** The look its frame is drawn in ("classic"). */
  theme: string;
  title: string;
  /** The house frame's stylesheet, from the theme: one for every page. */
  css: string;
  slides: SimpleSlide[];
  /** The plan the pages were written from (absent on a deck made before step B). v1: by position; v2: by slide id. */
  plan?: SimplePlan | SimpleDeckPlan;
  /**
   * Deck v2: the material the deck was made from, frozen: a stored object beside the deck named by the SHA-256 of its
   * bytes (the facts' input, the look and the reader). Every version of the deck points at it; none copies it.
   */
  kit?: { sha: string };
  /** Deck v2: the pictures its pages place, by id (metadata only; the bytes are stored once beside the kit). */
  pictures?: Record<string, SimplePicture>;
  /**
   * Deck v2: each source's number, deck-wide: its key (the API's assemble.ts SourceRef.key: a URL, else a title) at its
   * number's place (source 1 first). The foot, the superscripts, the Sources page and the .pptx notes all read these
   * numbers. A redraw keeps them (a new source takes the next number), so a change to one slide never renumbers another;
   * a deck without them (made before) is numbered in order of first citation at its next redraw.
   */
  sources?: string[];
};

/** The most source numbers a deck keeps. */
const MAX_DECK_SOURCES = 2_000;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const planRow = (r: Record<string, unknown>): SimplePlanRow => ({
  job: str(r.job),
  claim: str(r.claim),
  refs: strs(r.refs),
  example: str(r.example),
  exhibit: str(r.exhibit),
  // G2: the row's section, pieces and layout, when the plan has them.
  ...(str(r.section) ? { section: str(r.section) } : {}),
  ...(obj(r.pieces) && str(obj(r.pieces)!.main)
    ? { pieces: { main: str(obj(r.pieces)!.main), companions: strs(obj(r.pieces)!.companions) } }
    : {}),
  ...(str(r.layout) ? { layout: str(r.layout) } : {}),
  ...(str(r.picture) ? { picture: str(r.picture).slice(0, 300) } : {}),
  ...(isSlideType(r.type) ? { type: r.type } : {}),
  ...(isSimpleslidesChart(r.chart) ? { chart: r.chart } : {}),
});

/** A stored plan, or undefined when the value is not one (a deck from before plans, or a broken field). */
function readPlan(v: unknown, deckV: 1 | 2): SimplePlan | SimpleDeckPlan | undefined {
  const p = obj(v);
  if (!p) return undefined;
  const cover = {
    ...(typeof p.cover === "string" && p.cover ? { cover: p.cover } : {}),
    ...(typeof p.coverPicture === "string" && p.coverPicture
      ? { coverPicture: p.coverPicture.slice(0, 300) }
      : {}),
  };
  if (deckV === 2) {
    const rows = obj(p.rows);
    if (!rows) return undefined;
    const out: Record<string, SimplePlanRow> = {};
    for (const [id, r] of Object.entries(rows)) {
      const o = obj(r);
      if (o) out[id] = planRow(o);
    }
    return { v: 2, rows: out, ...cover };
  }
  if (!Array.isArray(p.rows)) return undefined;
  const rows = p.rows.map(obj).filter((r): r is Record<string, unknown> => !!r);
  return { v: 1, rows: rows.map(planRow), ...cover };
}

/** Wave 1: the type of a slide added by hand (a title and one text box, no plan row): code's, never a model's. */
export const HAND_SLIDE_TYPE: SlideType = "statement";

/**
 * Wave 1: a slide's type. Code's for the pages code makes (the cover, the Sources pages); a page's plan row's otherwise
 * (the planner's, or code's for a long deck's opener and summary); a deck v2 page with no plan row was added by hand.
 * Undefined: a page planned before types (its row names none), or a v1 page with no plan row.
 */
export function slideTypeOf(
  deck: Pick<SimpleDeck, "slides" | "plan">,
  slide: Pick<SimpleSlide, "id" | "end">
): SlideType | undefined {
  if (slide.end === "sources") return "sources";
  const at = deck.slides.findIndex((s) => s.id === slide.id);
  if (at === 0) return "cover";
  const plan = deck.plan;
  if (plan?.v === 2) return plan.rows[slide.id] ? plan.rows[slide.id]!.type : HAND_SLIDE_TYPE;
  return at > 0 ? plan?.rows[at - 1]?.type : undefined;
}

/** A page's written form, or undefined when the value is not one. */
function readEnvelope(v: unknown): SimpleEnvelope | undefined {
  const e = obj(v);
  if (!e || typeof e.title !== "string" || typeof e.html !== "string") return undefined;
  return {
    ...(typeof e.label === "string" ? { label: e.label } : {}),
    title: e.title,
    html: e.html,
    ...(Array.isArray(e.charts) ? { charts: e.charts } : {}),
    ...(Array.isArray(e.facts) ? { facts: e.facts } : {}),
    ...(e.ground !== undefined ? { ground: e.ground } : {}),
  };
}

function readRow(v: unknown): SimpleSlideRow | undefined {
  const r = obj(v);
  if (!r || typeof r.title !== "string") return undefined;
  return {
    title: r.title,
    settled: typeof r.settled === "string" ? r.settled : r.title,
    sources: strs(r.sources),
    ...(typeof r.message === "string" && r.message ? { message: r.message } : {}),
  };
}

function readCover(v: unknown): SimpleCoverForm | undefined {
  const c = obj(v);
  if (!c) return undefined;
  return {
    sentence: typeof c.sentence === "string" ? c.sentence : null,
    date: str(c.date),
    ...(typeof c.picture === "string" && SIMPLE_PICTURE_ID.test(c.picture)
      ? { picture: c.picture }
      : {}),
  };
}

function readMark(v: unknown): SimpleSlideMark | undefined {
  const m = obj(v);
  if (!m || typeof m.filingId !== "string" || !Number.isInteger(m.beforeVersion)) return undefined;
  return { filingId: m.filingId, line: str(m.line), beforeVersion: m.beforeVersion as number };
}

/** A kit's name: the SHA-256 of its bytes, in hex. Anything else is no kit (a storage path is built from it). */
const KIT_SHA = /^[0-9a-f]{64}$/;

/**
 * A stored deck, or null when the bytes are not one. A v1 deck reads as it always did (and keeps no field of v2's); a
 * v2 deck keeps each slide's written form, its row or cover, its marks, and the kit's name.
 */
export function readSimpleDeck(json: unknown): SimpleDeck | null {
  const d = obj(json);
  if (!d || d.kind !== "simpleslides" || typeof d.css !== "string" || !Array.isArray(d.slides))
    return null;
  const v: 1 | 2 = d.v === 2 ? 2 : 1;
  const plan = readPlan(d.plan, v);
  const kit = obj(d.kit);
  const pictures = v === 2 ? readPictures(d.pictures) : undefined;
  const slides = d.slides
    .map(obj)
    .filter(
      (s): s is Record<string, unknown> =>
        !!s && typeof s.id === "string" && typeof s.html === "string"
    );
  return {
    kind: "simpleslides",
    v,
    theme: typeof d.theme === "string" ? d.theme : "classic",
    title: typeof d.title === "string" ? d.title : "",
    css: d.css,
    slides: slides.map((s): SimpleSlide => {
      const base: SimpleSlide = {
        id: s.id as string,
        html: s.html as string,
        refs: strs(s.refs),
        charts: strs(s.charts),
      };
      // The page's faces, last (as the API draws them: faces.ts withFaces).
      const faces = Array.isArray(s.faces) ? { faces: strs(s.faces) } : {};
      if (v === 1) return { ...base, ...faces };
      const env = readEnvelope(s.env);
      const row = readRow(s.row);
      const cover = readCover(s.cover);
      const mark = readMark(s.mark);
      const typed = strs(s.typed);
      const place = env ? readPlace(s.place) : undefined;
      return {
        ...base,
        ...(env ? { env } : {}),
        ...(row ? { row } : {}),
        ...(cover ? { cover } : {}),
        ...(s.by === "moe" || s.by === "hand" ? { by: s.by } : {}),
        ...(mark ? { mark } : {}),
        ...(typed.length ? { typed } : {}),
        ...(s.end === "sources" ? { end: "sources" as const } : {}),
        ...(s.hidden === true ? { hidden: true as const } : {}),
        ...(place ? { place } : {}),
        ...faces,
      };
    }),
    ...(plan ? { plan } : {}),
    ...(v === 2 && kit && typeof kit.sha === "string" && KIT_SHA.test(kit.sha)
      ? { kit: { sha: kit.sha } }
      : {}),
    ...(pictures ? { pictures } : {}),
    ...(v === 2 && deckSources(d.sources).length ? { sources: deckSources(d.sources) } : {}),
  };
}

/** A deck's stored source numbers: keys once each, in order, no empty one. */
const deckSources = (v: unknown): string[] =>
  [...new Set(strs(v).filter(Boolean))].slice(0, MAX_DECK_SOURCES);

/** A v2 deck's pages: every slide after the cover but the Sources slide code draws last. */
export const simpleDeckPages = (deck: Pick<SimpleDeck, "slides">): SimpleSlide[] =>
  deck.slides.slice(1).filter((s) => !s.end);

/**
 * The deck as it is shown to anyone but its editor (Present, the PDF, the PPTX, a share link): every slide but the
 * ones hidden by hand. The rest are drawn exactly as they are stored: rebuildDeck numbers, counts and lists sources
 * without the hidden slides, so leaving them out changes no other page.
 */
export function shownDeck<D extends Pick<SimpleDeck, "slides">>(deck: D): D {
  return deck.slides.some((s) => s.hidden)
    ? { ...deck, slides: deck.slides.filter((s) => !s.hidden) }
    : deck;
}

/**
 * Whether a deck can be changed after it was made: a v2 deck with its kit named, its first slide the cover (with its
 * written form), every page with its written form and row, and its Sources pages, when it has them, last. A deck made
 * before editing (v1) is read only.
 */
export function simpleDeckEditable(deck: SimpleDeck): boolean {
  if (deck.v !== 2 || !deck.kit || !deck.slides.length) return false;
  const cover = deck.slides[0]!;
  const pages = simpleDeckPages(deck);
  const ends = deck.slides.filter((s) => s.end);
  return (
    !!cover.cover &&
    pages.length > 0 &&
    pages.every((s) => !!s.env && !!s.row) &&
    ends.every(
      (s, k) => s.end === "sources" && deck.slides[deck.slides.length - ends.length + k] === s
    )
  );
}

/**
 * One run of a slide's words typed by hand (editing, phase 1): its place among the page's runs (the title's, then the
 * body's, in reading order, never inside a chart), and the words between its figures as drawn (`was`) and as typed
 * (`now`). Figures are code's and never sent; the server puts the words back into the slide's written form.
 */
export type SimpleSlidesWordsPiece = { k: number; was: string[]; now: string[] };

/**
 * PATCH /documents/:id/simpleslides: one change by stable id. Code-only changes to the slides' order or count, or
 * words typed by hand on one slide (`version` required: a save over a deck changed since is refused).
 */
export type SimpleSlidesOp =
  | { op: "move"; slide: string; to: number; version?: number }
  | { op: "delete"; slide: string; version?: number }
  | { op: "duplicate"; slide: string; version?: number }
  /** A blank slide (a title and one text box, the Bench's words) right after `slide`, the cover too. */
  | { op: "add"; slide: string; version?: number }
  | { op: "words"; slide: string; pieces: SimpleSlidesWordsPiece[]; version: number }
  | {
      op: "picture";
      slide: string;
      /** The slot changed: a picture id the slide places (Replace or Remove). Absent: a new picture (Add). */
      slot?: string;
      /**
       * Where the picture comes from: one just uploaded (the workspace's image upload, POST
       * /workspaces/:ws/images/upload) or an image file of the workspace (a logo). null: Remove the slot's picture.
       */
      from: SimplePictureSource | null;
      version: number;
    };

/** Where a picture placed by hand comes from: an uploaded image's id, or an image document of the workspace. */
export type SimplePictureSource = { image: string } | { document: string };

/**
 * PATCH /documents/:id/simpleslides (3.5.13): one figure on a slide swapped by hand for another sourced figure. `from`
 * is the figure picked (its ref, as the drawn page's `data-fig` names it) and `nth` its place among that figure's
 * appearances on the slide (title, then body; the cover's sentence); `to` a ref from the slide's choices (GET
 * /documents/:id/simpleslides/figure-choices). Code only, saved as a version.
 */
export type SimpleSlidesFigureOp = {
  op: "figure";
  slide: string;
  from: string;
  nth: number;
  to: string;
  version: number;
};

/** One sourced figure a slide's figure may be swapped for (3.5.13). */
export type SimpleSlidesFigureChoice = {
  ref: string;
  /** As its source wrote it. */
  written: string;
  /** What it is, in the source's words. */
  what: string;
  period: string | null;
  /** The source the slide's foot names for it. */
  source: string;
  /** Of the same kind (unit and scale) as the figure picked. */
  same: boolean;
};

/** GET /documents/:id/simpleslides/figure-choices?slide=…&ref=…: the sourced figures that figure may be swapped for. */
export type SimpleSlidesFigureChoicesRead = {
  slide: string;
  ref: string;
  choices: SimpleSlidesFigureChoice[];
};

/** PATCH /documents/:id/simpleslides: a page hidden (`hidden: true`) or shown again (3.5.12). */
export type SimpleSlidesHideOp = { op: "hide"; slide: string; hidden: boolean; version?: number };

/**
 * PATCH /documents/:id/simpleslides: one part of a page moved or resized by hand (3.5.13), in the page's own pixels:
 * its shift from where the page lays it out and, when resized, its width. `place: null` puts it back where the page
 * lays it. Saved as a version, like any change; its words and figures are unchanged.
 */
export type SimpleSlidesPlaceOp = {
  op: "place";
  slide: string;
  part: string;
  place: SimplePartPlace | null;
  version: number;
};

/** PATCH /documents/:id/simpleslides: the deck drawn in another look (3.5.12); its words and figures stay. */
export type SimpleSlidesLookOp = { op: "look"; look: string; version?: number };

/**
 * GET /documents/simpleslides/looks (looks engine): every look a deck can be switched to, the default first, as
 * LookSummary rows (moe/slides-bench.ts): id, name, when, tags, swatches. Before the engine the reply was `{ looks }`,
 * each row only an id and a name; the web reads either.
 */
export type SimpleSlidesLooks = { looks: { id: string; name: string }[] };

/** What PATCH /documents/:id/simpleslides and a restore answer: the new version, and the line saying what was done. */
export type SimpleSlidesChangeReply = {
  /** documents.version now: what the next change sends as `version`. */
  version: number;
  /**
   * The file_versions row written for it; null for words typed by hand, which rewrite the working copy only: their
   * version is cut once per editing spell (10 minutes idle, leaving the editor, or check-in).
   */
  n: number | null;
  line: string;
  /** PATCH only: the slide changed (a copy's own id for a duplicate), and the deck as stored. */
  slide?: string;
  deck?: SimpleDeck;
  /** Words only: the figures typed by hand in this change (kept, marked in the editor only). */
  typed?: string[];
  /** Words only: the slide is drawn smaller to hold its words (nothing is cut). */
  long?: boolean;
};

/** GET /documents/:id/simpleslides: the deck as stored, and the version a change sends back. */
export type SimpleSlidesRead = {
  version: number;
  deck: SimpleDeck;
  max?: number;
  /** Pictures may be added by hand now (the Bench's setting:slides.pictures.enabled). */
  pictures?: boolean;
};

/** GET /documents/simpleslides/lines: copy:slides.CHANGE_LINES as the Bench has it. */
export type SimpleSlidesLines = Record<SlidesChangeLineId, string>;

/** One row of GET /documents/:id/file/versions (newest first). */
export type FileVersionRow = {
  n: number;
  reason: "save" | "checkin" | "released" | "expired" | "edit" | "restore" | "moe" | "undo";
  /** The analyst's words on a check-in, or code's line for a change. */
  note: string | null;
  createdAt: string;
  by: { id: string; name: string | null } | null;
  sizeBytes: number;
  /** The version the file is at now. */
  current: boolean;
};

/* ── The faces one page embeds (lighter frames) ─────────────────── */

/** An embedded face's key: its family, style and weight as its @font-face rule names them ("Geist|normal|400"). */
const faceKey = (family: string, style: string, weight: number): string =>
  `${family}|${style}|${weight}`;

/** An @font-face rule of a deck's stylesheet, read: its family, style and weight, and its key (null: not read). */
export type FaceRule = {
  text: string;
  family: string;
  style: string;
  weight: number | null;
  key: string | null;
};

const FACE_RULE = /@font-face\{[^}]*\}/g;

/** One @font-face rule, read. A weight range or anything else not one plain weight has no key. */
function faceRuleOf(text: string): FaceRule {
  const family = /font-family:\s*(["']?)([^;"'}]+)/.exec(text)?.[2]?.trim() ?? "";
  const style = /font-style:\s*([a-z]+)/.exec(text)?.[1] ?? "normal";
  const w = (/font-weight:\s*([^;}]+)/.exec(text)?.[1] ?? "400").trim();
  const weight = /^\d+$/.test(w) ? Number(w) : w === "normal" ? 400 : w === "bold" ? 700 : null;
  return {
    text,
    family,
    style,
    weight,
    key: family && weight !== null ? faceKey(family, style, weight) : null,
  };
}

/** The @font-face rules a stylesheet embeds, in order. */
export function fontFaceRules(css: string): FaceRule[] {
  return [...css.matchAll(FACE_RULE)].map(([text]) => faceRuleOf(text));
}

const slideCssMemo = new Map<string, { css: string; out: string }>();

/**
 * A deck's stylesheet as one page's frame embeds it: of its @font-face rules, the ones the page draws in (`faces`)
 * and no others; every other rule as it is. No `faces`: the whole stylesheet. A rule whose key can't be read stays.
 * It only ever leaves faces out that the page never draws in, so the browser picks the same face for every glyph.
 */
export function slideCss(css: string, faces: readonly string[] | undefined): string {
  if (!faces) return css;
  const memo = `${css.length}|${faces.join(",")}`;
  const hit = slideCssMemo.get(memo);
  if (hit && hit.css === css) return hit.out;
  const keep = new Set(faces);
  const out = css.replace(FACE_RULE, (rule) => {
    const key = faceRuleOf(rule).key;
    return key === null || keep.has(key) ? rule : "";
  });
  if (slideCssMemo.size >= 64) slideCssMemo.clear();
  slideCssMemo.set(memo, { css, out });
  return out;
}

/**
 * The document a page is shown as inside its frame: a CSP that allows no script, no network and no form (the frame is
 * also sandboxed with no permissions), the deck's stylesheet, then the page, its picture slots filled from the deck's
 * pictures (data: URIs only: the CSP's `img-src data:` is unchanged, so a picture never makes the frame reach out).
 */
export function simpleSlideDoc(
  deck: Pick<SimpleDeck, "css"> & Partial<Pick<SimpleDeck, "pictures">>,
  slide: Pick<SimpleSlide, "html"> & Partial<Pick<SimpleSlide, "faces">>
): string {
  const csp =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";
  // The stylesheet is the server's own and uses no "<": every one goes, so nothing can close the <style> early. Only
  // the faces the page draws in are embedded (slideCss).
  const css = slideCss(deck.css, slide.faces).replace(/</g, "");
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>${css}</style></head><body>${fillPictures(slide.html, deck.pictures)}</body></html>`;
}

/**
 * copy:slides.CHANGE_LINES: every word the analyst reads when a deck is changed after it was made, by code or by hand:
 * the refusals, the lines code writes for a change, and the editor's own words (its buttons, the thumbnail menu, the
 * Versions list). The API serves the Bench's version (GET /documents/simpleslides/lines); the web starts from these.
 * Code fills the placeholders and writes no words of its own.
 */
export const SLIDES_CHANGE_LINES_DEFAULT = {
  before_editing: "This deck was made before editing; make a new one to edit it.",
  no_kit:
    "This deck's material could not be found, so it can't be changed here. It can still be read.",
  cover: "The cover stays first: it can't be moved, removed or copied.",
  sources_slide:
    "The Sources slide lists what the deck's slides cite, so it stays last and changes with them: it can't be moved, removed, copied or typed on.",
  last_slide: "A deck keeps at least one slide after its cover.",
  too_many: "A deck holds at most {{max}} slides.",
  not_found: "That slide is no longer in the deck.",
  bad_place: "A slide can go anywhere from place 2 to place {{n}}.",
  stale:
    "The deck has changed since you opened it. Open it again to see the latest, then try once more.",
  no_version: "That version can't be found.",
  moved: "Slide {{n}} moved.",
  deleted: "Slide {{n}} removed.",
  duplicated: "Slide {{n}} copied.",
  added: "Slide {{n}} added.",
  // A slide added by hand: the words it starts with, typed over in the words editor.
  new_title: "New slide",
  new_body: "Type here.",
  restored: "Version {{n}} restored.",
  /** 3.5.12/3.5.13: Undo (the editor's, or on Moe's change card): the deck back as it was, the change kept. */
  undone: "Undone: the deck is back as it was in version {{n}}. The change is kept in Versions.",
  /** The change card's Put it back: the change's own version again. */
  redone: "The change is back, as version {{n}} had it.",
  undo: "Undo",
  undo_title: "Undo the last change (the deck goes back a version; nothing is lost)",
  redo: "Put the change back",
  nothing_to_undo: "There is no earlier version to go back to.",
  undo_stale:
    "The deck has changed since then, so it isn't undone here: open the deck's Versions to go back to any version.",
  undo_failed: "Couldn't undo it. Try again.",
  // Words typed by hand (phase 1).
  edited: "Edited by hand.",
  words_tags: "Words only: < and > can't be typed on a slide.",
  words_empty: "A line can't be left empty here. Ask Moe to remove it.",
  cover_figure:
    "A figure can't be typed into the cover's sentence: its figures come from the sources. Ask Moe to change it.",
  words_unmatched:
    "That change couldn't be placed on the slide, so it wasn't saved. Open the deck again and type it once more, or ask Moe to change it.",
  edit: "Edit",
  done: "Done",
  editing_hint: "Editing words. Figures and charts are locked. Saves as you pause.",
  saving: "Saving…",
  saved: "Saved",
  save_failed: "Not saved yet. Your words are still here.",
  try_again: "Try again",
  // A line Moe's polish cut while words were typed into it: the words, so they can be copied (review-1379-r2 N1).
  typed_words: "Your words: {{words}}",
  open_latest: "Open the latest",
  long: "Long for this slide. It is drawn smaller.",
  typed_mark: "Typed by hand, no source: {{figures}}",
  figure_locked: "Figures come from their sources and are locked. Ask Moe to change one.",
  chart_locked: "Charts are locked. Ask Moe to change this chart.",
  // Editing on the slide (phase 1b).
  editing_on_slide:
    "Click words on the slide to type. Figures and charts are locked. Saves as you pause.",
  edit_as_list: "Edit as a list",
  edit_on_slide: "Edit on the slide",
  edit_words: "Edit words: {{words}}",
  figure_ask: "Ask Moe to change figures",
  // A figure swapped by hand for another sourced figure (3.5.13): never typed, so every number keeps its source.
  figure_pick: "Pick another sourced figure",
  figure_hint: "Ask Moe to change figures, or pick another sourced figure",
  figure_picker: "Figures from this slide's sources",
  figure_picker_for: "Instead of {{fig}}",
  figure_loading: "Finding figures…",
  figure_failed: "Couldn't load the figures. Try again.",
  figure_none:
    "No other figure in this slide's sources. Ask Moe to change it, or to bring in another source.",
  figure_close: "Close",
  figure_changed: "Slide {{n}}: figure changed to {{fig}} ({{source}}).",
  figure_unsourced:
    "Only a figure from this slide's sources can go there, so every number keeps its source. Ask Moe to bring in another source.",
  figure_gone: "That figure is no longer on the slide. Open the deck again to see the latest.",
  figure_same: "That figure is already there.",
  figure_worked:
    "This figure is worked out from others, so it can't be swapped by hand. Ask Moe to change it.",
  figure_unmatched:
    "That figure can't go there: the slide would fail its checks with it. Pick another, or ask Moe.",
  // 3.5.12: select a slide, or something on it, and ask Moe (the bar under the deck, the thumbnail menu).
  ask_moe: "Ask Moe",
  ask_moe_slide: "Ask Moe about slide {{n}}",
  // Pictures (23 Nov).
  add_picture: "Add picture",
  replace_picture: "Replace picture",
  remove_picture: "Remove picture",
  picture_upload: "Upload a picture",
  picture_from_files: "From your files",
  picture_files_empty: "No pictures in this workspace's files yet.",
  picture_hint: "PNG, JPG or WebP, up to 10 MB. Pictures you add cost nothing.",
  picture_added: "Picture added to slide {{n}}.",
  picture_replaced: "Picture replaced on slide {{n}}.",
  picture_removed: "Picture removed from slide {{n}}.",
  picture_bad: "That file can't be used as a picture. Use a PNG, JPG or WebP of up to 10 MB.",
  picture_missing: "That picture can no longer be found.",
  picture_slot: "That picture is no longer on the slide.",
  picture_full: "A deck holds at most {{n}} pictures.",
  picture_working: "Adding the picture…",
  picture_off: "Pictures can't be added to this deck.",
  // The thumbnail menu.
  slide_menu: "Slide {{n}}: more",
  duplicate: "Duplicate",
  add_after: "Add slide after",
  add_slide: "Add slide",
  move_up: "Move up",
  move_down: "Move down",
  delete: "Delete…",
  delete_title: "Delete slide {{n}}?",
  delete_body: "You can bring it back from Versions.",
  delete_confirm: "Delete slide",
  // Versions.
  versions: "Versions",
  versions_empty: "No versions yet. One is saved with every change.",
  versions_failed: "Couldn't load the versions.",
  preview: "Preview",
  restore: "Restore",
  restore_title: "Restore version {{n}}?",
  restore_body:
    "The deck goes back to version {{n}}. What it holds now stays in this list, so nothing is erased.",
  restore_foot: "Restoring saves a new version; nothing is erased.",
  previewing: "Version {{n}}, read only.",
  back_to_latest: "Back to the latest",
  // Present: the deck full screen.
  present: "Present",
  presenting: "Presenting",
  end_presenting: "End presenting",
  // A figure clicked on a slide (the deck, Present, a share link): the passage it comes from.
  figure_open: "{{figure}}: see where it comes from",
  figure_from: "Where this figure comes from",
  figure_period: "Period: {{period}}",
  figure_no_passage: "No passage is kept for this figure.",
  figure_withheld:
    "It comes from the sender's own material, which a link doesn't show. Its source is named below.",
  figure_no_source: "Worked out from the document the deck was made from.",
  current: "Current",
  by: "{{what}} by {{name}}",
  /** Moe's version, made or changed in the analyst's turn: "Made by Moe for Joshua Soans". */
  for: "{{what}} for {{name}}",
  v_save: "Saved",
  v_edit: "Edited",
  v_checkin: "Checked in",
  v_released: "Released",
  v_expired: "Check-out ran out",
  v_restore: "Restored",
  v_moe: "Changed by Moe",
  /** A file Moe made, its first version (a "moe" version numbered 1). */
  v_made: "Made by Moe",
  v_undo: "Undone",
  // Hide a slide (3.5.12): it stays here, dimmed; Present, the downloads and a share link skip it.
  hide: "Hide slide",
  unhide: "Show slide",
  hidden_line: "Slide {{n}} hidden. Present, downloads and share links skip it.",
  shown_line: "Slide {{n}} shown again.",
  hidden_mark: "Hidden: skipped in Present, downloads and share links",
  last_shown: "A deck shows at least one slide after its cover.",
  // Move and resize on a slide (3.5.13): the part's handles, the version's lines and the refusals.
  arrange: "Move and resize",
  arrange_done: "Done arranging",
  arrange_hint:
    "Drag a part to move it, or its corner to resize it. It snaps to the grid, the margins and the other parts; hold Alt to place it freely. Arrow keys nudge it.",
  arrange_part: "Move or resize: {{part}}",
  arrange_title: "the title",
  arrange_block: "block {{n}}",
  arrange_reset: "Put back",
  arrange_saving: "Placing…",
  placed_line: "Slide {{n}}: a part moved.",
  resized_line: "Slide {{n}}: a part resized.",
  place_reset_line: "Slide {{n}}: a part put back where the slide lays it.",
  place_part: "That part is no longer on the slide.",
  // The deck's look (3.5.12): the same words and figures, drawn in another look.
  look: "Style",
  look_menu: "The deck's style",
  look_changed: "Style changed to {{look}}. Words and figures are unchanged.",
  look_unknown: "That style isn't available.",
  look_same: "The deck is already in that style.",
  look_classic: "Classic",
  // Looks (S5): the look picker on the offer card, the editor, the file card and the workspace menu.
  look_change: "Change",
  look_change_deck: "Change style",
  look_more: "More styles…",
  // Looks S7: the Style menu's way to the gallery's "Use my template" (help: Your own template).
  look_template: "Use my template…",
  look_gallery_title: "Choose a style",
  // Looks S7: the gallery's heading over the workspace's own looks (read from its templates), and over the rest.
  look_your_templates: "Your templates",
  look_other_looks: "Other styles",
  look_gallery_body:
    "The words and figures stay the same. A style changes how the slides are drawn.",
  look_search: "Search styles",
  look_all: "All",
  look_current: "Current",
  look_moe_pick: "Moe's pick",
  look_draft: "Draft",
  look_none: "No style matches that.",
  look_show_more: "Show {{n}} more",
  // W1-E: each Style's card shows it on three sample slides; pressing them shows the slides larger (help: Styles).
  look_see_larger: "See {{name}} larger",
  look_see_larger_key: "Press V on a style to see its slides larger.",
  look_picture: "{{name}}, sample slide {{n}}",
  look_back: "Back to styles",
  look_use_style: "Use this style",
  look_suggests: "Moe suggests {{name}}",
  look_use: "Use it",
  look_keeps: "The outline stays as it is. {{name}} changes how the slides are drawn.",
  look_v1: "This deck was made before editing, so its style can't be changed.",
  look_default: "Default style: {{name}}",
  look_default_title: "Default style for new decks",
  look_default_saved: "New decks in this workspace will use {{name}}.",
  look_default_failed: "Couldn't save the default style. Try again.",
  // The look gallery opened from a deck (Style → More styles…): the workspace's default marked on its card, and the
  // deck's look made the default from there (help: Styles). Owners and editors only, as PATCH /workspaces/:id.
  look_workspace_default: "Workspace default",
  look_use_as_default: "Use as workspace default",
  look_use_as_default_body:
    "Make {{name}}, this deck's style, the style new decks in this workspace start in.",
  look_default_owners_editors:
    "Only the workspace's owner and editors can change its default style.",
} as const;

export type SlidesChangeLineId = keyof typeof SLIDES_CHANGE_LINES_DEFAULT;

/** How `slideRuns` reads a tree: the browser's DOM in the editor, htmlparser2's in the API's tests. */
export type SlideRunsReader<N> = {
  kids: (n: N) => readonly N[];
  /** A text node's words; null for anything else. */
  text: (n: N) => string | null;
  /** An element's attribute; null when absent or not an element. */
  attr: (n: N, name: string) => string | null;
  /** An element's class list as written; "" for anything else. */
  cls: (n: N) => string;
  /** An element's tag name, lower case; null for anything else (or when the reader can't tell). */
  tag: (n: N) => string | null;
};

/**
 * Inline emphasis the slide guard lets stand inside a line of words (assemble.ts ALLOWED, INLINE_TAGS less the plain
 * `span`, which a slide styles as its own block often enough: a kicker, a chip). `slideRuns` reads through them, so a
 * title with a bold clause is one run whose words span several text nodes.
 */
export const SLIDE_RUN_INLINE_TAGS: ReadonlySet<string> = new Set([
  "b",
  "strong",
  "em",
  "i",
  "small",
  "sup",
  "sub",
]);

/**
 * One run of a drawn page's words: its place, the words between its figures, each figure as drawn (`figs[i]` sits
 * between `segs[i]` and `segs[i + 1]`), and the element it sits in. `nodes` are the tree's own nodes the run was read
 * from, in reading order: each text node with the stretch of words (`seg`) it belongs to, each figure and the display
 * unit code set beside it with the figure's place (`fig`). The slide renderer measures these (editing on the slide).
 */
export type SlideRun<N> = {
  k: number;
  segs: string[];
  figs: string[];
  parent: N;
  nodes: SlideRunNode<N>[];
};
export type SlideRunNode<N> = { node: N; seg: number; cut?: number } | { node: N; fig: number };

/**
 * Inline spans that are no words (an icon, W2-B; a harvey ball or a disc, W2-C), or code's words the writer never wrote
 * (a "Figure 2" / "Table 1" line's number, W3-B `ss-fig-n`): `slideRuns` passes over them and they never split a run or
 * stand as one, so a hand edit never lands in them. Words on both sides of one keep one space between them, not two
 * (`cut`, below).
 */
export const SLIDE_RUN_SKIP_CLASSES: readonly string[] = [
  "ss-icon",
  "ss-ball",
  "ss-circle",
  "ss-fig-n",
];
const skipped = (cls: string) => SLIDE_RUN_SKIP_CLASSES.some((c) => cls.includes(` ${c} `));

/**
 * A drawn page's words as runs, the way the written form holds them (the API's edit.ts wordsOf: one piece per text node,
 * figures as tokens inside it): the title's runs, then the body's, in reading order, never inside a chart. A run is the
 * words of one element between its child elements, with code's figures (`data-fig`, and a display unit set beside one)
 * as breaks between its stretches of words; a hyphenated word kept whole (`ss-nb`) and inline emphasis
 * (SLIDE_RUN_INLINE_TAGS: `<b>`, `<em>`…) are read through, so one stretch may span several text nodes. `parent` is the
 * element the run sits in, never the emphasis inside it. A run with no words and no figure is not one. `roots` are the title (`h1.ss-title`) and the body (`main.ss-body`).
 * A span that is no words (SLIDE_RUN_SKIP_CLASSES) is passed over; when the words before it end in a space and the
 * text after it starts with spaces, those are left out of the stretch, and its node's `cut` says how many characters
 * (the written and the drawn form alike, so "Road <icon> freight" reads "Road freight" on both).
 */
export function slideRuns<N>(roots: readonly (N | null)[], r: SlideRunsReader<N>): SlideRun<N>[] {
  const out: SlideRun<N>[] = [];
  let run: { segs: string[]; figs: string[]; parent: N; nodes: SlideRunNode<N>[] } | null = null;
  // A figure's source number (`sup.ss-cite`, code's, inside the figure's span) is not the figure's words.
  const textOf = (n: N): string =>
    r.text(n) ??
    r
      .kids(n)
      .filter((k) => !` ${r.cls(k)} `.includes(" ss-cite "))
      .map(textOf)
      .join("");
  const close = () => {
    if (run && (run.figs.length || run.segs.some((s) => s.trim())))
      out.push({ k: out.length, ...run });
    run = null;
  };
  // `at` is the element a run starting here sits in: the parent, or the block around emphasis read through.
  // Set when a span that is no words was just passed over, with words before it ending in a space.
  let pair = false;
  const walk = (parent: N, through = false, at: N = parent) => {
    for (const c of r.kids(parent)) {
      const t = r.text(c);
      const spaced = pair;
      pair = false;
      if (t !== null) {
        run ??= { segs: [""], figs: [], parent: at, nodes: [] };
        const cut = spaced ? /^\s*/.exec(t)![0].length : 0;
        // A node of spaces only, all left out: the words after it still follow the span.
        pair = spaced && cut === t.length;
        run.segs[run.segs.length - 1] += t.slice(cut);
        run.nodes.push({ node: c, seg: run.segs.length - 1, ...(cut ? { cut } : {}) });
        continue;
      }
      if (r.attr(c, "data-chart") !== null) {
        close();
        continue;
      }
      const cls = ` ${r.cls(c)} `;
      if (r.attr(c, "data-fig") !== null) {
        run ??= { segs: [""], figs: [], parent: at, nodes: [] };
        run.figs.push(textOf(c));
        run.nodes.push({ node: c, fig: run.figs.length - 1 });
        run.segs.push("");
        continue;
      }
      // An icon (W2-B) or a drawn shape (W2-C: a harvey ball, a disc) is no words and never splits them: the written
      // form's token and the drawn page's span are passed over alike, so both read the same runs.
      if (skipped(cls)) {
        pair = spaced || !!run?.segs[run.segs.length - 1]!.match(/\s$/);
        continue;
      }
      // A display unit beside a figure is the figure's (code writes it); a word kept whole is read through.
      if (cls.includes(" ss-unit ")) {
        if (run?.figs.length) run.nodes.push({ node: c, fig: run.figs.length - 1 });
        continue;
      }
      const tag = r.tag(c);
      if (cls.includes(" ss-nb ") || (tag !== null && SLIDE_RUN_INLINE_TAGS.has(tag))) {
        pair = spaced;
        walk(c, true, at);
        continue;
      }
      close();
      walk(c);
      close();
      pair = false;
    }
    if (!through) close();
  };
  for (const root of roots) if (root) walk(root);
  return out;
}

/* ── Editing on the slide: each run's place on the drawn page ────────────────────────────────────── */

/** A box on the drawn page, in the page's own pixels (1280 × 720). */
export type SlideRect = { x: number; y: number; w: number; h: number };

/** How a run's words are drawn: what the editor laid over them copies (sizes already include a smaller-drawn body). */
export type SlideRunFont = {
  size: number;
  lineHeight: number;
  align: "left" | "center" | "right" | "justify";
  /** "rgb(…)" / "rgba(…)" as the browser computed it. */
  color: string;
  /** The nearest background behind the words that is not transparent; null when there is none (the page's white). */
  bg: string | null;
  family: string;
  weight: number;
  italic: boolean;
  /** In px. */
  letterSpacing: number;
  transform: "none" | "uppercase" | "lowercase" | "capitalize";
};

/**
 * One run of words where the page draws it (shared slideRuns' run `k`): its stretches of words and figures as read
 * (the editor checks them against its own reading before it lays anything over the page), the whole run's box, each
 * line it takes, each stretch's lines (`segLines[i]` for `segs[i]`; empty for a stretch with no words), and its font.
 */
export type SlideRunBox = {
  k: number;
  title: boolean;
  segs: string[];
  figs: string[];
  box: SlideRect;
  lines: SlideRect[];
  segLines: SlideRect[][];
  font: SlideRunFont;
  /**
   * Each stretch's words drawn in another weight, style or colour than the run's font (a bold clause, an emphasised
   * phrase: SLIDE_RUN_INLINE_TAGS), as `marks[i]` for `segs[i]`, so the editor laid over them draws them so while the
   * words are typed. Absent from a renderer from before marks.
   */
  marks?: SlideRunMark[][];
};

/** A stretch's words from `from` to `to` (characters of its `segs[i]`) drawn in their own weight, style and colour. */
export type SlideRunMark = {
  from: number;
  to: number;
  weight: number;
  italic: boolean;
  color: string;
};

/**
 * A figure where the page draws it (its unit included): run `k`'s figure `i`, its box and each line it takes (a figure
 * can wrap: "USD" at the end of one line, "70" at the start of the next). Locked.
 */
export type SlideFigBox = {
  k: number;
  i: number;
  text: string;
  box: SlideRect;
  lines: SlideRect[];
};

/** Every editable run, figure and chart of one drawn page (POST /measure on the slide renderer). */
export type SlideBoxes = {
  runs: SlideRunBox[];
  figs: SlideFigBox[];
  charts: { box: SlideRect }[];
};

/** GET /documents/:id/simpleslides/boxes?slide=…: the slide's boxes, or null when they can't be measured now. */
export type SimpleSlidesBoxesRead = { slide: string; boxes: SlideBoxes | null };

/* ── Click a figure to see the passage it comes from (3.5.14) ─────────────────────────────── */

/** A source a figure stands for, named exactly as the slide's foot and Sources page name it. */
export type SlideFigureSource = {
  name: string;
  /** A web page's address (http or https) only: never a workspace file's. */
  url?: string;
  publisher?: string;
  year?: string;
};

/**
 * One figure on a deck's page, as its card shows it when it is clicked: its value as the slide prints it, the passage it
 * was read from (its sentence, or its table row and column, in the source's own words), its period and its sources. All
 * worked out by code from the deck's kit (API simpleslides/figure-passages.ts); no model call.
 */
export type SlideFigure = {
  value: string;
  /** The passage, or "" when none is kept (a deck with no kit, a figure worked out from others). */
  passage: string;
  period: string | null;
  sources: SlideFigureSource[];
  /**
   * A share link only: the passage is in the sharer's own material (a file they uploaded, a file or simpledoc of their
   * workspace), which a link never shows (the same line a share copy keeps, simpleslides/share-kit.ts). Only a web
   * page's passage is shown there.
   */
  withheld?: true;
};

/** GET /documents/:id/simpleslides/figures and GET /public/shares/:token/simpleslides/figures: by figure ref. */
export type SimpleSlidesFiguresRead = { figures: Record<string, SlideFigure> };

/**
 * Words that open a reader phrase as a common noun phrase opens ("The board", "Our investors"): never a name. Spoken
 * after the cover's "For", such a word is mid-sentence and takes no capital.
 */
const READER_LEAD_WORDS = new Set(
  "the a an our my your their his her its this that these those all any each every some both".split(
    " "
  )
);

/**
 * The reader the analyst named, as the cover writes it mid-sentence ("For {{reader}}"): an opening article or
 * determiner the analyst typed with a sentence's capital ("The board") is lower-cased ("the board"); every other word
 * keeps the casing it was typed in, so a name stays a name ("Ofgem's pricing team", "CFO", "Board of SSE plc"). Only a
 * word in sentence case is read: an all-capitals one ("THE BOARD") is the analyst's own emphasis and stays.
 */
export function readerPhrase(reader: string): string {
  const t = reader.replace(/\s+/g, " ").trim();
  const m = /^(\p{Lu}\p{Ll}*)(?= )/u.exec(t);
  if (!m || !READER_LEAD_WORDS.has(m[1]!.toLowerCase())) return t;
  return m[1]!.toLowerCase() + t.slice(m[1]!.length);
}

/**
 * POST /documents/:id/simpleslides/pptx-file (Open as PPTX, 24 Nov): the deck converted, one way, into a new .pptx
 * document in its workspace that names the deck it came from. Asked without `fresh`, a PPTX made from this deck before
 * is offered instead (`made: false`, nothing made); with `fresh: true` a new file is always made and the one before
 * is left as it is (it may hold edits of its own).
 */
export type SimpleSlidesPptxFileReply =
  | { made: true; documentId: string; title: string }
  | { made: false; existing: { documentId: string; title: string } };
