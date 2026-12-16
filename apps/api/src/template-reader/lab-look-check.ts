/**
 * Lab-only: did the template's look reach the deck? Code opens the finished .pptx and holds what it paints (title and
 * body text colours, the accent, chart series colours, typefaces, slide size) against the template's look tokens (the
 * ones the lab record carried into the Make), and the deck's FRAME (read with the same reader as the template's:
 * template-frame.ts) against the template's frame tokens: the title's weight and size, the label above it, the rule,
 * the footer, the ground. Answers "look carried: yes / partly / no" from the file, not from eyes. Palette alone never
 * makes "yes": a deck in the client's colours inside our own frame is "partly".
 *
 * Colours are "near" by perceptual distance (CIEDE2000 ΔE ≤ 5), so classic navy is not "near" a template's dark teal.
 */

import { strFromU8, unzipSync } from "fflate";
import { hexOf, lookParts, LOOK_VERSION, paintedOf, slideSizeOf } from "./template-look.js";
import { FRAME_VERSION, readTemplateFrame } from "./template-frame.js";

export type Verdict = "match" | "near" | "not";

/** One frame field: what the template has, what the deck has, the verdict. */
export type FrameField = { want: string | null; got: string | null; verdict: Verdict };

export type FrameCheck = {
  /** The title's weight (light / regular / bold), and its size held to our headline box. */
  titleWeight: FrameField;
  titleSize: FrameField;
  titleFont: FrameField;
  /** The small label above the title: present, its case, its letter spacing. */
  eyebrow: FrameField;
  eyebrowCase: FrameField;
  eyebrowTracking: FrameField;
  /** The slide's rule: top bar, hairline under the label row, left bar, short dash, none. */
  rule: FrameField;
  /** The page number's form, and the footer's words (the deck's title, the template's words, none). */
  pageNumber: FrameField;
  footerText: FrameField;
  /** No "simplesurface" on a content slide's footer (the template's footer replaces ours). */
  branding: FrameField;
  /** The content slides' ground, and the cover's. */
  background: FrameField;
  coverBackground: FrameField;
};

export type LookCheck = {
  carried: "yes" | "partly" | "no";
  /** Colour of each content slide's largest runs (the titles) vs titleInk. */
  title: { want: string | null; got: string | null; verdict: Verdict };
  /** The template's ink among the deck's text colours (exact, else the closest). */
  body: { want: string | null; got: string | null; verdict: Verdict };
  /** The template's accent anywhere in the deck's fills, lines, text or charts. */
  accent: { want: string | null; got: string | null; verdict: Verdict };
  /**
   * The deck's native chart series colours vs series1–6: how many of them are template colours. "n/a" when the deck has
   * no native chart (marks drawn as shapes are not read here); not counted in `carried`.
   */
  series: { want: string[]; got: string[]; found: number; verdict: Verdict | "n/a" };
  /** Typefaces the runs name, most-used first, vs the template font. */
  fonts: { want: string | null; got: [string, number][]; share: number; verdict: Verdict };
  /** Slide size in points vs the template's. */
  slide: { want: string | null; got: string | null; verdict: Verdict };
  /** The deck's frame vs the template's; null when no frame tokens were given (an older record: at most "partly"). */
  frame: FrameCheck | null;
};

/* ── perceptual colour distance (CIEDE2000) ──────────────────────── */

/** ΔE ≤ NEAR_DE reads as the same colour (a just-noticeable difference is about 1–2; 5 is "close at a glance"). */
export const NEAR_DE = 5;

