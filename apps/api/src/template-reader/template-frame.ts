/**
 * Lab-only: the uploaded template's FRAME, read by code from the .pptx: what makes a slide read as the template and not
 * as ours in its colours. Per content slide, from the shapes it paints (positions as fractions of the slide, sizes on a
 * 960-point-wide slide so a 1440-wide deck reads on the same scale):
 *
 *   title     the largest run in the top third that has words (a KPI's "65%" is not a title): its typeface, weight
 *             (light by the face's name, bold by b="1"), size, case, colour
 *   eyebrow   the small label right above the title: its letter spacing (spc), case, weight, colour, and how it numbers
 *             ("01 · ENGAGEMENT" by section, "03 / Scale" by page)
 *   rules     a bar across the top edge, a hairline under the label row (Genspark paints it as a picture), a short dash
 *             above the label, a hairline under the title, a hairline above the footer
 *   ground    the page colour (p:bg, or a full-slide fill), so a dark template reads as dark
 *   footer    the words repeated bottom left, and the page number's form ("02 / 28", "2")
 *   cover     slide 1: its ground, its title's size, a bar down the left edge, its label colour
 *
 * Each field is the majority over the content slides, with where it came from. The tokens ride the lab record
 * (LabTemplateRecord.frame) into a lab Make, where labFrameOf turns them into the DeckFrame the layout draws
 * (packages/shared design/deck-frame.ts). A record without them, or a normal deck, draws classic.
 */

import { strFromU8, unzipSync } from "fflate";
import {
  contrast,
  hasWidthTable,
  inkOn,
  type DeckFrame,
  type DesignPalette,
  type EyebrowNumber,
  type PageFormat,
} from "@simplesurface/shared/design";
import { closestMeasuredFont, hexOf } from "./template-look.js";
import type { LibrarySlide } from "./lab-structure.js";

/** The record's frame tokens carry this; tokens without it draw classic furniture. */
export const FRAME_VERSION = "1";

const MAX_PART_BYTES = 4 * 1024 * 1024;
const MAX_SLIDES = 80;
/** The size the frame is measured on: our slide's width. */
const OUR_W = 960;

type Run = {
  text: string;
  /** Points on a 960-wide slide. */
  size: number;
  bold: boolean;
  /** Letter spacing in points on a 960-wide slide. */
  tracking: number;
  /** cap="all", or every letter written in capitals. */
  upper: boolean;
  colour: string | null;
  font: string | null;
};

type Shape = {
  kind: "sp" | "pic" | "cxnSp";
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string | null;
  runs: Run[];
  text: string;
};

/** What one slide's frame shows. */
export type SlideFrame = {
  n: number;
  paper: string | null;
  title: {
    text: string;
    size: number;
    bold: boolean;
    light: boolean;
    font: string | null;
    colour: string | null;
    upper: boolean;
    y: number;
  } | null;
  eyebrow: {
    text: string;
    size: number;
    bold: boolean;
    tracking: number;
    upper: boolean;
    colour: string | null;
    number: EyebrowNumber;
    /** The label without its number ("ENGAGEMENT" of "01 · ENGAGEMENT"). */
    label: string;
  } | null;
  topRule: { weight: number; colour: string | null } | null;
  headerRule: { colour: string | null } | null;
  dash: string | null;
  divider: string | null;
  footerRule: boolean;
  footerText: string | null;
  page: PageSeen | null;
  /** A bar down the left edge: its fill ("picture" when it is drawn as one) and width in points. */
  sideBar: { colour: string; weight: number } | null;
  /** A cover's full-height panel from the left edge (a split cover): its fill and width as a share of the slide. */
  panel: { colour: string; w: number } | null;
  bodySize: number | null;
};

export type TemplateFrame = {
  /** Flat string tokens the lab record carries (frameV + the fields below). */
  tokens: Record<string, string>;
  /** One line per token: where it came from. */
  reasons: Record<string, string>;
  /** Each content slide's own section label as written (by template slide number): "01 · ENGAGEMENT". */
  labels: Record<string, string>;
  /** Per-slide observations (the lab page and the study table). */
  slides: SlideFrame[];
};

/* ── reading shapes ──────────────────────────────────────────────── */

const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

