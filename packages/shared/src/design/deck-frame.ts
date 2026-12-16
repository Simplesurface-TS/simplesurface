/**
 * Lab template-reader only: a template's FRAME drawn in place of classic's furniture. The frame is what makes a deck read
 * as the client's template rather than "a Simplesurface deck in the client's colours": the title's weight and size, the
 * section label above it (its letter spacing and case), the rule across the slide, the footer's words and page number,
 * the cover. The api reads it from the uploaded .pptx (template-reader/template-frame.ts) and lays it on the palette
 * (DesignPalette.frame); a palette without one draws classic exactly as before, so no normal deck ever comes here.
 *
 * What stays ours on a framed slide is content, not frame: the claim headline (its words), the cited figures, the
 * sources line, the takeaways and the so-what. Their labels and fills take the frame's style.
 */

import { contrast, inkOn, mix, type Color } from "./elements.js";
import { Frame, hline, linesFor, plainRuns, rect, textBox, wordLimit } from "./frame.js";
import { FURNITURE, SLIDE_H, SLIDE_W, TYPE, lineHeight } from "./geometry.js";
import { WORDS } from "./library.js";
import { measure, withFont } from "./metrics.js";
import type { RText } from "./resolve.js";
import type { DesignPalette } from "./frame.js";
import type { CoverInput, LayoutContext, SlideLayout } from "./layout.js";

/** How the template numbers its section label: "01 · ENGAGEMENT" (by section), "03 / Scale" (by page), or not at all. */
export type EyebrowNumber = "section" | "page" | "none";
/** The template's page number: "02 / 28", "2 / 28", "2", or none. */
export type PageFormat = "NN / NN" | "N / N" | "N" | "none";

export interface DeckFrame {
  title: {
    /** The title's own typeface (the template's heading font); absent: the slide's. */
    font?: string;
    /** The width table the title is measured with (a font with none of its own: its closest). */
    measureFont?: string;
    bold: boolean;
    /** Points on the 960 × 540 slide, held to what two lines of the headline box take (≤ 24). */
    size: number;
    upper: boolean;
  };
  eyebrow: {
    on: boolean;
    upper: boolean;
    /** Letter spacing in points. */
    tracking: number;
    bold: boolean;
    number: EyebrowNumber;
  };
  /**
   * The slide's one rule: a bar across the top edge, a hairline under the label row, a bar down the left edge, classic's
   * short dash, or none.
   */
  rule: "top" | "header" | "side" | "dash" | "none";
  ruleInk: Color;
  /** Thickness in points. */
  ruleWeight: number;
  /** A hairline under the title (between the title and the body). */
  divider: Color | null;
  footer: {
    /** "{title}": the deck's title (the template's footer is its own title); else the template's words; "" none. */
    text: string;
    page: PageFormat;
    /** A hairline above the footer. */
    rule: boolean;
  };
  cover: {
    paper: Color;
    /** A full-height panel from the left edge (a split cover), its width a share of the slide; the words sit on it. */
    panel: { fill: Color; w: number } | null;
    ink: Color;
    /** The small label above the title (and the bar beside it). */
    eyebrowInk: Color;
    /** A bar down the left edge, in this colour; null: none. */
    sideBar: Color | null;
    /** Points; held to what two lines take in the cover's title box. */
    titleSize: number;
  };
}

/* ── small shared rules ─────────────────────────────────────────────── */

/** WCAG AA for body text. */
const AA = 4.5;

