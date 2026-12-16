/**
 * simpleslides deck v2 (editing, phase 0): a deck kept as what was written, drawn by code.
 *
 *   kit        the material a deck was made from, frozen once at make time: the facts' input, the look and the reader.
 *              Stored as its own object beside the deck, named by the SHA-256 of its bytes (kitPath); the deck and
 *              every version of it name it (`deck.kit.sha`), none copies it.
 *   rebuild    every page drawn again from its written form (`env`) and its row, with the kit's facts, through the
 *              same guard the maker uses (assemble.ts assemblePage: sanitising, every figure written by code from its
 *              ref, the stray-figure scan, trace and the fact check, charts by code, the fit), then framed with its page
 *              number and the deck's total, and the cover drawn with the deck's counts. No model is called. The maker
 *              stores exactly what this returns, so a stored deck rebuilds to itself (same code, same Bench copy).
 *   ops        move, remove, copy and add a slide by its stable id: code only. The pages are drawn again, so page numbers,
 *              the total and the cover's counts follow.
 *
 * One rule makes a page's HTML independent of where it sits: the facts a page declares hold for the whole deck
 * (facts.declared), and which page's declaration stands is decided in one fixed order (the slides' ids), never the
 * deck's order. A first pass reads every page's declarations in that order; the second draws each page against the
 * whole set. Moving a slide changes its page number and nothing else on any page.
 */
import { createHash, randomBytes } from "node:crypto";
import { Parser } from "htmlparser2";
import {
  pictureIdsIn,
  readerPhrase,
  simpleDeckEditable,
  simpleDeckPages,
  slideTypeOf,
  type SimpleCoverForm,
  type SimpleDeck,
  type SimpleDeckPlan,
  type SimpleEnvelope,
  type SimplePartPlace,
  type SimplePicture,
  type SimplePlace,
  type SimplePlanRow,
  type SimpleSlide,
  type SimpleSlideRow,
} from "@simplesurface/shared";
import { fill } from "../moe-content/store.js";
import { coverKicker } from "../slide-maker/make.js";
import { readFacts, type Facts, type FactsInput } from "../slide-maker/facts.js";
import { lookPalette, paletteOf } from "../slide-maker/theme.js";
import {
  assemblePage,
  coverSubtitle,
  dropSetOf,
  sourceMarkFaults,
  sourcesPages,
  type Assembled,
  type SourceRef,
} from "./assemble.js";
import { coverPage, framePage, houseCss, liftEnd } from "./frame.js";
import { deckContents, deckSectionsPlanned } from "./deck-contents.js";
import { citedCount, coverHeroOf, deckMarker } from "./make.js";
import { buildLines, checkLines } from "./words.js";
import { allSections, resolveDeckType, withDeckType } from "./bench/catalogue.js";
import { DEFAULT_LOOK, lookNow, lookRecord, withDeckLook, withLook } from "./bench/looks.js";
import { withFaces } from "./faces.js";
import { isLookLogo, scopeLogoOf } from "./bench/look-logo.js";
import { kitCheckOf, writerCheck, type KitCheck } from "./writer-check.js";
import { SlideLookSchema, sectionName, type SlideLookRecord } from "@simplesurface/shared";

/* ── The kit ────────────────────────────────────────────────────── */

/** The material a deck was made from, frozen (deck v2). */
export type SlideKit = {
  v: 1;
  /** The facts' input exactly as the maker read it (the deck's title in it). */
  input: FactsInput;
  /** The look ("classic"), or null for the house look. */
  look: string | null;
  /**
   * Looks engine (PR-B): the look's record as it stood when the deck was made in it (or switched to it), so a later
   * Bench edit to the look never restyles this deck. Absent on a classic deck and on every deck made before: those
   * draw in the look's live record (classic: the theme skill), as before.
   */
  lookRecord?: SlideLookRecord;
  /**
   * Looks S7: a workspace look's template logo (a PNG data: URI) as it stood when the deck was made in (or switched to)
   * that look, so the deck keeps drawing it if the look is later deleted. Absent on every other deck (its kit's bytes
   * are as before).
   */
  lookLogo?: string;
  /** Who the deck is for, as the analyst said, or null. */
  reader: string | null;
  /**
   * G2: the deck type it was made as (a slides:deck id). Absent on a deck made before G2: the Board paper, as then. A
   * redraw runs as this type, so its limits are the ones it was made with.
   */
  deckType?: string;
  /**
   * fact-library (10 Dec): the writer's checks the deck was made with (writer-check.ts), so a redraw drops what Make
   * refused, as Make did. Absent on a deck made before: it draws as it always did.
   */
  check?: KitCheck;
};

/** A kit's bytes and its name (the SHA-256 of the bytes, hex). */
export function kitBytes(kit: SlideKit): { sha: string; bytes: Buffer } {
  const bytes = Buffer.from(JSON.stringify(kit));
  return { sha: createHash("sha256").update(bytes).digest("hex"), bytes };
}

/** A stored kit, or null when the bytes are not one or are not the kit named `sha` (a changed object is no kit). */
export function readKit(bytes: Buffer, sha: string): SlideKit | null {
  if (createHash("sha256").update(bytes).digest("hex") !== sha) return null;
  try {
    const k = JSON.parse(bytes.toString("utf8")) as Partial<SlideKit> | null;
    if (!k || k.v !== 1 || !k.input || !Array.isArray(k.input.sources)) return null;
    return {
      v: 1,
      input: k.input,
      look: typeof k.look === "string" ? k.look : null,
      reader: typeof k.reader === "string" ? k.reader : null,
      ...(typeof k.deckType === "string" ? { deckType: k.deckType } : {}),
      ...frozenOf(k.lookRecord),
      ...(isLookLogo(k.lookLogo) ? { lookLogo: k.lookLogo } : {}),
      ...kitCheckOf(k.check),
    };
  } catch {
    return null;
  }
}

/** A stored kit's frozen look record, when it is one that parses (else none: the look's live record draws it). */
function frozenOf(v: unknown): { lookRecord?: SlideLookRecord } {
  const parsed = SlideLookSchema.safeParse(v);
  return v !== undefined && parsed.success ? { lookRecord: parsed.data } : {};
}

/**
 * The look record a kit freezes for `look`: the run's or the Bench's live record now; none for classic (its colours
 * stay the theme skill's) or a look nothing knows.
 */
export function freezeLook(look: string | null | undefined): {
  lookRecord?: SlideLookRecord;
  lookLogo?: string;
} {
  if (!look || look === DEFAULT_LOOK) return {};
  const rec = lookRecord(look);
  if (!rec) return {};
  // S7: a workspace look's template logo rides with its record (fonts and colours are in the record's kit).
  const logo = scopeLogoOf(look);
  return { lookRecord: rec, ...(logo ? { lookLogo: logo } : {}) };
}