function runsOf(xml: string, scale: number): Run[] {
  const out: Run[] = [];
  for (const r of xml.matchAll(/<a:r>([\s\S]*?)<\/a:r>/g)) {
    const body = r[1]!;
    const text = decode([...body.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(""));
    if (!text.trim()) continue;
    const rpr = /<a:rPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:rPr>)/.exec(body)?.[0] ?? "";
    const head = rpr.slice(0, rpr.indexOf(">") + 1);
    const size = (Number(attr(head, "sz") ?? 0) / 100) * scale;
    const letters = text.replace(/[^\p{L}]/gu, "");
    out.push({
      text,
      size,
      bold: attr(head, "b") === "1",
      tracking: (Number(attr(head, "spc") ?? 0) / 100) * scale,
      upper:
        attr(head, "cap") === "all" || (letters.length >= 2 && letters === letters.toUpperCase()),
      colour: hexOf(/<a:solidFill>\s*<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/.exec(rpr)?.[1]),
      font: /<a:latin\b[^>]*\btypeface="([^"]*)"/.exec(rpr)?.[1]?.trim() || null,
    });
  }
  return out;
}

/** The shapes a slide paints, flat (a group's children at their own offsets: good enough for a frame). */
function shapesOf(xml: string, W: number, H: number, scale: number): Shape[] {
  const out: Shape[] = [];
  for (const m of xml.matchAll(/<p:(sp|pic|cxnSp)\b[\s\S]*?<\/p:\1>/g)) {
    const s = m[0];
    const off = /<a:off x="(-?\d+)" y="(-?\d+)"\/>/.exec(s);
    const ext = /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(s);
    if (!off || !ext) continue;
    const spPr = /<p:spPr>([\s\S]*?)<\/p:spPr>/.exec(s)?.[1] ?? "";
    const noLine = spPr.replace(/<a:ln\b[\s\S]*?<\/a:ln>/g, "");
    const solid = hexOf(
      /<a:solidFill>\s*<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/.exec(noLine)?.[1]
    );
    // A drawn line (prstGeom line, or a connector) is a rule in its line colour.
    const isLine = m[1] === "cxnSp" || /<a:prstGeom\b[^>]*\bprst="line"/.test(spPr);
    const stroke = isLine
      ? hexOf(/<a:ln\b[\s\S]*?<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/.exec(spPr)?.[1])
      : null;
    const fill = solid ?? stroke;
    const runs = runsOf(s, scale);
    out.push({
      kind: m[1] as Shape["kind"],
      x: Number(off[1]) / W,
      y: Number(off[2]) / H,
      w: Number(ext[1]) / W,
      h: Number(ext[2]) / H,
      fill,
      runs,
      text: runs
        .map((r) => r.text)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    });
  }
  return out;
}

function backgroundOf(xml: string, shapes: Shape[]): string | null {
  const bg = /<p:bg>([\s\S]*?)<\/p:bg>/.exec(xml)?.[1];
  const solid = bg ? hexOf(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/.exec(bg)?.[1]) : null;
  if (solid) return solid;
  const full = shapes.find((s) => s.kind === "sp" && s.fill && s.w >= 0.98 && s.h >= 0.98);
  return full?.fill ?? null;
}

/** A page number as written: "02 / 28" (padded), "2 / 28", "2"; "10 / 28" could be either ("NN|N / N"). */
type PageSeen = PageFormat | "NN|N / N";

function pageFormatOf(text: string): PageSeen | null {
  const t = text.trim();
  const m = /^(\d{1,3})\s*\/\s*\d{1,3}$/.exec(t);
  if (m) return /^0\d$/.test(m[1]!) ? "NN / NN" : m[1]!.length === 1 ? "N / N" : "NN|N / N";
  if (/^\d{1,3}$/.test(t)) return "N";
  return null;
}

// "01 · ENGAGEMENT", "03 / Scale", "02 TL;DR", "Slide 02 · Decision", "02 / 10 · Executive Summary".
const NUMBERED =
  /^(?:slide\s+)?(\d{1,2})(?:\s*\/\s*\d{1,3}(?=\s*[·•|:—–-]))?\s*(?:[·•./|:—–-]\s*|\s+)(\S[\s\S]*)$/i;