/** `want` when it reads on `ground`, else the better of white and near-black there. */
function readableOn(want: Color, ground: Color): Color {
  return contrast(want, ground) >= AA ? want : inkOn(ground);
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** The page number as the template writes it: "02 / 11", "2 / 11", "2" (null: none, or no page). */
function pageLabel(
  format: PageFormat,
  page: number | null,
  pages: number | undefined
): string | null {
  if (page === null || format === "none") return null;
  if (format === "N") return String(page);
  if (!pages) return format === "NN / NN" ? pad2(page) : String(page);
  return format === "NN / NN" ? `${pad2(page)} / ${pad2(pages)}` : `${page} / ${pages}`;
}

/** The section label as the template writes it: its case, numbered by page when it numbers by page. */
function eyebrowLabel(
  fr: DeckFrame,
  section: string | undefined,
  page: number | null
): string | null {
  const words = (section ?? "").trim();
  if (!fr.eyebrow.on || !words) return null;
  const numbered =
    fr.eyebrow.number === "page" && page !== null ? `${pad2(page)} / ${words}` : words;
  return fr.eyebrow.upper ? numbered.toUpperCase() : numbered;
}

/**
 * A small label in the frame's eyebrow style (the takeaways' and so-what's labels too): its case, weight and letter
 * spacing, the spacing held so the label still fits `w` (tracking is not measured: each character adds it).
 */
export function frameLabel(
  f: Frame,
  box: { x: number; y: number; w: number; h: number },
  text: string,
  size: number,
  color: Color,
  valign: "top" | "middle" = "top"
) {
  const fr = f.p.frame!;
  const words = fr.eyebrow.upper ? text.toUpperCase() : text;
  const n = Math.max(1, [...words].length);
  const natural = measure(words, size, fr.eyebrow.bold);
  const room = Math.max(0, (box.w - natural) / n);
  const tracking = Math.max(0, Math.min(fr.eyebrow.tracking, room));
  // The text is measured in the room left once the spacing is counted, then drawn in the whole box, so PowerPoint
  // (which adds the spacing) never wraps it.
  const el = textBox(
    f,
    { ...box, w: Math.max(1, box.w - tracking * n) },
    plainRuns(words, fr.eyebrow.bold),
    {
      size,
      bold: fr.eyebrow.bold,
      color,
      valign,
      maxLines: 1,
      ...(tracking ? { tracking: +tracking.toFixed(2) } : {}),
      trim: true,
    }
  );
  el.box = { ...el.box, w: box.w };
}

/* ── a content slide's furniture ────────────────────────────────────── */

/** Where the headline sits: under the label row, lower when a hairline runs between them. */
function headlineBox(fr: DeckFrame) {
  const fu = FURNITURE.headline;
  return fr.rule === "header" ? { ...fu, y: fu.y + 6 } : fu;
}

/** The frame's furniture on a content slide: rule, label, headline, divider, so-what, sources, footer. */
export function frameFurniture(
  f: Frame,
  ctx: LayoutContext,
  headline: RText,
  sowhat: RText | null,
  source: string
) {
  const p = f.p;
  const fr = p.frame!;
  const fu = FURNITURE;
  if (fr.rule === "top") rect(f, { x: 0, y: 0, w: SLIDE_W, h: fr.ruleWeight }, fr.ruleInk);
  if (fr.rule === "side") rect(f, { x: 0, y: 0, w: fr.ruleWeight, h: SLIDE_H }, fr.ruleInk);
  if (fr.rule === "dash") rect(f, fu.accentRule, fr.ruleInk);
  const label = eyebrowLabel(fr, ctx.section, ctx.page);
  if (label) frameLabel(f, fu.eyebrow, label, TYPE.eyebrow, p.eyebrowInk);
  if (fr.rule === "header")
    hline(
      f,
      fu.headline.x,
      fu.headline.x + fu.headline.w,
      fu.headline.y + 1,
      fr.ruleInk,
      fr.ruleWeight
    );
  // The headline: the analyst's words in the template's title type (font, weight, size, case), held to two lines.
  const hb = headlineBox(fr);
  const runs = f.runs(headline, fr.title.bold);
  textBox(f, hb, fr.title.upper ? runs.map((r) => ({ ...r, text: r.text.toUpperCase() })) : runs, {
    size: fr.title.size,
    bold: fr.title.bold,
    color: p.titleInk,
    maxLines: 2,
    what: "Headline",
    ...(fr.title.font ? { font: fr.title.font } : {}),
    ...(fr.title.measureFont ? { measureFont: fr.title.measureFont } : {}),
  });
  if (fr.divider)
    hline(f, fu.headline.x, fu.headline.x + fu.headline.w, hb.y + hb.h + 6, fr.divider, 0.5);
  if (sowhat) {
    wordLimit(f, "So-what", sowhat, WORDS.sowhat);
    // The so-what stays (content); the frame styles it: the template's light fill, its label style, no classic bar.
    rect(f, fu.sowhat, p.tint);
    frameLabel(
      f,
      {
        x: fu.sowhatLabel.x - fu.sowhatBar,
        y: fu.sowhat.y,
        w: fu.sowhatLabel.w + fu.sowhatBar,
        h: fu.sowhat.h,
      },
      "So what",
      TYPE.panelLabel,
      p.eyebrowInk,
      "middle"
    );
    textBox(
      f,
      { x: fu.sowhatText.x, y: fu.sowhat.y, w: fu.sowhatText.w, h: fu.sowhat.h },
      f.runs(sowhat, true),
      {
        size: TYPE.sowhat,
        bold: true,
        color: p.titleInk,
        valign: "middle",
        maxLines: 1,
        what: "So-what",
      }
    );
  }
  if (source)
    textBox(f, fu.source, plainRuns(source), {
      size: TYPE.source,
      color: p.inkFaint,
      maxLines: 2,
      trim: true,
    });
  frameFooter(f, ctx);
}

/** The template's footer: its words (or the deck's title, when the template's footer is its own title) and page. */
export function frameFooter(f: Frame, ctx: LayoutContext, left = 48) {
  const p = f.p;
  const fr = p.frame!;
  if (fr.footer.rule) hline(f, left, 912, FURNITURE.footerRule, p.rule, 0.75);
  const words = fr.footer.text === "{title}" ? ctx.footer : fr.footer.text;
  if (words.trim())
    textBox(
      f,
      { x: left, y: FURNITURE.footer.y, w: 760 - left, h: FURNITURE.footer.h },
      plainRuns(words),
      {
        size: 9,
        color: p.inkFaint,
        maxLines: 1,
        trim: true,
      }
    );
  const page = pageLabel(fr.footer.page, ctx.page, ctx.pages);
  if (page)
    textBox(f, { x: 772, y: FURNITURE.footer.y, w: 140, h: FURNITURE.footer.h }, plainRuns(page), {
      size: 9,
      color: p.inkFaint,
      align: "right",
      maxLines: 1,
      trim: true,
    });
}

/* ── the cover ──────────────────────────────────────────────────────── */

const COVER = { x: 66, w: 828, eyebrowY: 108, titleY: 144 } as const;
/** Inside a split cover's panel: its margins. */
const PANEL_PAD = 36;

/** The template's cover: its ground (dark or light), its side bar, a tracked label, the title in its type, the date. */
export function frameCover(
  c: CoverInput,
  palette: DesignPalette,
  finish: (f: Frame) => SlideLayout
) {
  const f = new Frame(palette);
  const fr = palette.frame!;
  const cv = fr.cover;
  // The words' ground: a split cover's panel, else the page.
  const ground = cv.panel?.fill ?? cv.paper;
  const ink = readableOn(cv.ink, ground);
  const label = readableOn(cv.eyebrowInk, ground);
  const muted = (() => {
    const m = mix(ink, ground, 0.3);
    return contrast(m, ground) >= AA ? m : ink;
  })();
  const col = cv.panel
    ? { x: PANEL_PAD + 10, w: Math.round(cv.panel.w * SLIDE_W) - 2 * PANEL_PAD - 10 }
    : { x: COVER.x, w: COVER.w };
  rect(f, { x: 0, y: 0, w: SLIDE_W, h: SLIDE_H }, cv.paper);
  if (cv.panel)
    rect(f, { x: 0, y: 0, w: Math.round(cv.panel.w * SLIDE_W), h: SLIDE_H }, cv.panel.fill);
  if (cv.sideBar) rect(f, { x: 0, y: 0, w: cv.panel ? 4 : 10, h: SLIDE_H }, cv.sideBar);
  frameLabel(f, { x: col.x, y: COVER.eyebrowY, w: col.w, h: lineHeight(11) }, c.kind, 11, label);
  const titleRuns = plainRuns(fr.title.upper ? c.title.toUpperCase() : c.title, fr.title.bold);
  // A split cover's narrow panel takes the title on up to four lines; a title that needs more steps its size down
  // (to 24 on a full cover, 20 in a panel) before it is shortened.
  const most = cv.panel ? 4 : 2;
  const floor = cv.panel ? 20 : 24;
  const count = (size: number) => {
    const n = () => linesFor(titleRuns, col.w, size);
    return fr.title.measureFont ? withFont(fr.title.measureFont, n) : n();
  };
  let size = cv.titleSize;
  while (size > floor && count(size) > most) size -= 2;
  const lines = Math.min(most, count(size));
  textBox(f, { x: col.x, y: COVER.titleY, w: col.w, h: lines * lineHeight(size) }, titleRuns, {
    size,
    bold: fr.title.bold,
    color: ink,
    maxLines: most,
    trim: true,
    ...(fr.title.font ? { font: fr.title.font } : {}),
    ...(fr.title.measureFont ? { measureFont: fr.title.measureFont } : {}),
  });
  const y = COVER.titleY + lines * lineHeight(size) + 12;
  if (c.subtitle)
    textBox(
      f,
      { x: col.x, y, w: Math.min(640, col.w), h: 3 * lineHeight(TYPE.lede) },
      plainRuns(c.subtitle),
      {
        size: TYPE.lede,
        color: muted,
        maxLines: cv.panel ? 3 : 2,
        trim: true,
      }
    );
  rect(f, { x: col.x, y: 436, w: 86, h: 2 }, label);
  textBox(f, { x: col.x, y: 452, w: Math.min(560, col.w), h: 16 }, plainRuns(c.date), {
    size: 11,
    color: muted,
    maxLines: 1,
    trim: true,
  });
  // The slide's own background is the cover's ground (the file's slide background, the screen's page).
  return { ...finish(f), paper: cv.paper };
}