/** The palette a kit's deck is drawn in: its frozen look's, else its look's live palette (classic: the theme). */
export function kitPalette(kit: Pick<SlideKit, "look" | "lookRecord">) {
  return kit.lookRecord ? lookPalette(kit.lookRecord) : paletteOf(kit.look ?? undefined);
}

/** Runs `fn` in a kit's look: its frozen record, else the look's live record (an unknown look: classic). */
export function withKitLook<T>(
  kit: Pick<SlideKit, "look" | "lookRecord" | "lookLogo">,
  fn: () => T
): T {
  return kit.lookRecord
    ? withLook(kit.lookRecord, fn, kit.look ?? undefined, kit.lookLogo)
    : withDeckLook(kit.look, fn);
}

/**
 * Where a deck's kit is stored: in the deck's own versions folder, so it goes with the deck (hard-delete-sweep.ts
 * deletes the folder). Null for anything that is not a kit's name or ids that are not ids: no path is built from them.
 */
export function kitPath(workspaceId: string, documentId: string, sha: string): string | null {
  const id = /^[0-9a-f-]{36}$/i;
  if (!/^[0-9a-f]{64}$/.test(sha) || !id.test(workspaceId) || !id.test(documentId)) return null;
  return `workspaces/${workspaceId}/file-versions/${documentId}/kit-${sha}.json`;
}

/* ── Ids ────────────────────────────────────────────────────────── */

/** A new slide's id: stable for the slide's life, never a position. */
export const newSlideId = (): string => `s_${randomBytes(4).toString("hex")}`;

/* ── Drawing ────────────────────────────────────────────────────── */

/**
 * The top-level blocks of a page's body, each stamped with its part's key (`data-part="b1"` …), in order: what the
 * editor outlines and a comment's anchor names. The title is `h1.ss-title` (part "t"); a figure carries `data-fig`, a
 * chart's slot `data-chart`. Only the opening tags gain an attribute; nothing is parsed and written back. The model
 * cannot write the attribute itself: the sanitiser keeps class, style and data-chart only.
 */
export function withPartKeys(body: string, styles: Record<string, string> = {}): string {
  const at = topTags(body);
  let out = body;
  // From the last to the first, so each index still points at its tag.
  for (let k = at.length - 1; k >= 0; k--) {
    const { start: i, end: close } = at[k]!;
    const name = /^<([A-Za-z][A-Za-z0-9-]*)/.exec(out.slice(i))?.[1];
    if (!name) continue;
    const end = i + 1 + name.length;
    // A part placed by hand (3.5.13): code's style joins the tag's own (one style attribute: a second is ignored).
    const style = styles[`b${k + 1}`];
    let tag = out.slice(end, close + 1);
    if (style) {
      const own = /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
      tag = own
        ? `${tag.slice(0, own.index)} style="${joinStyle(own[1] ?? own[2] ?? "", style)}"${tag.slice(own.index + own[0].length)}`
        : ` style="${style}"${tag}`;
    }
    out = `${out.slice(0, end)} data-part="b${k + 1}"${tag}${out.slice(close + 1)}`;
  }
  return out;
}

/** Two style attribute values as one, the second last (it wins). Quotes never reach it: it is a double-quoted value. */
const joinStyle = (a: string, b: string) =>
  `${a
    .replace(/"/g, "")
    .trim()
    .replace(/;?\s*$/, "")}${a.trim() ? ";" : ""}${b}`;

/** The top-level tags of a page's body: where each opening tag starts and ends (its ">"), and its name. */
function topTags(body: string): { start: number; end: number; name: string }[] {
  const at: { start: number; end: number; name: string }[] = [];
  let depth = 0;
  const parser = new Parser(
    {
      onopentag(name) {
        if (depth === 0) at.push({ start: parser.startIndex, end: parser.endIndex, name });
        depth += 1;
      },
      onclosetag() {
        depth = Math.max(0, depth - 1);
      },
    },
    // Code's charts are SVG written with "/>": each such tag closes itself, so the depth stays true.
    { decodeEntities: true, recognizeSelfClosing: true }
  );
  parser.write(body);
  parser.end();
  return at;
}

/**
 * The parts a page's body is drawn in (3.5.13): its top-level tags' names in order. A hand placement keeps the parts it
 * was placed on; a page written again into other parts no longer matches, and its placements are dropped.
 */
export const partSig = (body: string): string =>
  topTags(body)
    .map((t) => t.name.toLowerCase())
    .join(",");

/**
 * A part's placement as the style code writes on it: a shift (`translate`, which keeps the page's layout and composes
 * with any transform of its own) and a width. Inside a body drawn smaller (`k` < 1, frame.ts .ss-fit) both are drawn
 * at k, so they are written at 1/k and the part moves as far, and is as wide, as the analyst placed it.
 */
export function placeStyle(p: SimplePartPlace, k = 1): string {
  // The scale as framePage draws it (rounded to thousandths).
  const s = k > 0 && k < 1 ? Math.round(k * 1000) / 1000 : 1;
  const r = (v: number) => Math.round((v / s) * 100) / 100;
  return (
    `translate:${r(p.dx)}px ${r(p.dy)}px` +
    (p.w !== undefined
      ? `;width:${r(p.w)}px;max-width:none;flex:0 0 auto;box-sizing:border-box`
      : "")
  );
}

/** The placements a page is drawn with: its own, while it is still drawn in the parts they were placed on. */
export function placeOn(s: Assembled, place: SimplePlace | undefined): SimplePlace | undefined {
  return place && place.sig === partSig(s.body) ? place : undefined;
}

/** A page's plan row (slideTypeOf's reading: by id in a plan v2, by place in a plan v1). */
function planRowOf(deck: SimpleDeck, id: string): SimplePlanRow | undefined {
  const plan = deck.plan;
  if (plan?.v === 2) return plan.rows[id];
  const at = deck.slides.findIndex((s) => s.id === id);
  return at > 0 ? plan?.rows[at - 1] : undefined;
}

/**
 * W2-A: the deck's contents as a formed page lists them (deck-contents.ts deckContents, the one rule a cover variant
 * lists them by too): navOf gives the list and the page's own entry in it (its section's name, or its label when the
 * list is the labels; -1 for none and for a Sources page); sectionOf gives a rail's section marker, the page's section's
 * numeral and name, only when the list is the deck's sections; else none (the label row already names the page). Never
 * the Bench's study question, planner guidance and no words of the deck's (fix-charter-r5). Sections count only when
 * the planner named them (deck-contents.ts deckSectionsPlanned).
 */