const words = (t: string) => (t.match(/\p{L}/gu) ?? []).length;
const thin = (s: Shape) => s.h <= 0.02 || s.w <= 0.012;
const isRuleShape = (s: Shape) => !s.text && (s.kind === "pic" || !!s.fill);

/** One slide's frame, read from its shapes. */
function slideFrameOf(xml: string, n: number, W: number, H: number): SlideFrame {
  const scale = OUR_W / (W / 12700);
  const shapes = shapesOf(xml, W, H, scale);
  const paper = backgroundOf(xml, shapes);
  // The title: the largest run with words in the top third (a KPI's "65%" or a decorative glyph is not a title).
  let title: SlideFrame["title"] = null;
  let titleShape: Shape | null = null;
  // A cover's title may sit lower (a third to two thirds down).
  const band = n === 1 ? 0.75 : 0.35;
  for (const s of shapes) {
    if (s.y > band || !s.runs.length) continue;
    for (const r of s.runs) {
      if (words(r.text) < 3 || r.size < 14) continue;
      if (
        !title ||
        r.size > title.size + 0.5 ||
        (Math.abs(r.size - title.size) <= 0.5 && s.y < title.y)
      ) {
        title = {
          text: s.text,
          size: Math.round(r.size * 10) / 10,
          bold: r.bold,
          light: /\b(light|thin|extralight|hairline)\b/i.test(r.font ?? ""),
          font: r.font,
          colour: r.colour,
          upper: r.upper,
          y: s.y,
        };
        titleShape = s;
      }
    }
  }
  // The eyebrow: the small label nearest above the title, left of centre.
  let eyebrow: SlideFrame["eyebrow"] = null;
  if (title && titleShape) {
    const cands = shapes
      .filter(
        (s) =>
          s !== titleShape &&
          s.runs.length > 0 &&
          s.x < 0.5 &&
          s.y < title!.y &&
          s.y + s.h <= title!.y + 0.03 &&
          words(s.text) >= 2 &&
          Math.max(...s.runs.map((r) => r.size)) <= Math.min(14, title!.size * 0.6) &&
          !pageFormatOf(s.text)
      )
      .sort((a, z) => z.y + z.h - (a.y + a.h) || a.x - z.x);
    const e = cands[0];
    if (e) {
      const r = e.runs[0]!;
      const m = NUMBERED.exec(e.text);
      const num = m ? Number(m[1]) : null;
      eyebrow = {
        text: e.text,
        size: Math.round(r.size * 10) / 10,
        bold: r.bold,
        tracking: Math.round(r.tracking * 10) / 10,
        upper: r.upper,
        colour: r.colour,
        // "03 / Scale" on slide 3 numbers by page; "01 · ENGAGEMENT" on slide 4 numbers by section.
        number: num === null ? "none" : Math.abs(num - n) <= 1 && num >= 2 ? "page" : "section",
        label: (m ? m[2]! : e.text).trim(),
      };
    }
  }
  const ruleShapes = shapes.filter((s) => isRuleShape(s) && thin(s));
  const top = ruleShapes.find((s) => s.y <= 0.01 && s.w >= 0.9 && s.h <= 0.02);
  const titleY = title?.y ?? 0.15;
  const header = ruleShapes.find(
    (s) =>
      s !== top && s.w >= 0.5 && s.h <= 0.004 && s.y > 0.02 && s.y < titleY && s.y > titleY - 0.12
  );
  const dash = ruleShapes.find(
    (s) => s.w <= 0.08 && s.w >= 0.015 && s.h <= 0.012 && s.y < titleY && s.y > 0.02
  );
  const divider = ruleShapes.find(
    (s) => s.w >= 0.5 && s.h <= 0.004 && s.y > titleY + 0.04 && s.y < titleY + 0.25
  );
  const footerRule = ruleShapes.some(
    (s) => s.w >= 0.5 && s.h <= 0.004 && s.y >= 0.85 && s.y <= 0.96
  );
  const side = shapes.find((s) => isRuleShape(s) && s.x <= 0.01 && s.w <= 0.025 && s.h >= 0.9);
  const panel = shapes.find(
    (s) =>
      s.kind === "sp" &&
      !!s.fill &&
      !s.text &&
      s.x <= 0.01 &&
      s.h >= 0.95 &&
      s.w >= 0.2 &&
      s.w <= 0.6
  );
  // The footer: the bottom band's page number and its repeated words (bottom left, not a sources line).
  const bottom = shapes.filter((s) => s.y >= 0.88 && s.text);
  const page = bottom.map((s) => pageFormatOf(s.text)).find((p): p is PageSeen => !!p) ?? null;
  const left = bottom
    .filter((s) => s.x < 0.5 && !pageFormatOf(s.text) && !/^(sources?|notes?)\b/i.test(s.text))
    .sort((a, z) => a.x - z.x)[0];
  // Body size: the most-used run size in the middle band (by characters).
  const sizes = new Map<number, number>();
  for (const s of shapes)
    if (s.y > 0.3 && s.y < 0.85)
      for (const r of s.runs) {
        const k = Math.round(r.size);
        sizes.set(k, (sizes.get(k) ?? 0) + r.text.length);
      }
  const body = [...sizes.entries()].sort((a, z) => z[1] - a[1])[0]?.[0] ?? null;
  return {
    n,
    paper,
    title,
    eyebrow,
    topRule: top
      ? { weight: Math.round(top.h * (H / 12700) * scale * 100) / 100, colour: top.fill }
      : null,
    headerRule: header ? { colour: header.fill } : null,
    dash: dash ? (dash.fill ?? null) : null,
    divider: divider ? (divider.fill ?? "#D5DAE2") : null,
    footerRule,
    footerText: left?.text ?? null,
    page,
    sideBar: side
      ? { colour: side.fill ?? "picture", weight: Math.round(side.w * OUR_W * 100) / 100 }
      : null,
    panel: panel ? { colour: panel.fill!, w: Math.round(panel.w * 1000) / 1000 } : null,
    bodySize: body,
  };
}