function lab(hex: string): [number, number, number] {
  const h = hexOf(hex)!.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  // sRGB → XYZ (D65), normalised by the white point.
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 / 116) * t + 16 / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIEDE2000 colour difference between two hex colours (Sharma, Wu & Dalal 2005). */
export function deltaE2000(a: string, b: string): number {
  const [L1, a1, b1] = lab(a);
  const [L2, a2, b2] = lab(b);
  const rad = Math.PI / 180;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
  const ap1 = (1 + G) * a1;
  const ap2 = (1 + G) * a2;
  const Cp1 = Math.hypot(ap1, b1);
  const Cp2 = Math.hypot(ap2, b2);
  const hue = (bb: number, ap: number) => {
    if (bb === 0 && ap === 0) return 0;
    const hh = Math.atan2(bb, ap) / rad;
    return hh >= 0 ? hh : hh + 360;
  };
  const hp1 = hue(b1, ap1);
  const hp2 = hue(b2, ap2);
  const dL = L2 - L1;
  const dC = Cp2 - Cp1;
  let dh = 0;
  if (Cp1 * Cp2 !== 0) {
    dh = hp2 - hp1;
    if (dh > 180) dh -= 360;
    else if (dh < -180) dh += 360;
  }
  const dH = 2 * Math.sqrt(Cp1 * Cp2) * Math.sin((dh / 2) * rad);
  const Lm = (L1 + L2) / 2;
  const Cpm = (Cp1 + Cp2) / 2;
  let hm = hp1 + hp2;
  if (Cp1 * Cp2 !== 0) {
    if (Math.abs(hp1 - hp2) <= 180) hm = (hp1 + hp2) / 2;
    else hm = hp1 + hp2 < 360 ? (hp1 + hp2 + 360) / 2 : (hp1 + hp2 - 360) / 2;
  }
  const T =
    1 -
    0.17 * Math.cos((hm - 30) * rad) +
    0.24 * Math.cos(2 * hm * rad) +
    0.32 * Math.cos((3 * hm + 6) * rad) -
    0.2 * Math.cos((4 * hm - 63) * rad);
  const dTheta = 30 * Math.exp(-(((hm - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cpm ** 7 / (Cpm ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lm - 50) ** 2) / Math.sqrt(20 + (Lm - 50) ** 2);
  const Sc = 1 + 0.045 * Cpm;
  const Sh = 1 + 0.015 * Cpm * T;
  const Rt = -Math.sin(2 * dTheta * rad) * Rc;
  return Math.sqrt((dL / Sl) ** 2 + (dC / Sc) ** 2 + (dH / Sh) ** 2 + Rt * (dC / Sc) * (dH / Sh));
}

const near = (a: string, b: string) => deltaE2000(a, b) <= NEAR_DE;

function closest(want: string, got: string[]): { got: string | null; verdict: Verdict } {
  if (got.includes(want)) return { got: want, verdict: "match" };
  let best: string | null = null;
  let d = Infinity;
  for (const g of got) {
    const x = deltaE2000(want, g);
    if (x < d) {
      d = x;
      best = g;
    }
  }
  return { got: best, verdict: best && d <= NEAR_DE ? "near" : "not" };
}

function one(want: string | null, got: string | null): { verdict: Verdict } {
  if (!want || !got) return { verdict: "not" };
  if (want === got) return { verdict: "match" };
  return { verdict: near(want, got) ? "near" : "not" };
}

/* ── the frame, the deck's vs the template's ─────────────────────── */

/** A title size as drawn: held to two lines of our headline box (template-frame.ts labFrameOf). */
const drawnTitle = (v: string | undefined) => {
  const x = Number(v);
  return Number.isFinite(x) ? Math.max(18, Math.min(24, Math.round(x))) : null;
};
/** Letter spacing as drawn: at most 8 points. */
const drawnTracking = (v: string | undefined) => {
  const x = Number(v);
  return Number.isFinite(x) ? Math.max(0, Math.min(8, x)) : null;
};

function same(want: string | undefined, got: string | undefined): FrameField {
  const w = want ?? null;
  const g = got ?? null;
  return { want: w, got: g, verdict: w !== null && w === g ? "match" : "not" };
}

function sameColour(want: string | undefined, got: string | undefined): FrameField {
  const w = hexOf(want);
  const g = hexOf(got);
  return { want: w, got: g, ...one(w, g) };
}

/** The deck's frame (read by the template's own reader) against the template's frame tokens. */
export function checkFrame(pptx: Uint8Array, want: Record<string, string>): FrameCheck | null {
  let got: Record<string, string>;
  let brand = false;
  try {
    const read = readTemplateFrame(pptx);
    got = read.tokens;
    // Classic's footer says "simplesurface" on every content slide; a framed deck's never does.
    const parts = unzipSync(pptx, {
      filter: (f) =>
        /^ppt\/slides\/slide\d+\.xml$/.test(f.name) && f.name !== "ppt/slides/slide1.xml",
    });
    brand = Object.values(parts).some((b) => /<a:t>simplesurface<\/a:t>/i.test(strFromU8(b)));
  } catch {
    return null;
  }
  const size = (() => {
    const w = drawnTitle(want.titleSize);
    const g = drawnTitle(got.titleSize);
    const verdict: Verdict = w !== null && g !== null && Math.abs(w - g) <= 1 ? "match" : "not";
    return { want: w === null ? null : String(w), got: g === null ? null : String(g), verdict };
  })();
  const tracking = (() => {
    const w = drawnTracking(want.eyebrowTracking);
    const g = drawnTracking(got.eyebrowTracking);
    const verdict: Verdict =
      w === null || g === null
        ? "not"
        : Math.abs(w - g) <= 0.5
          ? "match"
          : Math.abs(w - g) <= 1.5
            ? "near"
            : "not";
    return { want: w === null ? null : String(w), got: g === null ? null : String(g), verdict };
  })();
  const font = (() => {
    const w = want.titleFont?.trim() || null;
    const g = got.titleFont?.trim() || null;
    return {
      want: w,
      got: g,
      verdict: (w && g && w.toLowerCase() === g.toLowerCase() ? "match" : "not") as Verdict,
    };
  })();
  return {
    titleWeight: same(want.titleWeight, got.titleWeight),
    titleSize: size,
    titleFont: font,
    eyebrow: same(want.eyebrow, got.eyebrow),
    eyebrowCase:
      want.eyebrow === "on"
        ? same(want.eyebrowCase, got.eyebrowCase)
        : { want: null, got: null, verdict: "match" },
    eyebrowTracking: want.eyebrow === "on" ? tracking : { want: null, got: null, verdict: "match" },
    rule: same(want.rule, got.rule),
    pageNumber: same(want.pageNumber, got.pageNumber),
    footerText: same(want.footerText, got.footerText),
    branding: {
      want: "template's footer",
      got: brand ? "simplesurface" : "template's footer",
      verdict: brand ? "not" : "match",
    },
    background: sameColour(want.paper, got.paper),
    coverBackground: sameColour(want.coverPaper, got.coverPaper),
  };
}

/**
 * The finished deck's look against the template's tokens (and its frame against the frame tokens, when given). Null
 * when the look tokens are not a look this reader wrote (an older record) or the file cannot be read.
 */
export function checkLookCarried(
  pptx: Uint8Array,
  tokens: Record<string, string> | undefined | null,
  frameTokens?: Record<string, string> | null
): LookCheck | null {
  if (!tokens || tokens.lookV !== LOOK_VERSION) return null;
  let parts: Record<string, Uint8Array>;
  try {
    parts = lookParts(pptx);
  } catch {
    return null;
  }
  // Titles are judged on content slides: the cover's largest run is its own (white on the band in Classic).
  const content = Object.fromEntries(
    Object.entries(parts).filter(([k]) => k !== "ppt/slides/slide1.xml")
  );
  const all = paintedOf(parts);
  const onContent = paintedOf(content);
  const want = (k: string) => hexOf(tokens[k]);

  const titleWant = want("titleInk");
  const titleGot = onContent.titleText[0]?.[0] ?? null;
  const bodyWant = want("ink");
  const textColours = all.text.map(([c]) => c);
  const bodyHit = bodyWant
    ? closest(bodyWant, textColours)
    : { got: null, verdict: "not" as const };

  const everywhere = [...new Set([...all.fills, ...all.text].map(([c]) => c))];
  const accentWant = want("accent");
  const accent = accentWant
    ? closest(accentWant, everywhere)
    : { got: null, verdict: "not" as const };

  const seriesWant = [1, 2, 3, 4, 5, 6]
    .map((i) => want(`series${i}`))
    .filter((c): c is string => !!c);
  const marks = chartSeriesColours(pptx);
  const found = marks.filter((m) => seriesWant.some((c) => near(c, m))).length;
  const seriesVerdict: Verdict | "n/a" = !marks.length
    ? "n/a"
    : found / marks.length >= 0.8
      ? "match"
      : found > 0
        ? "near"
        : "not";

  const fontWant = tokens.font?.trim() || null;
  const totalRuns = all.fonts.reduce((n, [, c]) => n + c, 0);
  const fontRuns = fontWant
    ? all.fonts
        .filter(([f]) => f.toLowerCase() === fontWant.toLowerCase())
        .reduce((n, [, c]) => n + c, 0)
    : 0;
  const share = totalRuns ? Math.round((fontRuns / totalRuns) * 100) / 100 : 0;
  const fontVerdict: Verdict = share >= 0.8 ? "match" : share > 0 ? "near" : "not";

  const size = slideSizeOf(parts);
  const sizeGot = size ? `${size.widthPt}x${size.heightPt}` : null;
  const sizeWant = tokens.slide ?? null;

  const frame =
    frameTokens && frameTokens.frameV === FRAME_VERSION ? checkFrame(pptx, frameTokens) : null;

  const check: Omit<LookCheck, "carried"> = {
    title: { want: titleWant, got: titleGot, ...one(titleWant, titleGot) },
    body: { want: bodyWant, got: bodyHit.got, verdict: bodyHit.verdict },
    accent: { want: accentWant, got: accent.got, verdict: accent.verdict },
    series: { want: seriesWant, got: marks.slice(0, 12), found, verdict: seriesVerdict },
    fonts: { want: fontWant, got: all.fonts.slice(0, 6), share, verdict: fontVerdict },
    slide: { want: sizeWant, got: sizeGot, verdict: sizeVerdict(sizeWant, sizeGot) },
    frame,
  };
  const verdicts: Verdict[] = [
    check.title.verdict,
    check.body.verdict,
    check.accent.verdict,
    ...(check.series.verdict === "n/a" ? [] : [check.series.verdict]),
    check.fonts.verdict,
    check.slide.verdict,
    ...(frame ? Object.values(frame).map((f) => f.verdict) : []),
  ];
  const carried = verdicts.every((v) => v !== "not")
    ? // The palette alone never carries the look: without the frame checked, at most "partly".
      frame
      ? "yes"
      : "partly"
    : verdicts.every((v) => v === "not")
      ? "no"
      : "partly";
  return { carried, ...check };
}

/** Slide sizes ("960x540"): the same is a match; the same shape at another scale (1440×810 vs 960×540) is near. */
function sizeVerdict(want: string | null, got: string | null): Verdict {
  if (!want || !got) return "not";
  if (want === got) return "match";
  const ratio = (s: string) => {
    const [w, h] = s.split("x").map(Number);
    return w && h ? w / h : NaN;
  };
  return Math.abs(ratio(want) / ratio(got) - 1) <= 0.01 ? "near" : "not";
}

/** Series fill colours of the deck's native charts (c:ser spPr), in order of appearance. */
function chartSeriesColours(pptx: Uint8Array): string[] {
  try {
    const parts = unzipSync(pptx, {
      filter: (f) => /^ppt\/charts\/chart\d+\.xml$/.test(f.name) && f.originalSize <= 4 << 20,
    });
    const out: string[] = [];
    for (const xml of Object.values(parts).map((b) => strFromU8(b))) {
      for (const ser of xml.matchAll(/<c:ser>([\s\S]*?)<\/c:ser>/g)) {
        for (const m of ser[1]!.matchAll(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/g)) {
          const h = hexOf(m[1]);
          if (h && !out.includes(h)) out.push(h);
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}