function deckNav(
  deck: SimpleDeck,
  pages: readonly { id: string }[],
  labelOf: (id: string) => string
): {
  navOf: (id: string | null) => { labels: string[]; at: number };
  sectionOf: (id: string) => { section?: { n: number; name: string } };
  /** Whether a page's nav lists anything (two to six entries). */
  listed: boolean;
} {
  const rows = pages.map((p) => ({
    section: planRowOf(deck, p.id)?.section,
    label: labelOf(p.id),
  }));
  const planned = deckSectionsPlanned();
  // The list by sections alone (no labels to fall back on): set when the deck's contents are its sections.
  const bySection = deckContents(
    rows.map((r) => ({ section: r.section, label: "" })),
    planned
  );
  const labels = bySection ?? deckContents(rows, planned) ?? [];
  const known = new Map(allSections().map((s) => [s.id, s]));
  const sectionRec = (id: string) => {
    const sid = sectionName(planRowOf(deck, id)?.section);
    return sid ? known.get(sid) : undefined;
  };
  return {
    listed: labels.length > 0,
    navOf: (id) => ({
      labels,
      at: !id
        ? -1
        : bySection
          ? bySection.indexOf(sectionRec(id)?.name ?? "")
          : labels.indexOf(labelOf(id).trim()),
    }),
    sectionOf: (id) => {
      if (!bySection) return {};
      const rec = sectionRec(id);
      const n = rec ? bySection.indexOf(rec.name) + 1 : 0;
      return rec && n ? { section: { n, name: rec.name } } : {};
    },
  };
}

/** W3-B: how many figure lines and table lines (assemble.ts labelFigures) stand before a page. */
type FigureCount = { figure: number; table: number };

/** A figure or table line not yet numbered: its kind and its word alone (a numbered line is left as it is). */
const FIGURE_LINE = /<span class="ss-fig-n" data-k="(figure|table)">([^<\d]+)<\/span>/g;

/**
 * The figure and table lines a drawn page shows, in order, as their words read ("Table 1|Figure 2"); "" for none. A page
 * kept whole by a change (change.ts) is kept only while these read as the deck drawn again numbers them.
 */
export const figureLinesOf = (html: string): string =>
  [...html.matchAll(/<span class="ss-fig-n" data-k="(?:figure|table)">([^<]*)<\/span>/g)]
    .map((m) => m[1])
    .join("|");

/** The count after a page's body: its own figure and table lines added. */
function addFigures(c: FigureCount, body: string): FigureCount {
  const out = { ...c };
  for (const m of body.matchAll(FIGURE_LINE)) out[m[1] as keyof FigureCount] += 1;
  return out;
}

/**
 * A body's figure and table lines numbered on from `from` ("Figure 3", "Table 1"); a body with none is as it was. With
 * no count (a page framed alone while a deck is made or changed: make.ts, change.ts) the lines keep their word only, so
 * no page shows a number the deck would not give it; the saved deck is always rebuilt (rebuildDeck) and numbered.
 */
function numberFigures(body: string, from?: FigureCount): string {
  if (!from || !body.includes("ss-fig-n")) return body;
  const n = { ...from };
  return body.replace(FIGURE_LINE, (_all, k: keyof FigureCount, word: string) => {
    n[k] += 1;
    return `<span class="ss-fig-n" data-k="${k}">${word.trim()} ${n[k]}</span>`;
  });
}

/** A page assembled, framed with its number and the deck's total (absent: its number alone). */
export function framedPage(
  s: Assembled,
  m: {
    id: string;
    page: number;
    total?: number;
    marker: string;
    /** W2-A: the deck's sections and this page's place among them, for a Style's rail, band or panel (navOf). */
    nav?: { labels: readonly string[]; at: number };
    /** W2-A: the page's section, its numeral and name, for a Style's rail. */
    section?: { n: number; name: string };
    /** W3-B: the deck's figure and table lines before this page (rebuildDeck); absent: the lines are not numbered. */
    figures?: FigureCount;
  },
  /** Parts placed by hand (3.5.13): drawn only while the page is in the parts they were placed on (placeOn). */
  place?: SimplePlace
): SimpleSlide {
  const on = placeOn(s, place)?.parts ?? {};
  const k = s.fit.scale;
  // W2-A: the parts a form stands in its frame (frame.ts liftEnd) are drawn at full size, outside the body's scale.
  const keyed = s.form ? withPartKeys(s.body, {}) : "";
  const lifted = new Set(
    [...keyed.slice(0, liftEnd(keyed, s.form)).matchAll(/data-part="([^"]+)"/g)].map((m) => m[1]!)
  );
  const styles = Object.fromEntries(
    Object.entries(on)
      .filter(([key]) => key !== "t")
      .map(([key, p]) => [key, placeStyle(p, lifted.has(key) ? 1 : k)])
  );
  return {
    id: m.id,
    html: framePage({
      label: s.label,
      titleHtml: s.titleHtml,
      ...(on.t ? { titleStyle: placeStyle(on.t) } : {}),
      body: numberFigures(withPartKeys(s.body, styles), m.figures),
      source: s.source,
      page: m.page,
      ...(m.total !== undefined ? { total: m.total } : {}),
      marker: m.marker,
      ground: s.ground.got,
      scale: s.fit.scale,
      ...(s.form ? { form: s.form } : {}),
      ...(s.form && m.nav ? { nav: m.nav } : {}),
      ...(s.form?.frame === "rail" && m.section ? { section: m.section } : {}),
    }),
    refs: s.refs,
    charts: s.charts,
  };
}

/**
 * A deck's size in its own words: `slides` (the cover and its pages, as the outline card agreed them) and the Sources
 * pages code draws after them said apart, when there are any ("10 slides + 2 source pages"). `plain` is the Bench line
 * for no Sources pages, `withSources` the one that names them; both take {{n}}, the second {{sources}} too.
 */
export function deckSize(
  plain: string,
  withSources: string,
  c: { slides: number; sources: number }
): string {
  if (!c.sources) return fill(plain, { n: String(c.slides) });
  const w = buildLines();
  const sources =
    c.sources === 1 ? w.source_pages_one : fill(w.source_pages_many, { s: String(c.sources) });
  return fill(withSources, { n: String(c.slides), sources });
}

