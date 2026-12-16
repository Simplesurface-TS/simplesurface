/**
 * The layout: a resolved storyboard slide → positioned, measured elements (DESIGN-LIBRARY §2.7,
 * §3). Pure and deterministic: no DOM; every line of text is wrapped here with Arial's widths, so
 * the screen and the .pptx break lines in the same places. Anything that does not fit is reported
 * (check V6), never shrunk: only a KPI value may step down (28 → 24 → 20).
 *
 * Code-made text (the eyebrow, the source line, the footer) is trimmed to its space; the model's
 * words never are.
 */

import { drawBlock } from "./blocks.js";
import { frameCover, frameFooter, frameFurniture, frameLabel } from "./deck-frame.js";
import { mix } from "./elements.js";
import type { Color, El } from "./elements.js";
import {
  Frame,
  exhibitHeader,
  hline,
  linesFor,
  plainRuns,
  rect,
  textBox,
  wordLimit,
  type DesignPalette,
} from "./frame.js";
import {
  BODY_BOTTOM,
  BODY_TOP,
  FURNITURE,
  OPENER,
  PANEL,
  REGION_W,
  REGION_X,
  SLIDE_H,
  SLIDE_W,
  TYPE,
  lineHeight,
  type Box,
  type RegionId,
} from "./geometry.js";
import { WORDS, fitsRegion } from "./library.js";
import { withFont } from "./metrics.js";
import type { Resolved } from "./numbers.js";
import { numsOf, wordCount, type BlockData, type RText, type ResolvedSlide } from "./resolve.js";

export type { DesignPalette } from "./frame.js";
export { exhibitHeader };

export interface LayoutContext {
  palette: DesignPalette;
  /** "Market size and growth · Consulting market analysis" */
  eyebrow: string;
  /** The report's title, in the footer. */
  footer: string;
  page: number | null;
  /**
   * Lab frame only (DesignPalette.frame): the slide's section label, the frame's eyebrow ("Stakeholder map"), and the
   * deck's page count, for a page number written "02 / 11". A palette without a frame reads neither.
   */
  section?: string;
  pages?: number;
  /** The source line for the numbers a slide shows (built by the caller from their sources). */
  sourceFor: (keys: readonly string[]) => string;
  /** The page a section starts on (the executive summary's pointers). */
  pageOf?: (section: string) => number | null;
  /** Print the check marks: "*" after a figure to check and the "To check" footnote. Absent means
   *  true (the screen); the downloaded file is laid out with false. */
  marks?: boolean;
}

export interface SlideLayout {
  elements: El[];
  /** Text that does not fit its space (check V6). */
  overflow: string[];
  /** What code noticed and handled (a waterfall's steps that do not add up). */
  notes: string[];
  /** Every engine number on the slide. */
  keys: string[];
  /** Every worked-out figure on the slide (the caller shows each as a value of its own). */
  calcs: Resolved[];
  /** The font the slide is set in (the theme's); absent means Arial (DEFAULT_SLIDE_FONT). */
  font?: string;
  /** The slide's background (the theme's paper); absent in a layout saved before the theme, which was white. */
  paper?: Color;
}

/* ── Furniture ─────────────────────────────────────────────────────── */

function footer(f: Frame, ctx: LayoutContext, left = 48) {
  if (f.p.frame) return frameFooter(f, ctx, left);
  const p = f.p;
  hline(f, left, 912, FURNITURE.footerRule, p.rule, 0.75);
  textBox(
    f,
    { x: left, y: FURNITURE.footer.y, w: 700 - left - 10, h: FURNITURE.footer.h },
    plainRuns(ctx.footer),
    {
      size: 9,
      color: p.inkFaint,
      maxLines: 1,
      trim: true,
    }
  );
  textBox(
    f,
    { x: 700, y: FURNITURE.footer.y, w: 170, h: FURNITURE.footer.h },
    plainRuns("simplesurface", true),
    {
      size: 9,
      bold: true,
      color: p.titleInk,
      align: "right",
      maxLines: 1,
      trim: true,
    }
  );
  if (ctx.page !== null)
    textBox(
      f,
      { x: 876, y: FURNITURE.footer.y, w: 36, h: FURNITURE.footer.h },
      plainRuns(String(ctx.page), true),
      {
        size: 9,
        bold: true,
        color: p.ink,
        align: "right",
        maxLines: 1,
        trim: true,
      }
    );
}