/* ── the frame, by majority ──────────────────────────────────────── */

function majority<T>(xs: readonly T[], key: (x: T) => string = (x) => String(x)): T | undefined {
  const counts = new Map<string, { x: T; n: number }>();
  for (const x of xs) {
    const k = key(x);
    const c = counts.get(k);
    if (c) c.n++;
    else counts.set(k, { x, n: 1 });
  }
  return [...counts.values()].sort((a, z) => z.n - a.n)[0]?.x;
}

const share = (n: number, of: number) => (of ? n / of : 0);
const norm = (t: string) =>
  t
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((w) => w && w !== "and")
    .sort()
    .join(" ");

/** The template's frame: per slide, then the majority over its content slides (slide 1 is the cover). */
export function readTemplateFrame(bytes: Uint8Array): TemplateFrame {
  const parts = unzipSync(bytes, {
    filter: (f) =>
      (/^ppt\/slides\/slide\d+\.xml$/.test(f.name) || f.name === "ppt/presentation.xml") &&
      f.originalSize <= MAX_PART_BYTES,
  });
  const pres = parts["ppt/presentation.xml"] ? strFromU8(parts["ppt/presentation.xml"]) : "";
  const sz = /<p:sldSz\b[^>]*>/.exec(pres)?.[0] ?? "";
  const W = Number(attr(sz, "cx")) || 12192000;
  const H = Number(attr(sz, "cy")) || 6858000;
  const num = (k: string) => Number(/(\d+)\.xml$/.exec(k)![1]);
  const names = Object.keys(parts)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, z) => num(a) - num(z))
    .slice(0, MAX_SLIDES);
  const slides = names.map((k) => slideFrameOf(strFromU8(parts[k]!), num(k), W, H));
  return frameFromSlides(slides);
}