/** The cover: its sentence's figures code's, its hero (once a page has declared what it is), and the deck's counts. */
export function drawnCover(c: {
  id: string;
  title: string;
  facts: Facts;
  sub: ReturnType<typeof coverSubtitle>;
  reader: string | null;
  date: string;
  /**
   * The slides the deck counts: every page shown (the cover, the pages and the Sources pages). Absent while the pages
   * are written (the Sources pages are not known yet): the cover leaves its scope row out rather than show a count
   * that changes.
   */
  total?: number;
  /** Of `total`, the Sources pages: the cover names them apart from the slides ("10 slides + 2 source pages"). */
  sources?: number;
  cited: number;
  /** The cover's picture (a picture of the deck's), drawn behind its words; absent: none. */
  picture?: string;
  /** The shown pages' plan sections and labels in order, for a cover variant that lists the deck's contents. */
  contents?: readonly { section?: string | undefined; label: string }[];
}): SimpleSlide {
  const words = buildLines();
  const kicker = coverKicker();
  // W2-C: the run's Style's cover variant (its forms, frozen with the deck's look); none: today's cover.
  const variant = lookNow()?.rec.forms?.cover?.variant;
  const contents = variant && c.contents ? deckContents(c.contents, deckSectionsPlanned()) : null;
  return {
    id: c.id,
    html: coverPage({
      ...(variant ? { variant } : {}),
      ...(contents ? { contents } : {}),
      title: c.title,
      subtitleHtml: c.sub?.html ?? null,
      // The kicker sets the reader mid-sentence ("For the board", 19 Nov deck read "For The board"); a name keeps its
      // casing (readerPhrase).
      kicker: c.reader ? fill(kicker.reader, { reader: readerPhrase(c.reader) }) : kicker.none,
      date: c.date,
      source: c.sub?.source ?? "",
      hero: coverHeroOf(c.sub?.refs ?? [], c.facts),
      ...(c.picture ? { picture: c.picture } : {}),
      // The "For" row is the reader in the analyst's words; with no reader there is no row (19 Nov deck: the row read
      // "For: General", a stand-in that looked like the deck type).
      meta: [
        ...(c.reader ? [{ label: words.cover_for, value: c.reader }] : []),
        ...(c.total !== undefined
          ? [
              {
                label: words.cover_scope,
                value: deckSize(words.cover_scope_value, words.cover_scope_value_sources, {
                  slides: c.total - (c.sources ?? 0),
                  sources: c.sources ?? 0,
                }),
              },
            ]
          : []),
        { label: words.cover_asof, value: c.date },
        {
          label: words.cover_sources,
          value: fill(words.cover_sources_value, { n: String(c.cited) }),
        },
      ],
    }),
    refs: c.sub?.refs ?? [],
    charts: [],
  };
}

/** A page with no usable reply: its row's settled title and nothing else (make.ts titleOnlyPage's written form). */
export const titleOnlyEnv = (row: Pick<SimpleSlideRow, "settled">): SimpleEnvelope => ({
  title: row.settled,
  label: "",
  html: "",
});

/** The deck's pages: every slide after the cover, but the Sources slide code draws last (G1). */
const pagesOf = (deck: SimpleDeck) => simpleDeckPages(deck);
/**
 * The deck's Sources slide, when it has one: the first of the Sources pages code draws last (a list too long for one
 * page goes on over more).
 */
const sourcesSlideOf = (deck: SimpleDeck): SimpleSlide | null =>
  deck.slides.at(-1)?.end === "sources"
    ? (deck.slides.find((s) => s.end === "sources") ?? null)
    : null;

/**
 * Every page of a v2 deck drawn again from its written form, and the cover with the deck's counts, through the guard,
 * at no model cost (see the file's head for the order rule). Returns the deck as drawn and each page as assembled (by
 * slide id: its fit, failures and sources, for the caller's record), and each page as checked before the last resort
 * (`checked`: every failure it has, none taken out). Throws when the deck is not a v2 deck with a
 * cover and its pages' written forms (simpleDeckEditable).
 */
/** A deck drawn again: the deck, each page as drawn and as checked (by slide id), and the sources its one Sources page
 * could not list (0: it lists them all). */
export type Rebuilt = {
  deck: SimpleDeck;
  pages: Map<string, Assembled>;
  checked: Map<string, Assembled>;
  sourcesLeft: number;
  /** W1-D: each source's deck number, by its key (the deck's `sources`): what the .pptx notes print. */
  numbers: ReadonlyMap<string, number>;
  /**
   * W1-D: the sources the deck as shown stands for (the cover's and the pages shown, as its Sources page lists them),
   * each with its deck number, in number order: what the .pptx Sources slide and its notes list.
   */
  sources: (SourceRef & { n: number })[];
  /** W1-D: the slides whose source marks disagree as drawn (sourceMarkFaults), by id; empty when every one agrees. */
  sourceFaults: { slide: string; faults: string[] }[];
  /** The slides whose title figures were drawn without their source marks (Assembled.titleMarks), by id. */
  titleMarks: { slide: string; figures: string[] }[];
};

/**
 * A stored deck as code draws its charts now: the deck drawn again from its kit (rebuildDeck, no model call) when any
 * chart's words (its labels, its unit line) differ from the stored drawing, else the deck as stored. The repair for a
 * deck drawn before a fix to how its figures are read (UAE deck, 26 Nov: "around 4.4" under "(mn b/d)" was stored drawn
 * at 0.0000044): its next open, share or export shows the values its kit holds. Never saved here, so a read writes
 * nothing; the next change saves the deck as drawn. A deck with no chart, no kit or no written form is as stored, and so
 * is one that cannot be drawn again.
 */
export function withChartsRedrawn(
  deck: SimpleDeck,
  kit: SlideKit | null,
  /** Draws the deck again from that kit, when the caller keeps the drawing (the words route): not drawn twice. */
  drawNow?: () => SimpleDeck
): SimpleDeck {
  if (!kit || !simpleDeckEditable(deck) || !deck.slides.some((s) => s.charts.length)) return deck;
  let drawn: SimpleDeck;
  try {
    drawn = drawNow ? drawNow() : rebuildDeck(deck, kit).deck;
  } catch {
    return deck;
  }
  // The pages with a chart, stored or drawn (the cover and the Sources pages draw none).
  const stored = new Map(
    deck.slides.filter((s) => s.charts.length).map((s) => [s.id, chartWordsIn(s.html)])
  );
  const changed = drawn.slides.some(
    (s) =>
      (s.charts.length > 0 || stored.has(s.id)) &&
      stored.get(s.id) !== (s.charts.length ? chartWordsIn(s.html) : undefined)
  );
  return changed ? drawn : deck;
}

/** The words a page's charts show, in order (each drawing's text runs): what a reader reads off them. */
export function chartWordsIn(html: string): string {
  return [...html.matchAll(/<svg\b[\s\S]*?<\/svg>/g)]
    .map((svg) =>
      [...svg[0].matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)]
        .map((t) => t[1]!.replace(/<[^>]+>/g, "").trim())
        .join("|")
    )
    .join("\n");
}