function furniture(
  f: Frame,
  ctx: LayoutContext,
  headline: RText,
  sowhat: RText | null,
  source: string
) {
  if (f.p.frame) return frameFurniture(f, ctx, headline, sowhat, source);
  const p = f.p;
  const fu = FURNITURE;
  rect(f, fu.accentRule, p.accent);
  textBox(f, fu.eyebrow, plainRuns(ctx.eyebrow.toUpperCase(), true), {
    size: TYPE.eyebrow,
    bold: true,
    color: p.eyebrowInk,
    maxLines: 1,
    tracking: 1,
    trim: true,
  });
  // The headline is held to its two lines, not to a word count: a title the analyst signed off is built as written
  // whenever it fits (sprint B, 10 Nov; api slide-maker/repair.ts headlineFits).
  textBox(f, fu.headline, f.runs(headline, true), {
    size: TYPE.headline,
    bold: true,
    color: p.titleInk,
    maxLines: 2,
    what: "Headline",
  });
  if (sowhat) {
    wordLimit(f, "So-what", sowhat, WORDS.sowhat);
    rect(f, fu.sowhat, p.tint);
    rect(f, { x: fu.sowhat.x, y: fu.sowhat.y, w: fu.sowhatBar, h: fu.sowhat.h }, p.accent);
    textBox(
      f,
      { x: fu.sowhatLabel.x, y: fu.sowhat.y, w: fu.sowhatLabel.w, h: fu.sowhat.h },
      plainRuns("SO WHAT", true),
      {
        size: TYPE.panelLabel,
        bold: true,
        color: p.eyebrowInk,
        valign: "middle",
        maxLines: 1,
        tracking: 1,
        trim: true,
      }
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
  footer(f, ctx);
}

/* ── Skeletons ─────────────────────────────────────────────────────── */

const SMALL: BlockData["type"][] = ["kpi_tiles", "donut"];

/** Where `two` puts its blocks: a small block (tiles, a donut) in a third beside two thirds, else halves. */
export function twoRegions(
  a: BlockData["type"],
  b: BlockData["type"]
): [RegionId, RegionId, Box["x"], Box["x"]] | null {
  const third = REGION_W.one_third;
  const gutter = REGION_X.one_third - (REGION_X.two_thirds + REGION_W.two_thirds);
  if (SMALL.includes(b) && fitsRegion(a, "two_thirds"))
    return ["two_thirds", "one_third", REGION_X.two_thirds, REGION_X.one_third];
  if (SMALL.includes(a) && fitsRegion(b, "two_thirds"))
    return ["one_third", "two_thirds", REGION_X.full, REGION_X.full + third + gutter];
  if (fitsRegion(a, "half") && fitsRegion(b, "half"))
    return ["half", "half", REGION_X.half_left, REGION_X.half_right];
  return null;
}

/** The region each block of a slide sits in (V1 checks every block fits its region). */
export function regionsOf(s: Pick<ResolvedSlide, "skeleton" | "blocks">): RegionId[] | null {
  switch (s.skeleton) {
    case "panel":
      return ["two_thirds"];
    case "full":
      return ["full"];
    case "summary":
      return ["one_third"];
    case "two": {
      const [a, b] = s.blocks;
      if (!a || !b) return null;
      const r = twoRegions(a.type, b.type);
      return r ? [r[0], r[1]] : null;
    }
  }
}

function takeawayPanel(f: Frame, s: ResolvedSlide, bottom: number) {
  const p = f.p;
  const P = { x: REGION_X.one_third, y: BODY_TOP, w: REGION_W.one_third };
  const inner = P.w - 2 * PANEL.pad;
  const size = TYPE.body;
  const bg = rect(f, { x: P.x, y: P.y, w: P.w, h: 0 }, p.tint);
  // Lab frame: the panel stays (content) in the template's light fill and its label style, without classic's bar.
  if (!p.frame) rect(f, { x: P.x, y: P.y, w: P.w, h: PANEL.rule }, p.accent);
  let y = P.y + PANEL.rule + PANEL.pad;
  if (p.frame)
    frameLabel(
      f,
      { x: P.x + PANEL.pad, y, w: inner, h: PANEL.labelH },
      "Key takeaways",
      TYPE.panelLabel,
      p.eyebrowInk
    );
  else
    textBox(
      f,
      { x: P.x + PANEL.pad, y, w: inner, h: PANEL.labelH },
      plainRuns("KEY TAKEAWAYS", true),
      {
        size: TYPE.panelLabel,
        bold: true,
        color: p.eyebrowInk,
        maxLines: 1,
        tracking: 1,
        trim: true,
      }
    );
  y += PANEL.labelH + 6;
  let total = 0;
  s.takeaways.forEach((t, i) => {
    wordLimit(f, `Takeaway ${i + 1} lead`, t.lead, WORDS.takeawayLead);
    wordLimit(f, `Takeaway ${i + 1}`, t.text, WORDS.takeaway);
    total += wordCount(t.lead) + wordCount(t.text);
    const lead = /[.:!?]$/.test(t.lead.trim()) ? `${t.lead.trim()} ` : `${t.lead.trim()}. `;
    const runs = [{ text: lead, bold: true }, ...f.runs(t.text)];
    const n = Math.min(linesFor(runs, inner, size), 4);
    const h = n * lineHeight(size);
    textBox(f, { x: P.x + PANEL.pad, y, w: inner, h: Math.max(h, lineHeight(size)) }, runs, {
      size,
      color: p.ink,
      maxLines: 4,
      what: `Takeaway ${i + 1}`,
    });
    y += h + PANEL.gap;
  });
  if (s.sowhat) {
    const all = total + wordCount(s.sowhat);
    if (all > WORDS.takeawaysTotal)
      f.overflow(`Takeaways and so-what have ${all} words (at most ${WORDS.takeawaysTotal})`);
  }
  const h = y - PANEL.gap + PANEL.pad - P.y;
  bg.box = { ...bg.box, h: +Math.min(h, bottom - P.y).toFixed(2) };
  if (h > bottom - P.y + 0.5) f.overflow("The takeaways are taller than their panel");
}

function notesUnder(f: Frame, notes: RText[], boxes: Box[]): Box[] {
  if (!notes.some((n) => n.length)) return boxes;
  const h = 2 * lineHeight(TYPE.label) + 6;
  return boxes.map((b, i) => {
    const n = notes[i];
    if (n && n.length) {
      wordLimit(f, `Note ${i + 1}`, n, WORDS.note);
      textBox(f, { x: b.x, y: b.y + b.h - h + 6, w: b.w, h: h - 6 }, f.runs(n), {
        size: TYPE.label,
        color: f.p.inkMuted,
        italic: true,
        maxLines: 2,
        what: `Note ${i + 1}`,
      });
    }
    return { ...b, h: b.h - h };
  });
}

function findings(f: Frame, s: ResolvedSlide, R: Box, ctx: LayoutContext) {
  const p = f.p;
  const size = 12;
  const pointerW = 40;
  const markW = 16;
  const textW = R.w - markW - pointerW - 8;
  let y = R.y;
  s.findings.forEach((fd, i) => {
    wordLimit(f, `Finding ${i + 1} lead`, fd.lead, WORDS.findingLead);
    wordLimit(f, `Finding ${i + 1}`, fd.text, WORDS.finding);
    const lead = /[.:!?]$/.test(fd.lead.trim()) ? `${fd.lead.trim()} ` : `${fd.lead.trim()}. `;
    const runs = [{ text: lead, bold: true }, ...f.runs(fd.text)];
    const n = Math.min(linesFor(runs, textW, size), 3);
    const h = n * lineHeight(size);
    rect(f, { x: R.x, y: y + 4.5, w: 6, h: 6 }, p.accent);
    textBox(f, { x: R.x + markW, y, w: textW, h }, runs, {
      size,
      color: p.ink,
      maxLines: 3,
      what: `Finding ${i + 1}`,
    });
    const page = fd.section ? (ctx.pageOf?.(fd.section) ?? null) : null;
    if (page !== null)
      textBox(
        f,
        { x: R.x + R.w - pointerW, y: y + 1, w: pointerW, h: lineHeight(TYPE.label) },
        plainRuns(`p. ${page}`),
        {
          size: TYPE.label,
          color: p.inkMuted,
          align: "right",
          maxLines: 1,
          trim: true,
        }
      );
    y += h + 9;
    if (i < s.findings.length - 1) hline(f, R.x + markW, R.x + R.w, y - 4.5, p.rule, 0.5);
  });
  if (y - 9 > R.y + R.h + 0.5) f.overflow("The findings are taller than their space");
}

/** Every number a resolved slide shows. */
export function numbersOf(s: ResolvedSlide): Resolved[] {
  const out: Resolved[] = [...numsOf(s.headline)];
  for (const t of s.takeaways) out.push(...numsOf(t.text));
  if (s.sowhat) out.push(...numsOf(s.sowhat));
  for (const n of s.notes) out.push(...numsOf(n));
  for (const fd of s.findings) out.push(...numsOf(fd.text));
  for (const b of s.blocks) out.push(...blockNumbers(b));
  return out;
}

export function blockNumbers(b: BlockData): Resolved[] {
  const vals = (xs: (Resolved | null | undefined)[]) => xs.filter((x): x is Resolved => !!x);
  switch (b.type) {
    case "column":
    case "line":
    case "stacked":
    case "area":
      return vals(b.series.flatMap((s) => s.values));
    case "combo":
      return vals([...b.bars, b.line].flatMap((s) => s.values));
    case "bar_ranked":
      return [...b.items.map((i) => i.value), ...(b.gap ? [b.gap] : [])];
    case "donut":
      return b.parts.map((i) => i.value);
    case "waterfall":
      return vals([b.start.value, ...b.steps.map((s) => s.value), b.end?.value]);
    case "scatter":
      return vals(b.items.flatMap((i) => [i.x, i.y, i.size]));
    case "table":
      return b.rows.flatMap((r) =>
        r.cells.flatMap((c) =>
          c.kind === "num" ? [c.value] : c.kind === "text" ? numsOf(c.text) : []
        )
      );
    case "kpi_tiles":
      return vals(b.tiles.flatMap((t) => [t.value, t.delta]));
    case "points":
      return b.items.flatMap((i) => numsOf(i.text));
    case "two_sided":
      return [...b.left.items, ...b.right.items].flatMap((i) => numsOf(i.text));
    case "timeline":
      return b.events.flatMap((e) => numsOf(e.text));
    case "flow":
      return b.stages.flatMap((s) => [...numsOf(s.text), ...(s.value ? [s.value] : [])]);
    case "matrix_2x2":
      return [];
    case "profile":
      return [...b.figures.map((x) => x.value), ...b.facts.flatMap((x) => numsOf(x.text))];
  }
}

function finish(f: Frame, nums: Resolved[]): SlideLayout {
  const all = [...nums, ...f.calcs];
  const keys = [...new Set(all.flatMap((r) => r.refs))];
  const calcs = [
    ...new Map(all.filter((r) => r.kind === "calc" && r.key).map((r) => [r.key!, r])).values(),
  ];
  return {
    elements: f.els,
    overflow: f.over,
    notes: f.notes,
    keys,
    calcs,
    ...(f.p.font ? { font: f.p.font } : {}),
    paper: f.p.paper,
  };
}

/** One content slide (panel, full, two or summary), laid out and measured in the theme's font. */
export function layoutSlide(s: ResolvedSlide, ctx: LayoutContext): SlideLayout {
  return withFont(ctx.palette.measureFont ?? ctx.palette.font, () => layoutSlideIn(s, ctx));
}

function layoutSlideIn(s: ResolvedSlide, ctx: LayoutContext): SlideLayout {
  const f = new Frame(ctx.palette, ctx.marks !== false);
  const nums = numbersOf(s);
  const keys = [...new Set(nums.flatMap((r) => r.refs))];
  const checkNote = f.marks && nums.some((r) => r.check) ? " * To check: marked figures." : "";
  // Worked-out figures' keys ("calc:growth(…)") ride along, so the source line can say they are calculated.
  const calcKeys = nums.filter((r) => r.kind === "calc" && r.key).map((r) => r.key!);
  const source = `${ctx.sourceFor([...keys, ...new Set(calcKeys)])}${checkNote}`.trim();
  furniture(f, ctx, s.headline, s.sowhat, source);
  const bottom = s.sowhat ? BODY_BOTTOM.withSowhat : BODY_BOTTOM.plain;
  const h = bottom - BODY_TOP;
  const [a, b] = s.blocks;
  switch (s.skeleton) {
    case "panel":
      if (a)
        drawBlock(
          f,
          a,
          { x: REGION_X.two_thirds, y: BODY_TOP, w: REGION_W.two_thirds, h },
          "two_thirds"
        );
      takeawayPanel(f, s, bottom);
      break;
    case "full":
      if (a) drawBlock(f, a, { x: REGION_X.full, y: BODY_TOP, w: REGION_W.full, h }, "full");
      break;
    case "two": {
      if (!a || !b) break;
      const r = twoRegions(a.type, b.type);
      if (!r) break;
      const boxes = notesUnder(f, s.notes, [
        { x: r[2], y: BODY_TOP, w: REGION_W[r[0]], h },
        { x: r[3], y: BODY_TOP, w: REGION_W[r[1]], h },
      ]);
      drawBlock(f, a, boxes[0]!, r[0]);
      drawBlock(f, b, boxes[1]!, r[1]);
      break;
    }
    case "summary":
      findings(f, s, { x: REGION_X.two_thirds, y: BODY_TOP, w: REGION_W.two_thirds, h }, ctx);
      if (a)
        drawBlock(
          f,
          a,
          { x: REGION_X.one_third, y: BODY_TOP, w: REGION_W.one_third, h },
          "one_third"
        );
      break;
  }
  return finish(f, nums);
}

/* ── Code-made pages: cover, contents, opener ──────────────────────── */

export interface CoverInput {
  /** "Consulting market analysis" */
  title: string;
  /** "North America and Europe" */
  subtitle: string;
  /** "Market report" */
  kind: string;
  /** "28 September 2026" */
  date: string;
}

/** The cover eyebrow's column: clear of the dark panel on the right with its letter spacing counted. */
const COVER_EYEBROW_W = 460;

export function layoutCover(c: CoverInput, palette: DesignPalette): SlideLayout {
  return withFont(palette.measureFont ?? palette.font, () => layoutCoverIn(c, palette));
}

function layoutCoverIn(c: CoverInput, palette: DesignPalette): SlideLayout {
  if (palette.frame) return frameCover(c, palette, (f) => finish(f, []));
  const f = new Frame(palette);
  const p = palette;
  rect(f, { x: 0, y: 0, w: SLIDE_W, h: SLIDE_H }, p.paper);
  rect(f, { x: 0, y: 0, w: 10, h: SLIDE_H }, p.band);
  rect(f, { x: SLIDE_W - 280, y: 0, w: 280, h: SLIDE_H }, p.band);
  f.add({
    kind: "shape",
    shape: "diamond",
    box: { x: SLIDE_W - 205, y: 170, w: 150, h: 150 },
    fill: p.accent,
  });
  f.add({
    kind: "shape",
    shape: "diamond",
    box: { x: SLIDE_W - 125, y: 290, w: 150, h: 150 },
    fill: mix(p.band, p.accent, 0.35),
  });
  textBox(f, { x: 72, y: 50, w: 300, h: 16 }, plainRuns("simplesurface", true), {
    size: 12,
    bold: true,
    color: p.titleInk,
    maxLines: 1,
    trim: true,
  });
  // The eyebrow is spaced out (tracking), which the width measure does not count: it wraps in a narrower column than
  // the title's, to at most two lines, then is shortened at a word with an ellipsis. It grows upward from the title.
  const eyebrow = plainRuns(c.kind.toUpperCase(), true);
  const eyebrowLines = Math.min(2, linesFor(eyebrow, COVER_EYEBROW_W, 11));
  const eyebrowH = eyebrowLines * lineHeight(11);
  const eyebrowY = 168 + lineHeight(11) - eyebrowH;
  rect(f, { x: 72, y: eyebrowY - 18, w: 40, h: 4 }, p.accent);
  textBox(f, { x: 72, y: eyebrowY, w: COVER_EYEBROW_W, h: eyebrowH }, eyebrow, {
    size: 11,
    bold: true,
    color: p.eyebrowInk,
    maxLines: 2,
    tracking: 1,
    trim: true,
  });
  const titleLines = Math.min(2, linesFor(plainRuns(c.title, true), 560, TYPE.cover));
  textBox(
    f,
    { x: 72, y: 190, w: 560, h: titleLines * lineHeight(TYPE.cover) },
    plainRuns(c.title, true),
    {
      size: TYPE.cover,
      bold: true,
      color: p.titleInk,
      maxLines: 2,
      trim: true,
    }
  );
  const y = 190 + titleLines * lineHeight(TYPE.cover) + 8;
  if (c.subtitle)
    textBox(f, { x: 72, y, w: 560, h: 2 * lineHeight(TYPE.lede) }, plainRuns(c.subtitle), {
      size: TYPE.lede,
      color: p.inkMuted,
      maxLines: 2,
      trim: true,
    });
  textBox(
    f,
    { x: 72, y: SLIDE_H - 60, w: 560, h: 16 },
    plainRuns(`${c.date} · Prepared with Simplesurface`),
    {
      size: 11,
      color: p.inkFaint,
      maxLines: 1,
      trim: true,
    }
  );
  return finish(f, []);
}

export interface OpenerInput {
  number: number;
  title: string;
  lede: RText | null;
  /** The section's slide headlines, in order. */
  headlines: string[];
}

export function layoutOpener(o: OpenerInput, ctx: LayoutContext): SlideLayout {
  return withFont(ctx.palette.measureFont ?? ctx.palette.font, () => layoutOpenerIn(o, ctx));
}

function layoutOpenerIn(o: OpenerInput, ctx: LayoutContext): SlideLayout {
  const f = new Frame(ctx.palette, ctx.marks !== false);
  const p = ctx.palette;
  const O = OPENER;
  rect(f, O.picture, p.band);
  f.add({
    kind: "shape",
    shape: "diamond",
    box: { x: 96, y: 190, w: 160, h: 160 },
    fill: p.accent,
  });
  f.add({
    kind: "shape",
    shape: "diamond",
    box: { x: 176, y: 300, w: 120, h: 120 },
    fill: mix(p.band, p.accent, 0.35),
  });
  textBox(f, O.number, plainRuns(String(o.number).padStart(2, "0"), true), {
    size: TYPE.cover,
    bold: true,
    color: p.accent,
    maxLines: 1,
    trim: true,
  });
  textBox(f, O.title, plainRuns(o.title, true), {
    size: TYPE.cover,
    bold: true,
    color: p.titleInk,
    maxLines: 2,
    trim: true,
  });
  if (o.lede && o.lede.length) {
    wordLimit(f, "Lede", o.lede, WORDS.lede);
    textBox(f, O.lede, f.runs(o.lede), {
      size: TYPE.lede,
      color: p.ink,
      maxLines: 2,
      what: "Lede",
    });
  }
  if (o.headlines.length) {
    const L = O.list;
    textBox(f, { x: L.x, y: L.y, w: L.w, h: 14 }, plainRuns("IN THIS SECTION", true), {
      size: TYPE.panelLabel,
      bold: true,
      color: p.eyebrowInk,
      maxLines: 1,
      tracking: 1,
      trim: true,
    });
    let y = L.y + 20;
    const bottom = L.y + L.h;
    const size = TYPE.body;
    for (let i = 0; i < o.headlines.length; i++) {
      const runs = plainRuns(o.headlines[i]!);
      const n = Math.min(2, linesFor(runs, L.w - 16, size));
      const h = n * lineHeight(size);
      const rest = o.headlines.length - i;
      if (y + h > bottom - (rest > 1 ? lineHeight(size) + 4 : 0)) {
        textBox(
          f,
          { x: L.x + 16, y, w: L.w - 16, h: lineHeight(size) },
          plainRuns(`and ${rest} more ${rest === 1 ? "slide" : "slides"}`),
          {
            size,
            color: p.inkMuted,
            maxLines: 1,
            trim: true,
          }
        );
        break;
      }
      rect(f, { x: L.x, y: y + 4, w: 5, h: 5 }, p.accent);
      textBox(f, { x: L.x + 16, y, w: L.w - 16, h }, runs, {
        size,
        color: p.ink,
        maxLines: 2,
        trim: true,
      });
      y += h + 5;
    }
  }
  footer(f, ctx, O.list.x);
  return finish(f, o.lede ? numsOf(o.lede) : []);
}