/** The frame's tokens from per-slide observations. */
function frameFromSlides(slides: SlideFrame[]): TemplateFrame {
  const tokens: Record<string, string> = { frameV: FRAME_VERSION };
  const reasons: Record<string, string> = { frameV: "frame tokens version" };
  const set = (k: string, v: string | null | undefined, why: string) => {
    if (v === null || v === undefined || v === "") return;
    tokens[k] = v;
    reasons[k] = why;
  };
  const cover = slides.find((s) => s.n === 1) ?? null;
  const content = slides.filter((s) => s.n !== 1 && s.title);
  const n = content.length;
  const labels: Record<string, string> = {};
  // Each slide's label as written, its number kept: a framed deck renumbers by its own sections (frameSections).
  for (const s of content) if (s.eyebrow?.text) labels[String(s.n)] = s.eyebrow.text.slice(0, 80);

  // Ground.
  const paper = majority(content.map((s) => s.paper).filter((p): p is string => !!p));
  set(
    "paper",
    paper,
    `page colour of ${content.filter((s) => s.paper === paper).length} of ${n} content slides (p:bg or a full-slide fill)`
  );

  // Title.
  const titles = content.map((s) => s.title!);
  const tFont = majority(titles.map((t) => t.font ?? ""));
  set(
    "titleFont",
    tFont,
    "typeface of each content slide's title (largest run with words in the top third)"
  );
  const light = share(titles.filter((t) => t.light).length, n) >= 0.5;
  const bold = share(titles.filter((t) => t.bold).length, n) >= 0.5;
  set(
    "titleWeight",
    n ? (bold ? "bold" : light ? "light" : "regular") : null,
    bold ? "b=1 on most titles" : light ? "a Light face on most titles" : "titles are not bold"
  );
  const tSize = majority(titles.map((t) => Math.round(t.size)));
  set(
    "titleSize",
    tSize !== undefined ? String(tSize) : null,
    "most titles' size, on a 960-point slide"
  );
  set(
    "titleCase",
    n ? (share(titles.filter((t) => t.upper).length, n) >= 0.5 ? "upper" : "as-written") : null,
    "titles' letters"
  );
  set(
    "titleInk",
    majority(titles.map((t) => t.colour ?? "").filter(Boolean)),
    "most titles' colour"
  );

  // Eyebrow.
  const brows = content
    .map((s) => s.eyebrow)
    .filter((e): e is NonNullable<SlideFrame["eyebrow"]> => !!e);
  const on = share(brows.length, n) >= 0.5;
  set(
    "eyebrow",
    n ? (on ? "on" : "off") : null,
    `${brows.length} of ${n} content slides carry a small label right above the title`
  );
  if (on) {
    set(
      "eyebrowCase",
      share(brows.filter((e) => e.upper).length, brows.length) >= 0.5 ? "upper" : "as-written",
      "the labels' letters"
    );
    set(
      "eyebrowTracking",
      String(majority(brows.map((e) => e.tracking)) ?? 0),
      "letter spacing (spc) of most labels, in points"
    );
    set(
      "eyebrowWeight",
      share(brows.filter((e) => e.bold).length, brows.length) >= 0.5 ? "bold" : "regular",
      "b=1 on most labels"
    );
    set(
      "eyebrowSize",
      String(majority(brows.map((e) => Math.round(e.size))) ?? 10),
      "most labels' size"
    );
    set(
      "eyebrowInk",
      majority(brows.map((e) => e.colour ?? "").filter(Boolean)),
      "most labels' colour"
    );
    const numbered = brows.filter((e) => e.number !== "none");
    const how = majority(numbered.map((e) => e.number));
    set(
      "eyebrowNumber",
      share(numbered.length, brows.length) >= 0.3 && how ? how : "none",
      numbered.length
        ? `${numbered.length} of ${brows.length} labels start with a number (${how === "page" ? "the slide's own" : "a section's"})`
        : "labels carry no number"
    );
  }

  // Rules: the one that marks the slide.
  const tops = content.filter((s) => s.topRule);
  const headers = content.filter((s) => s.headerRule);
  const dashes = content.filter((s) => s.dash);
  const sides = content.filter((s) => s.sideBar);
  const rule =
    share(tops.length, n) >= 0.5
      ? "top"
      : share(headers.length, n) >= 0.5
        ? "header"
        : share(sides.length, n) >= 0.5
          ? "side"
          : share(dashes.length, n) >= 0.5
            ? "dash"
            : "none";
  set(
    "rule",
    n ? rule : null,
    `top bar on ${tops.length}, hairline under the label row on ${headers.length}, bar down the left edge on ${sides.length}, short dash on ${dashes.length} of ${n} content slides`
  );
  const ruleInk =
    rule === "top"
      ? majority(tops.map((s) => s.topRule!.colour ?? "").filter(Boolean))
      : rule === "header"
        ? majority(headers.map((s) => s.headerRule!.colour ?? "").filter(Boolean))
        : rule === "side"
          ? majority(sides.map((s) => s.sideBar!.colour).filter((c) => c !== "picture"))
          : rule === "dash"
            ? majority(dashes.map((s) => s.dash!))
            : undefined;
  set(
    "ruleInk",
    ruleInk,
    "the rule's fill (a rule drawn as a picture has none: the palette's accent)"
  );
  if (rule === "top")
    set(
      "ruleWeight",
      String(majority(tops.map((s) => s.topRule!.weight)) ?? 2),
      "the top bar's height, in points"
    );
  if (rule === "side")
    set(
      "ruleWeight",
      String(majority(sides.map((s) => s.sideBar!.weight)) ?? 4),
      "the left bar's width, in points"
    );
  const dividers = content.filter((s) => s.divider);
  set(
    "divider",
    share(dividers.length, n) >= 0.5
      ? majority(dividers.map((s) => s.divider!))
      : n
        ? "none"
        : null,
    `a hairline under the title on ${dividers.length} of ${n} content slides`
  );

  // Footer.
  // "10 / 28" reads either way: the slides that show it decide only whether there is a page number, the others how.
  const pages = content.map((s) => s.page).filter((p): p is PageSeen => !!p);
  const definite = pages.filter((p): p is PageFormat => p !== "NN|N / N");
  const form = majority(definite) ?? (pages.length ? "N / N" : undefined);
  set(
    "pageNumber",
    n ? (share(pages.length, n) >= 0.5 && form ? form : "none") : null,
    `page number on ${pages.length} of ${n} content slides${form ? ` (${definite.filter((p) => p === form).length} written "${form}")` : ""}`
  );
  const texts = content.map((s) => s.footerText).filter((t): t is string => !!t);
  const repeated = majority(texts);
  const constant =
    repeated !== undefined && share(texts.filter((t) => t === repeated).length, n) >= 0.5;
  const coverTitle = cover?.title?.text ?? "";
  const isTitle = constant && !!coverTitle && norm(repeated!) === norm(coverTitle);
  set(
    "footerText",
    n ? (constant ? (isTitle ? "{title}" : repeated!.slice(0, 80)) : "none") : null,
    constant
      ? isTitle
        ? `"${repeated}" on ${texts.filter((t) => t === repeated).length} of ${n} slides is the template's own title: the deck's title`
        : `"${repeated}" repeated bottom left on most slides`
      : "no words repeat bottom left"
  );
  set(
    "footerRule",
    n ? (share(content.filter((s) => s.footerRule).length, n) >= 0.5 ? "on" : "off") : null,
    "a hairline above the footer"
  );
  set(
    "bodySize",
    String(majority(content.map((s) => s.bodySize).filter((x): x is number => x !== null)) ?? ""),
    "most-used run size in the body band (recorded)"
  );

  // Cover.
  if (cover) {
    set("coverPaper", cover.paper, "slide 1's page colour");
    set("coverInk", cover.title?.colour, "slide 1's title colour");
    set(
      "coverTitleSize",
      cover.title ? String(Math.round(cover.title.size)) : null,
      "slide 1's title size"
    );
    set("coverEyebrowInk", cover.eyebrow?.colour ?? null, "slide 1's small label colour");
    set(
      "coverSideBar",
      cover.sideBar
        ? cover.sideBar.colour === "picture"
          ? "accent"
          : cover.sideBar.colour
        : "none",
      cover.sideBar ? "a bar down slide 1's left edge" : "no bar down the left edge"
    );
    if (cover.panel) {
      set(
        "coverPanel",
        cover.panel.colour,
        "a full-height panel from slide 1's left edge (a split cover)"
      );
      set("coverPanelW", String(cover.panel.w), "the panel's width, as a share of the slide");
    }
  }
  return { tokens, reasons, labels, slides };
}