/**
 * A line for the log about a redraw: a warning, or at `level` "info" a note that is no fault (whoever builds it logs it
 * at that level).
 */
export type RedrawLog = (fields: Record<string, unknown>, msg: string, level?: "info") => void;

/**
 * W1-D: a redraw about to be saved, its source-mark faults (`sourceFaults`) logged. Each is code's own (a figure whose
 * mark disagrees with its foot), never the writer's, so it is a warning for us, not a line for the analyst.
 */
export function warnSourceFaults(r: Rebuilt, warn: RedrawLog | undefined): Rebuilt {
  if (r.sourceFaults.length) warn?.({ sourceFaults: r.sourceFaults }, "simpleslides.source_marks");
  // A title carries no source marks: the ones code left off a title's figures, one line a redraw. By design, so a note
  // (info), not a warning: it came at warn on every redraw.
  if (r.titleMarks.length) warn?.({ titleMarks: r.titleMarks }, "simpleslides.title_marks", "info");
  return r;
}

export function rebuildDeck(deck: SimpleDeck, kit: SlideKit): Rebuilt {
  // G2: drawn as the deck type it was made as (its limits), whoever asks for the redraw; and in its look (its kit).
  return withDeckType(resolveDeckType(kit.deckType ?? null), () =>
    withKitLook(kit, () => rebuildAs(deck, kit))
  );
}