/* ── the DeckFrame a lab Make draws ──────────────────────────────── */

const num = (v: string | undefined, d: number) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : d;
};

/**
 * The frame tokens as the DeckFrame the layout draws, on `palette` (the lab palette, its paper already the frame's).
 * Null when the tokens are not this version's (an older record: classic furniture). Sizes are held to our boxes: a
 * title to what two lines of the headline box take (24 points), a cover title to 40.
 */
export function labFrameOf(
  tokens: Record<string, string> | undefined | null,
  palette: DesignPalette
): DeckFrame | null {
  if (!tokens || tokens.frameV !== FRAME_VERSION) return null;
  const font = tokens.titleFont?.trim() || undefined;
  const measureFont = font && !hasWidthTable(font) ? closestMeasuredFont(font) : undefined;
  const weight = tokens.titleWeight;
  const pageFormat =
    (["NN / NN", "N / N", "N", "none"] as const).find((f) => f === tokens.pageNumber) ?? "none";
  const number =
    (["section", "page", "none"] as const).find((f) => f === tokens.eyebrowNumber) ?? "none";
  const rule =
    (["top", "header", "side", "dash", "none"] as const).find((f) => f === tokens.rule) ?? "none";
  const coverPaper = hexOf(tokens.coverPaper) ?? palette.band;
  const coverInk = hexOf(tokens.coverInk) ?? inkOn(coverPaper);
  const side = tokens.coverSideBar === "accent" ? palette.accent : hexOf(tokens.coverSideBar);
  const divider = hexOf(tokens.divider);
  const panelFill = hexOf(tokens.coverPanel);
  const panelW = num(tokens.coverPanelW, 0);
  const panel = panelFill && panelW >= 0.2 && panelW <= 0.6 ? { fill: panelFill, w: panelW } : null;
  // The cover's words sit on the panel when it has one, else on the page.
  const ground = panel?.fill ?? coverPaper;
  return {
    title: {
      ...(font ? { font } : {}),
      ...(measureFont ? { measureFont } : {}),
      bold: weight === "bold",
      size: Math.max(18, Math.min(24, num(tokens.titleSize, 22))),
      upper: tokens.titleCase === "upper",
    },
    eyebrow: {
      on: tokens.eyebrow === "on",
      upper: tokens.eyebrowCase === "upper",
      tracking: Math.max(0, Math.min(8, num(tokens.eyebrowTracking, 1))),
      bold: tokens.eyebrowWeight === "bold",
      number,
    },
    rule,
    ruleInk:
      hexOf(tokens.ruleInk) ??
      (rule === "dash" || rule === "side" ? palette.accent : palette.titleInk),
    ruleWeight: Math.max(
      0.5,
      Math.min(6, num(tokens.ruleWeight, rule === "top" ? 2.2 : rule === "side" ? 4 : 0.75))
    ),
    divider: divider ?? null,
    footer: {
      text: tokens.footerText && tokens.footerText !== "none" ? tokens.footerText : "",
      page: pageFormat,
      rule: tokens.footerRule === "on",
    },
    cover: {
      paper: coverPaper,
      panel,
      ink: contrast(coverInk, ground) >= 4.5 ? coverInk : inkOn(ground),
      eyebrowInk: hexOf(tokens.coverEyebrowInk) ?? palette.accent,
      sideBar: side,
      titleSize: Math.max(28, Math.min(40, num(tokens.coverTitleSize, 36))),
    },
  };
}

/* ── a framed deck's section labels ──────────────────────────────── */

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * Each planned slide's section label in a deck drawn in its template's frame: the label its picked template slide
 * carries (else that slide's job), numbered as the template numbers its labels: by section ("01 · ENGAGEMENT", our own
 * order of sections; a label the template left unnumbered stays so), by page (the layout writes the page), or not.
 * "" for a slide that picked nothing. Empty when the deck has no frame or its frame no label.
 */
export function frameSections(
  planned: readonly { tpl?: string }[],
  library: readonly LibrarySlide[],
  frame: DeckFrame | undefined
): string[] {
  if (!frame?.eyebrow.on || !library.length) return [];
  const byId = new Map(library.map((s) => [s.id, s]));
  const order = new Map<string, number>();
  return planned.map((p) => {
    const picked = p.tpl && p.tpl !== "none" ? byId.get(p.tpl) : undefined;
    if (!picked) return "";
    const raw = (picked.eyebrow ?? picked.title).trim();
    const m = NUMBERED.exec(raw);
    const label = (m ? m[2]! : raw).trim();
    if (frame.eyebrow.number !== "section" || !m) return label;
    const key = label.toLowerCase();
    if (!order.has(key)) order.set(key, order.size + 1);
    return `${pad2(order.get(key)!)} · ${label}`;
  });
}