function rebuildAs(deck: SimpleDeck, kit: SlideKit): Rebuilt {
  const cover = deck.slides[0];
  if (deck.v !== 2 || !cover?.cover) throw new Error("not a deck kept as written");
  const facts = readFacts(kit.input, kit.look);
  const palette = kitPalette(kit);
  // The pictures a page may place: the deck's own (a slot naming any other is taken out by the guard).
  const pictureIds = new Set(Object.keys(deck.pictures ?? {}));
  const every = pagesOf(deck).map((s) => {
    if (!s.env || !s.row) throw new Error(`slide ${s.id} has no written form`);
    return {
      id: s.id,
      env: s.env as Parameters<typeof assemblePage>[0],
      row: s.row,
      typed: s.typed ?? [],
      hidden: !!s.hidden,
      // W2-A: the page's type, which the deck's Style frames it by.
      type: slideTypeOf(deck, s),
    };
  });
  // The deck as shown is drawn as if the hidden slides were not in it (shared shownDeck): its declared facts, page
  // marks, counts and Sources list are the shown pages' alone, so leaving the hidden ones out changes no other page.
  // A hidden page is drawn last, against that set, with the place it would take were it shown.
  const pages = every.filter((p) => !p.hidden);
  // The plan's rows, by page (their sections: the deck's contents on a cover variant, deck-contents.ts).
  const planRows = deck.plan?.v === 2 ? deck.plan.rows : undefined;
  const hiddenPages = every.filter((p) => p.hidden);
  // The deck's source numbers (W1-D), by source key: as stored, so a redraw never renumbers a source; a source cited
  // for the first time takes the next number (numberSources, below).
  const numbers = new Map((deck.sources ?? []).map((k, i) => [k, i + 1]));
  // A figure the analyst typed by hand and kept is no stray on its own slide (founder, 17 Nov); none on Moe's pages.
  // W2-A: the pages whose rail would stand empty (no section, no sections' list): drawn in the fallback form.
  const railEmpty = new Set<string>();
  // A deck made with the writer's checks is held to them on redraw as Make held it (writer-check.ts): a refusal drops what
  // Make dropped, a flag drops nothing. One made before: no check.
  const check = writerCheck(kit.check, facts);
  const m = (p: (typeof pages)[number]) => ({
    facts,
    palette,
    rowTitle: p.row.settled,
    sources: p.row.sources,
    ...(p.typed.length ? { typed: p.typed } : {}),
    pictures: pictureIds,
    numbers,
    ...(p.type ? { type: p.type } : {}),
    ...(railEmpty.has(p.id) ? { railEmpty: true } : {}),
    ...(check ? { check } : {}),
  });
  // Pass 1, in the ids' order: every page's declared facts read into the deck's set.
  for (const p of [...pages].sort((a, z) => (a.id < z.id ? -1 : a.id > z.id ? 1 : 0)))
    assemblePage(p.env, m(p));
  // Pass 2, against the whole set: the page as checked, then (only when something failed) the one deletion.
  const drawn = new Map<string, Assembled>();
  const checked = new Map<string, Assembled>();
  const draw = (p: (typeof pages)[number]) => {
    const raw = assemblePage(p.env, m(p));
    checked.set(p.id, raw);
    drawn.set(
      p.id,
      raw.failures.length ? assemblePage(p.env, m(p), { drop: dropSetOf(raw.failures) }) : raw
    );
  };
  for (const p of pages) draw(p);
  // The facts the shown pages declare, apart from the hidden pages' (a shown page drawn again never sees those).
  const shownDeclared = new Map(facts.declared);
  for (const p of hiddenPages) draw(p);
  const allDeclared = new Map(facts.declared);
  const declare = (from: Facts["declared"]) => {
    facts.declared.clear();
    for (const [k, v] of from) facts.declared.set(k, v);
  };
  let sub = coverSubtitle(cover.cover.sentence, facts, numbers);
  // The sources' numbers (W1-D): one a source, deck-wide, in order of first citation (the cover, the pages shown in
  // order, then the hidden ones). A page that cites a source numbered only now is drawn again to print its number;
  // every other page already printed the numbers it shows, which never change. Numbers only grow, from a deck's own
  // citations, so this ends: a round that numbers nothing new is the last.
  const order = () => [
    sub?.sourceList ?? [],
    ...pages.map((p) => drawn.get(p.id)!.sourceList),
    ...hiddenPages.map((p) => drawn.get(p.id)!.sourceList),
  ];
  for (
    let fresh = numberSources(numbers, order());
    fresh.size;
    fresh = numberSources(numbers, order())
  ) {
    const touches = (l: readonly { key: string }[]) => l.some((s) => fresh.has(s.key));
    if (sub && touches(sub.sourceList)) sub = coverSubtitle(cover.cover.sentence, facts, numbers);
    // A shown page is drawn against the shown pages' declarations alone, as in pass 2; a hidden one against all.
    declare(shownDeclared);
    for (const p of pages) if (touches(drawn.get(p.id)!.sourceList)) draw(p);
    declare(allDeclared);
    for (const p of hiddenPages) if (touches(drawn.get(p.id)!.sourceList)) draw(p);
  }
  // W2-A: the deck's contents as a Style's rail, band or panel lists them (deckNav: deck-contents.ts's rule).
  const {
    navOf,
    sectionOf,
    listed: navListed,
  } = deckNav(deck, pages, (id) => drawn.get(id)!.label);
  // A rail page that lifts nothing, in a deck that gives it no section, no sections' list and no label of its own,
  // would show an empty rail: it is drawn again in the fallback form (assemble.ts drawnForm). Rare, and only in a Style
  // with a rail. A label stands the rail (fix-charter-r5): a deck whose sections are its labels, more than six of them,
  // keeps every page in its rail rather than drawing most in the house frame.
  const bare = (p: (typeof pages)[number]) => {
    const a = drawn.get(p.id)!;
    return (
      !navListed &&
      a.form?.frame === "rail" &&
      a.fit.side === undefined &&
      !sectionOf(p.id).section &&
      !a.label.trim()
    );
  };
  for (const p of every) if (bare(p)) railEmpty.add(p.id);
  if (railEmpty.size) {
    declare(shownDeclared);
    for (const p of pages) if (railEmpty.has(p.id)) draw(p);
    declare(allDeclared);
    for (const p of hiddenPages) if (railEmpty.has(p.id)) draw(p);
  }
  const marker = deckMarker(deck.title);
  // The Sources slide (G1): every source the cover and the pages stand for, drawn last on one page by its number; a
  // list it cannot hold ends on how many more there are (sourcesPages `more`, which the job's result line says too).
  const end = sourcesSlideOf(deck);
  const shownLists = [sub?.sourceList ?? [], ...pages.map((p) => drawn.get(p.id)!.sourceList)];
  const listed = end ? sourcesPages(shownLists, palette, numbers, !navListed) : [];
  // What the page marks and the cover count: every page shown, the cover and the Sources pages too (founder, 19 Nov:
  // the deck ended on an un-numbered slide). The Sources pages continue the count ("11 / 11"), so the cover's count,
  // every page's mark and the last page agree (18 Nov: the cover said 10 slides and the pages read "/ 11"). The cover
  // says the Sources pages apart ("10 slides + 2 source pages": 23 Nov, the card agreed 10 and the cover said 12).
  const total = 1 + pages.length + listed.length;
  const cited = citedCount([
    sub?.sourceKeys ?? [],
    ...pages.map((p) => drawn.get(p.id)!.sourceKeys),
  ]);
  const keep = (s: SimpleSlide): Partial<SimpleSlide> => ({
    ...(s.by ? { by: s.by } : {}),
    ...(s.mark ? { mark: s.mark } : {}),
    ...(s.typed?.length ? { typed: s.typed } : {}),
    ...(s.hidden ? { hidden: true as const } : {}),
  });
  // Each page's number as the deck shown counts it; a hidden page takes the place it would have were it shown.
  const pageNo = new Map<string, number>();
  let shownSoFar = 0;
  // W3-B: the figure and table lines before each page, counted as the page numbers are (a hidden page counts none).
  const figuresBefore = new Map<string, FigureCount>();
  let figuresSoFar: FigureCount = { figure: 0, table: 0 };
  for (const s of pagesOf(deck)) {
    pageNo.set(s.id, shownSoFar + 2);
    figuresBefore.set(s.id, figuresSoFar);
    if (!s.hidden) {
      shownSoFar += 1;
      figuresSoFar = addFigures(figuresSoFar, drawn.get(s.id)!.body);
    }
  }
  const slides: SimpleSlide[] = [
    {
      ...drawnCover({
        id: cover.id,
        title: deck.title,
        facts,
        sub,
        reader: kit.reader,
        date: cover.cover.date,
        total,
        sources: listed.length,
        cited,
        ...(cover.cover.picture && pictureIds.has(cover.cover.picture)
          ? { picture: cover.cover.picture }
          : {}),
        contents: pages.map((p) => ({
          section: planRows?.[p.id]?.section,
          label: drawn.get(p.id)!.label,
        })),
      }),
      cover: cover.cover,
      ...keep(cover),
    },
    ...pagesOf(deck).map((s) => {
      // Parts placed by hand (3.5.13) stay only while the page is drawn in the parts they were placed on.
      const place = placeOn(drawn.get(s.id)!, s.place);
      return {
        ...framedPage(
          drawn.get(s.id)!,
          {
            id: s.id,
            page: pageNo.get(s.id)!,
            total,
            marker,
            nav: navOf(s.id),
            ...sectionOf(s.id),
            figures: figuresBefore.get(s.id)!,
          },
          place
        ),
        env: s.env!,
        row: s.row!,
        ...keep(s),
        ...(place ? { place } : {}),
      };
    }),
    ...listed.map((a, k) => ({
      ...framedPage(a, {
        id: end!.id,
        page: 1 + pages.length + k + 1,
        total,
        marker,
        nav: navOf(null),
      }),
      end: "sources" as const,
    })),
  ];
  // W1-D: every slide's source marks checked as drawn (sourceMarkFaults). A fault is code's own: on its page's record
  // (a "code" finding, never the writer's) and in `sourceFaults`, the cover's too.
  const sourceFaults: Rebuilt["sourceFaults"] = [];
  slides.forEach((s, i) => {
    const a = i === 0 ? sub : s.end ? null : drawn.get(s.id);
    const faults = a ? sourceMarkFaults(s.html, a, facts, numbers) : [];
    if (!faults.length) return;
    sourceFaults.push({ slide: s.id, faults });
    const fault = {
      text: fill(checkLines().source_marks, { faults: faults.join("; ") }),
      soft: "code" as const,
    };
    for (const page of new Set([drawn.get(s.id), checked.get(s.id)])) page?.failures.push(fault);
  });
  // The deck keeps the pictures it places, and only those (an earlier version still names the rest; their bytes stay).
  const placed = new Set(slides.flatMap((s) => pictureIdsIn(s.html)));
  const kept = Object.fromEntries(
    Object.entries(deck.pictures ?? {}).filter(([id]) => placed.has(id))
  );
  const css = houseCss(palette);
  return {
    deck: {
      kind: "simpleslides",
      v: 2,
      theme: deck.theme,
      title: deck.title,
      css,
      // Each page names the faces it draws in, so its frame embeds those alone (faces.ts, shared slideCss).
      slides: slides.map((s) => withFaces(css, s)),
      ...(deck.plan ? { plan: deck.plan } : {}),
      ...(deck.kit ? { kit: deck.kit } : {}),
      ...(Object.keys(kept).length ? { pictures: kept } : {}),
      ...(numbers.size ? { sources: [...numbers.keys()] } : {}),
    },
    pages: drawn,
    checked,
    sourcesLeft: listed[0]?.more ?? 0,
    numbers,
    sourceFaults,
    titleMarks: [...drawn].flatMap(([slide, a]) =>
      a.titleMarks ? [{ slide, figures: a.titleMarks }] : []
    ),
    sources: [...new Map(shownLists.flat().map((s) => [s.key, s])).values()]
      .filter((s) => s.name && numbers.has(s.key))
      .map((s) => ({ ...s, n: numbers.get(s.key)! }))
      .sort((a, z) => a.n - z.n),
  };
}

/**
 * W1-D: the deck's source numbers brought up to what it cites now (`lists`: each slide's sources, in the order the
 * numbers are given). A stored number keeps its source. A source cited for the first time takes the next number. The
 * last numbers are let go when nothing cites their sources any more; a number in the middle is kept, unlisted, so no
 * other source's number changes. Returns the sources numbered now.
 */
export function numberSources(
  numbers: Map<string, number>,
  lists: readonly (readonly SourceRef[])[]
): Set<string> {
  const cited = new Set(lists.flat().flatMap((s) => (s.name ? [s.key] : [])));
  const keys = [...numbers.keys()];
  while (keys.length && !cited.has(keys.at(-1)!)) numbers.delete(keys.pop()!);
  const fresh = new Set<string>();
  for (const l of lists)
    for (const s of l)
      if (s.name && !numbers.has(s.key)) {
        numbers.set(s.key, numbers.size + 1);
        fresh.add(s.key);
      }
  return fresh;
}

/**
 * A v2 deck as the maker keeps it, before it is drawn: the cover's written form, each page's written form and row in
 * order, the plan by slide id, and the kit's name. `rebuildDeck` draws it.
 */
export function writtenDeck(w: {
  title: string;
  theme: string;
  kitSha: string;
  cover: { id: string; form: SimpleCoverForm };
  pages: readonly { id: string; env: SimpleEnvelope; row: SimpleSlideRow; plan?: SimplePlanRow }[];
  planCover?: string;
  /** The Sources slide's id (G1): the deck ends on one, drawn by rebuildDeck. Absent: no Sources slide. */
  sourcesId?: string;
  /** The pictures Moe drew for it, by id (pictures.ts). */
  pictures?: Record<string, SimplePicture>;
}): SimpleDeck {
  const rows: Record<string, SimplePlanRow> = {};
  for (const p of w.pages) if (p.plan) rows[p.id] = p.plan;
  const plan: SimpleDeckPlan = { v: 2, rows, ...(w.planCover ? { cover: w.planCover } : {}) };
  return {
    kind: "simpleslides",
    v: 2,
    theme: w.theme,
    title: w.title,
    css: "",
    slides: [
      { id: w.cover.id, html: "", refs: [], charts: [], cover: w.cover.form },
      ...w.pages.map((p) => ({
        id: p.id,
        html: "",
        refs: [],
        charts: [],
        env: p.env,
        row: p.row,
      })),
      ...(w.sourcesId
        ? [{ id: w.sourcesId, html: "", refs: [], charts: [], end: "sources" as const }]
        : []),
    ],
    plan,
    kit: { sha: w.kitSha },
    ...(w.pictures && Object.keys(w.pictures).length ? { pictures: w.pictures } : {}),
  };
}

/* ── Code-only changes ──────────────────────────────────────────── */

/** Why a change to the slides' order or count was refused. */
type SlideOpRefusal =
  | "not_found"
  | "cover"
  | "sources_slide"
  | "last_slide"
  | "bad_place"
  | "too_many";

/** The last place a page can go: the deck's last slide, or the one before its Sources pages. */
export const lastPlace = (deck: SimpleDeck): number =>
  deck.slides.length - deck.slides.filter((s) => s.end === "sources").length;

export type SlideOp =
  | { op: "move"; slide: string; to: number }
  | { op: "delete"; slide: string }
  | { op: "duplicate"; slide: string }
  /** A blank slide after `slide` (the cover too): a title and one text box, the words the Bench's (CHANGE_LINES). */
  | { op: "add"; slide: string; title: string; body: string };

/**
 * The slide's place as the analyst knows it, for a change's line and its version's note: where it was for a move or a
 * removal, the slide copied for a duplicate (the number on the menu the analyst used; 23 Nov walk: copying slide 3 said
 * "Slide 4 copied."), the new slide's own for an add.
 */
export function placeOfOp(
  op: SlideOp,
  before: Pick<SimpleDeck, "slides">,
  after: Pick<SimpleDeck, "slides">,
  slide: string
): number {
  return op.op === "add"
    ? after.slides.findIndex((s) => s.id === slide) + 1
    : before.slides.findIndex((s) => s.id === op.slide) + 1;
}

/** Words as a page's written form holds them: no tag can be written by the words. */
const escapeWords = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * A blank page's written form and row: its title, and one paragraph the deck's look draws as its body text. It cites
 * nothing (no sources), so it has no figure to check; the analyst types over both words with the words editor.
 */
function blankSlide(
  id: string,
  words: { title: string; body: string }
): SimpleSlide & { env: SimpleEnvelope; row: SimpleSlideRow } {
  const title = words.title.replace(/\s+/g, " ").trim();
  return {
    id,
    html: "",
    refs: [],
    charts: [],
    env: { label: "", title: escapeWords(title), html: `<p>${escapeWords(words.body.trim())}</p>` },
    row: { title, settled: title, sources: [] },
    by: "hand",
  };
}

/**
 * One change to the slides' order or count, by id, on a v2 deck (not drawn: the caller draws it with rebuildDeck).
 *   move       the slide goes to place `to` (2 is the first page after the cover; the cover stays first).
 *   delete     the slide goes; its plan row with it (a version keeps both). The cover stays, and so does one page.
 *   duplicate  a copy with a new id right after the slide: its written form, row and plan row.
 *   add        a blank slide with a new id right after the slide (or the cover): no plan row, nothing cited.
 */
export function applySlideOp(
  deck: SimpleDeck,
  op: SlideOp,
  /** The most slides a deck holds (the cover and the pages, not the Sources pages); the route passes maxSlides(). */
  limits: { max?: number } = {}
): { deck: SimpleDeck; slide: string } | { refused: SlideOpRefusal } {
  const i = deck.slides.findIndex((s) => s.id === op.slide);
  if (i < 0) return { refused: "not_found" };
  // The Sources slide is code's and stays last (G1): nothing goes after it.
  if (deck.slides[i]!.end) return { refused: "sources_slide" };
  // A hand add or copy may not take the deck past the ceiling Moe's own path keeps.
  if (
    (op.op === "add" || op.op === "duplicate") &&
    limits.max !== undefined &&
    1 + pagesOf(deck).length + 1 > limits.max
  )
    return { refused: "too_many" };
  const slides = [...deck.slides];
  if (op.op === "add") {
    const id = newSlideId();
    slides.splice(i + 1, 0, blankSlide(id, op));
    return { deck: { ...deck, slides }, slide: id };
  }
  if (i === 0) return { refused: "cover" };
  const plan = deck.plan?.v === 2 ? { ...deck.plan, rows: { ...deck.plan.rows } } : deck.plan;
  if (op.op === "move") {
    // Places are page numbers: 2 … the deck's count.
    if (!Number.isInteger(op.to) || op.to < 2 || op.to > lastPlace(deck))
      return { refused: "bad_place" };
    const [s] = slides.splice(i, 1);
    slides.splice(op.to - 1, 0, s!);
    return { deck: { ...deck, slides }, slide: op.slide };
  }
  if (op.op === "delete") {
    if (pagesOf(deck).length <= 1) return { refused: "last_slide" };
    slides.splice(i, 1);
    if (plan?.v === 2) delete plan.rows[op.slide];
    return { deck: { ...deck, slides, ...(plan ? { plan } : {}) }, slide: op.slide };
  }
  const id = newSlideId();
  const from = slides[i]!;
  // A copy is a slide of its own: no change of Moe's waits on it.
  const { mark: _mark, ...rest } = from;
  slides.splice(i + 1, 0, structuredClone({ ...rest, id }));
  if (plan?.v === 2 && plan.rows[op.slide]) plan.rows[id] = structuredClone(plan.rows[op.slide]!);
  return { deck: { ...deck, slides, ...(plan ? { plan } : {}) }, slide: id };
}

/* ── Hide a slide, and the deck's look (3.5.12) ─────────────────── */

/** Why hiding or showing a slide was refused. "stale": it is already as asked (the caller read an older deck). */
type HideRefusal = "not_found" | "cover" | "sources_slide" | "last_shown" | "stale";

/**
 * A page hidden or shown again, by id (not drawn: the caller draws it with rebuildDeck). Only a page: the cover and the
 * Sources pages are always shown. The deck shows at least one page, so the last page shown can't be hidden.
 */
export function applyHide(
  deck: SimpleDeck,
  slide: string,
  hidden: boolean
): { deck: SimpleDeck; slide: string } | { refused: HideRefusal } {
  const i = deck.slides.findIndex((s) => s.id === slide);
  if (i < 0) return { refused: "not_found" };
  if (i === 0) return { refused: "cover" };
  const s = deck.slides[i]!;
  if (s.end) return { refused: "sources_slide" };
  if (!!s.hidden === hidden) return { refused: "stale" };
  if (hidden && pagesOf(deck).filter((p) => !p.hidden).length <= 1)
    return { refused: "last_shown" };
  const { hidden: _was, ...rest } = s;
  const slides = [...deck.slides];
  slides[i] = hidden ? { ...rest, hidden: true } : rest;
  return { deck: { ...deck, slides }, slide };
}

/* ── Move and resize a part of a page (3.5.13) ──────────────────── */

/** Why a hand placement was refused. "stale": it is already as asked (the caller read an older deck). */
type PlaceRefusal = "not_found" | "cover" | "sources_slide" | "place_part" | "stale";

/**
 * One part of a page moved or resized by hand, by the slide's id and the part's key (not drawn: the caller draws it with
 * rebuildDeck). `page` is the page as drawn now (rebuildDeck's `pages`): a part is one of its parts, and the placement
 * records the parts it was placed on (partSig). `place: null` puts the part back where the page lays it. Only a page's
 * parts: the cover and the Sources pages are code's layout. `kind` says what changed, for the version's line.
 */
export function applyPlace(
  deck: SimpleDeck,
  slide: string,
  part: string,
  place: SimplePartPlace | null,
  page: Assembled | undefined
):
  | { deck: SimpleDeck; slide: string; kind: "moved" | "resized" | "reset" }
  | { refused: PlaceRefusal } {
  const i = deck.slides.findIndex((s) => s.id === slide);
  if (i < 0) return { refused: "not_found" };
  if (i === 0) return { refused: "cover" };
  const s = deck.slides[i]!;
  if (s.end) return { refused: "sources_slide" };
  if (!s.env || !page) return { refused: "not_found" };
  const blocks = topTags(page.body).length;
  const n = /^b([1-9][0-9]?)$/.exec(part);
  if (part !== "t" && !(n && Number(n[1]) <= blocks)) return { refused: "place_part" };
  const sig = partSig(page.body);
  // Placements made on other parts than the page has now are not its own any more.
  const was = s.place && s.place.sig === sig ? s.place.parts : {};
  const before = was[part];
  const parts = { ...was };
  if (place) parts[part] = place;
  else delete parts[part];
  if (!place && !before) return { refused: "stale" };
  if (place && before && before.dx === place.dx && before.dy === place.dy && before.w === place.w)
    return { refused: "stale" };
  const { place: _was, ...rest } = s;
  const slides = [...deck.slides];
  slides[i] = Object.keys(parts).length ? { ...rest, place: { sig, parts } } : rest;
  const kind = !place
    ? "reset"
    : place.w !== undefined && place.w !== before?.w
      ? "resized"
      : "moved";
  return { deck: { ...deck, slides }, slide, kind };
}

/** Why a change of look was refused. */
type LookRefusal = "look_unknown" | "look_same";

/**
 * The deck in another look: the same kit with its look changed (a new kit, named by its own bytes; the one before stays
 * for the versions that name it), and the deck pointing at it. Nothing written changes: every page is drawn again from
 * its written form with the kit's facts (rebuildDeck), so the words and figures are the same and only the look's
 * colours and frame differ. `looks` are the looks a deck can be drawn in (slide-maker/theme.ts slideLooks).
 */
export function applyLook(
  deck: SimpleDeck,
  kit: SlideKit,
  look: string,
  looks: readonly string[]
): { deck: SimpleDeck; kit: SlideKit; sha: string; bytes: Buffer } | { refused: LookRefusal } {
  if (!looks.includes(look)) return { refused: "look_unknown" };
  // A kit with no look is drawn in the default look, the first listed.
  if ((kit.look ?? looks[0]) === look) return { refused: "look_same" };
  // The new look is frozen into the kit as it stands now (classic keeps none: the theme skill draws it).
  const { lookRecord: _was, lookLogo: _wasLogo, ...rest } = kit;
  const next: SlideKit = { ...rest, look, ...freezeLook(look) };
  const { sha, bytes } = kitBytes(next);
  return { deck: { ...deck, theme: look, kit: { sha } }, kit: next, sha, bytes };
}
