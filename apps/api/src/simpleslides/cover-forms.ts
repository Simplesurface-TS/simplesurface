/**
 * W2-C: the drawn shapes a Style's pages use, and the cover's variants. Both reach a deck only when its Style has
 * `forms` (frame.ts houseCss): a deck in a Style with none (Classic, Editorial, every stored deck) draws as before.
 *
 * Shapes are markup with a house class; each sets `--ss-shape`, which the slide renderer reports (apps/slide-render
 * layout.ts) and the PPTX draws as PowerPoint's own preset shape (pptx-placed.ts drawShape):
 *
 *   <span class="ss-ball ss-ball-0…4">                harvey ball: 0, ¼, ½, ¾, full
 *   <ol class="ss-chevs"><li class="ss-chev">…        chevron steps (the first a pentagon, flat at its back); ss-on lit
 *   <div class="ss-rule2">                            double rule
 *   <div class="ss-boxed"><div class="ss-boxed-head"> panel with a header strip (ss-accent: a heavy top strip)
 *   <div class="ss-hairgrid ss-hairgrid-2…12">        hairline column grid: its children are the cells
 *   <span class="ss-circle">                          disc
 *
 * A double rule and a boxed panel are painted boxes (two hairlines; an outline and its strip), drawn as rectangles.
 *
 * Cover variants: every part of the cover sits in a box from COVER_GEOMETRY (px, page 1280 × 720), read by the CSS
 * here and the PPTX's own drawing of the page (export-pptx.ts addCover), so the two never disagree. Its parts are the
 * ones today's cover has (kicker, title, sentence, date, hero figure, meta rows, source line) and the deck's contents.
 */
import type { SlideCover } from "@simplesurface/shared";

export type CoverRect = { x: number; y: number; w: number; h: number };

/** A cover's parts, each placed by its variant (or left out when the variant has no place for it). */
export const COVER_PARTS = [
  "kicker",
  "title",
  "sub",
  "date",
  "hero",
  "meta",
  "contents",
  "foot",
] as const;
export type CoverPart = (typeof COVER_PARTS)[number];

/**
 * Where a part sits: its box, on the dark ground or not, its words' alignment across and down, a rule above it, and
 * (meta rows, contents) whether it runs across the box in columns (`row`) rather than down it.
 */
export type CoverSpot = CoverRect & {
  dark?: true;
  align?: "center" | "right";
  v?: "center" | "bottom";
  rule?: true;
  row?: true;
};

/**
 * What a variant draws behind its parts, in a colour of the theme (`tone`: a token of the frame's :root, "d-ground",
 * "accent"): a filled panel, a hairline across or down, a double rule, a hairline grid of `n` columns, a disc, or a box
 * (its fill, its outline and a heavy top strip in `tone`). `for`: drawn only when the cover has that part.
 */
export type CoverDecor = {
  k: "panel" | "hrule" | "vrule" | "rule2" | "grid" | "circle" | "box";
  r: CoverRect;
  tone: string;
  n?: number;
  for?: CoverPart;
};

export type CoverGeometry = {
  /** The whole page stands on the dark ground. */
  dark: boolean;
  /**
   * The title's size, a long title's (over 64 characters) and, where the box needs it, a very long title's (over 100
   * characters), px.
   */
  title: readonly [number, number] | readonly [number, number, number];
  parts: Partial<Record<CoverPart, CoverSpot>>;
  decor: readonly CoverDecor[];
  /** Where a Style's logo sits (its picture fitted inside, set to the spot's side): clear of every part. */
  logo: CoverRect & { align: "left" | "right" | "center" };
  /** The hero's unit colour (a token of the frame's :root) where the accent it takes elsewhere would not show. */
  heroUnit?: string;
  /** The variant's own rules, each with "&" for its cover (`.ss-cover.ss-cover-v-<variant>`). */
  css?: readonly string[];
};

export type CoverVariant = Exclude<SlideCover, "split">;

/** The source line's narrowest box on any variant: at least the split cover's (frame.ts COVER_FOOT_W, 437px). */
export const COVER_GEOMETRY: Record<CoverVariant, CoverGeometry> = {
  // Atlas, Noir: a hairline column grid, rule-topped labels, an accent block with the hero, the title large and low.
  poster: {
    logo: { x: 888, y: 24, w: 200, h: 40, align: "left" },
    dark: false,
    title: [96, 68, 56],
    decor: [
      { k: "grid", r: { x: 64, y: 0, w: 1152, h: 720 }, tone: "grid", n: 12 },
      { k: "panel", r: { x: 864, y: 0, w: 352, h: 300 }, tone: "accent", for: "hero" },
    ],
    parts: {
      kicker: { x: 64, y: 48, w: 256, h: 64, rule: true },
      sub: { x: 352, y: 48, w: 480, h: 150, rule: true },
      hero: { x: 888, y: 24, w: 304, h: 252, dark: true, v: "bottom" },
      title: { x: 64, y: 214, w: 780, h: 400, v: "bottom" },
      meta: { x: 864, y: 330, w: 352, h: 360 },
      foot: { x: 64, y: 628, w: 780, h: 64 },
    },
    // The hero stands on the accent: its unit in the hero's own colour.
    heroUnit: "d-title",
  },
  // Cobalt, Counsel: a light main column, and a full-height panel holding the hero figure and the contents.
  side: {
    logo: { x: 901, y: 56, w: 200, h: 40, align: "left" },
    dark: false,
    title: [72, 52],
    decor: [{ k: "panel", r: { x: 853, y: 0, w: 427, h: 720 }, tone: "d-ground" }],
    parts: {
      kicker: { x: 64, y: 56, w: 725, h: 24 },
      title: { x: 64, y: 104, w: 725, h: 380, v: "bottom" },
      sub: { x: 64, y: 500, w: 725, h: 80 },
      meta: { x: 64, y: 588, w: 725, h: 44, row: true },
      foot: { x: 64, y: 644, w: 725, h: 60 },
      hero: { x: 901, y: 56, w: 331, h: 340, dark: true, v: "bottom" },
      contents: { x: 901, y: 424, w: 331, h: 248, dark: true },
    },
  },
  // Ledger: a masthead over a double rule, the title on the left, "in brief" in a ruled column on the right.
  masthead: {
    logo: { x: 1016, y: 90, w: 200, h: 28, align: "right" },
    dark: false,
    title: [72, 54],
    decor: [
      { k: "rule2", r: { x: 64, y: 80, w: 1152, h: 5 }, tone: "title" },
      { k: "vrule", r: { x: 824, y: 124, w: 1, h: 548 }, tone: "title" },
    ],
    parts: {
      kicker: { x: 64, y: 32, w: 600, h: 40, v: "bottom" },
      date: { x: 680, y: 32, w: 536, h: 40, align: "right", v: "bottom" },
      title: { x: 64, y: 124, w: 720, h: 300 },
      sub: { x: 64, y: 436, w: 720, h: 140 },
      foot: { x: 64, y: 612, w: 720, h: 64 },
      hero: { x: 848, y: 124, w: 368, h: 170 },
      meta: { x: 848, y: 310, w: 368, h: 362 },
    },
  },
  // Charter: one ground, labels over a double rule, the title centred, the contents in columns over the foot.
  centred: {
    logo: { x: 540, y: 92, w: 200, h: 40, align: "center" },
    dark: true,
    title: [72, 54],
    decor: [
      { k: "rule2", r: { x: 72, y: 72, w: 1136, h: 5 }, tone: "d-rule" },
      { k: "rule2", r: { x: 72, y: 540, w: 1136, h: 5 }, tone: "d-rule", for: "contents" },
    ],
    parts: {
      kicker: { x: 72, y: 32, w: 560, h: 32, dark: true, v: "bottom" },
      date: { x: 648, y: 32, w: 560, h: 32, dark: true, align: "right", v: "bottom" },
      title: { x: 140, y: 100, w: 1000, h: 310, dark: true, align: "center", v: "bottom" },
      sub: { x: 140, y: 424, w: 1000, h: 100, dark: true, align: "center" },
      contents: { x: 72, y: 560, w: 1136, h: 84, dark: true, row: true },
      foot: { x: 72, y: 652, w: 1136, h: 60, dark: true },
    },
  },
  // Mandate: a dark column under a header strip, the contents as numbered boxes; on the light, the hero in a panel.
  band: {
    logo: { x: 760, y: 12, w: 200, h: 40, align: "left" },
    dark: false,
    title: [64, 48],
    decor: [
      { k: "panel", r: { x: 0, y: 0, w: 720, h: 720 }, tone: "d-ground" },
      { k: "panel", r: { x: 0, y: 0, w: 720, h: 42 }, tone: "accent" },
      { k: "rule2", r: { x: 48, y: 330, w: 624, h: 5 }, tone: "d-accent" },
      { k: "box", r: { x: 760, y: 64, w: 480, h: 280 }, tone: "title", for: "hero" },
    ],
    parts: {
      kicker: { x: 48, y: 0, w: 624, h: 42, dark: true, v: "center" },
      title: { x: 48, y: 58, w: 624, h: 262, dark: true, v: "bottom" },
      sub: { x: 48, y: 352, w: 624, h: 120, dark: true },
      contents: { x: 48, y: 560, w: 624, h: 80, dark: true, row: true },
      date: { x: 48, y: 652, w: 624, h: 40, dark: true, v: "center" },
      hero: { x: 784, y: 92, w: 432, h: 232, v: "center" },
      meta: { x: 760, y: 372, w: 480, h: 230 },
      foot: { x: 760, y: 616, w: 480, h: 80 },
    },
    // The kicker stands on the accent strip.
    css: ["&>.ss-cv-kicker{color:var(--title)}"],
  },
  // Accord: one dark ground, the title over a short double rule, concentric quarter circles at the bottom right.
  arcs: {
    logo: { x: 1008, y: 84, w: 200, h: 32, align: "right" },
    dark: true,
    title: [68, 52],
    decor: [
      { k: "circle", r: { x: 680, y: 120, w: 1200, h: 1200 }, tone: "d-panel" },
      { k: "circle", r: { x: 810, y: 250, w: 940, h: 940 }, tone: "d-track" },
      { k: "circle", r: { x: 940, y: 380, w: 680, h: 680 }, tone: "d-context" },
      { k: "circle", r: { x: 1070, y: 510, w: 420, h: 420 }, tone: "d-accent" },
      { k: "rule2", r: { x: 72, y: 388, w: 96, h: 5 }, tone: "d-accent" },
    ],
    parts: {
      kicker: { x: 72, y: 44, w: 560, h: 28, dark: true, v: "bottom" },
      date: { x: 648, y: 44, w: 560, h: 28, dark: true, align: "right", v: "bottom" },
      title: { x: 72, y: 92, w: 720, h: 284, dark: true, v: "bottom" },
      sub: { x: 72, y: 408, w: 640, h: 76, dark: true },
      hero: { x: 72, y: 496, w: 560, h: 132, dark: true, v: "bottom" },
      foot: { x: 72, y: 640, w: 560, h: 64, dark: true },
    },
  },
  // Docket: a case-file grid of hairline cells; a filled cell holds the hero figure, a cell the contents.
  grid: {
    logo: { x: 708, y: 46, w: 200, h: 36, align: "right" },
    dark: false,
    title: [66, 50],
    decor: [
      { k: "panel", r: { x: 930, y: 86, w: 294, h: 414 }, tone: "d-ground" },
      { k: "hrule", r: { x: 56, y: 40, w: 1168, h: 2 }, tone: "title" },
      { k: "hrule", r: { x: 56, y: 86, w: 1168, h: 1 }, tone: "grid" },
      { k: "hrule", r: { x: 56, y: 500, w: 1168, h: 1 }, tone: "grid" },
      { k: "hrule", r: { x: 56, y: 671, w: 1168, h: 1 }, tone: "grid" },
      { k: "vrule", r: { x: 56, y: 40, w: 1, h: 632 }, tone: "grid" },
      { k: "vrule", r: { x: 930, y: 40, w: 1, h: 632 }, tone: "grid" },
      { k: "vrule", r: { x: 1223, y: 40, w: 1, h: 632 }, tone: "grid" },
    ],
    parts: {
      kicker: { x: 78, y: 42, w: 830, h: 44, v: "center" },
      date: { x: 952, y: 42, w: 250, h: 44, v: "center" },
      title: { x: 78, y: 104, w: 830, h: 276, v: "bottom" },
      sub: { x: 78, y: 392, w: 830, h: 96 },
      hero: { x: 952, y: 110, w: 250, h: 370, dark: true },
      meta: { x: 78, y: 520, w: 830, h: 140, row: true },
      contents: { x: 952, y: 520, w: 250, h: 140 },
      foot: { x: 56, y: 676, w: 1168, h: 40 },
    },
  },
};

/** A long title's length, and a very long one's (characters): each sets smaller. */
const LONG_TITLE = 64;
const XLONG_TITLE = 100;

/** The title's classes past `ss-title ss-cv-title` in a variant, for its length: " ss-long", " ss-long ss-xlong" or "". */
export const coverTitleClass = (v: CoverVariant, title: string): string =>
  title.length > XLONG_TITLE && COVER_GEOMETRY[v].title[2]
    ? " ss-long ss-xlong"
    : title.length > LONG_TITLE
      ? " ss-long"
      : "";

export const isCoverVariant = (v: unknown): v is CoverVariant =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(COVER_GEOMETRY, v);

/** The split cover's hero column (frame.ts .ss-cover-side): the hero's sizes (88, 64, 48) are set for this width. */
const HERO_W = 437;
/** A harvey ball's quarters filled, and a hairline grid's columns: the counts the markup offers. */
const BALL_QUARTERS = [0, 1, 2, 3, 4];
const GRID_COLS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

const PAGE_H = 720;
const box = (r: CoverRect) => `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;

/**
 * The shapes' and the cover variants' CSS (frame.ts appends it to a formed Style's stylesheet). `dark` is the frame's
 * DARK_VARS, `mono` its mono stack, `foot` the foot's size (px).
 */
export function formedCss(o: { dark: string; mono: string; foot: number }): string {
  // A part on the dark ground takes the dark colours; its words keep the colours their own classes give them.
  const darkPart = o.dark.replace(/;?color:var\(--body\)$/, "");
  const shapes = [
    `.ss-ball{--ss-shape:ball-0;display:inline-block;width:.9em;height:.9em;border:1.5px solid currentColor;border-radius:50%;vertical-align:-.12em;color:var(--accent);background:conic-gradient(currentColor var(--ss-q),transparent 0);--ss-q:0%}`,
    ...BALL_QUARTERS.map((q) => `.ss-ball-${q}{--ss-shape:ball-${q};--ss-q:${q * 25}%}`),
    `.ss-chevs,.ss-body .ss-chevs{list-style:none;margin:0;padding:0;display:flex;--ss-point:18px}`,
    `.ss-chevs>.ss-chev{--ss-shape:chevron;flex:1 1 0;min-width:0;margin:0 0 0 calc(4px - var(--ss-point));padding:10px calc(var(--ss-point) + 8px) 10px calc(var(--ss-point) + 14px);background:var(--tint);color:var(--ink);font-size:15px;line-height:1.3;clip-path:polygon(0 0,calc(100% - var(--ss-point)) 0,100% 50%,calc(100% - var(--ss-point)) 100%,0 100%,var(--ss-point) 50%)}`,
    `.ss-chevs>.ss-chev:first-child{--ss-shape:pentagon;margin-left:0;padding-left:16px;clip-path:polygon(0 0,calc(100% - var(--ss-point)) 0,100% 50%,calc(100% - var(--ss-point)) 100%,0 100%)}`,
    `.ss-chevs>.ss-chev.ss-on{background:var(--accent);color:var(--ground)}`,
    `.ss-rule2{flex:none;height:5px;border-top:1px solid var(--title);border-bottom:1px solid var(--title)}`,
    `.ss-boxed{border:1px solid var(--grid);background:var(--ground);padding:14px 16px;display:flex;flex-direction:column;gap:10px}`,
    `.ss-boxed.ss-accent{border-top:4px solid var(--title)}`,
    `.ss-boxed-head{margin:-14px -16px 0;padding:8px 16px;background:var(--tint);border-bottom:1px solid var(--grid);font-size:14px;line-height:1.35;font-weight:600;color:var(--ink)}`,
    `.ss-hairgrid{--ss-shape:grid-2;--ss-line:1px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));color:var(--grid);background:linear-gradient(to right,currentColor 1px,transparent 1px) 0 0/50% 100%;border-right:1px solid currentColor}`,
    `.ss-hairgrid>*{padding:12px 16px;color:var(--body)}`,
    ...GRID_COLS.map(
      (n) =>
        `.ss-hairgrid-${n}{--ss-shape:grid-${n};grid-template-columns:repeat(${n},minmax(0,1fr));background-size:calc(100% / ${n}) 100%}`
    ),
    `.ss-circle{--ss-shape:circle;display:inline-block;width:1em;height:1em;border-radius:50%;background:var(--accent);vertical-align:-.12em}`,
  ];
  const covers = Object.entries(COVER_GEOMETRY).flatMap(([v, g]) => {
    const at = `.ss-cover.ss-cover-v-${v}`;
    const out = [
      `${at}{display:block;padding:0;${g.dark ? `${o.dark};background:linear-gradient(160deg,var(--d-ground),var(--d-ground-to))` : "background:var(--ground)"}}`,
      `${at}>*{position:absolute;margin:0;box-sizing:border-box}`,
      `${at}>.ss-look-logo{${box(g.logo)};max-width:none;max-height:none;object-fit:contain;object-position:${g.logo.align} center}`,
    ];
    g.decor.forEach((d, i) => {
      const r = `${at}>.ss-cv-d${i}{${box(d.r)}`;
      if (d.k === "panel" || d.k === "hrule" || d.k === "vrule")
        out.push(`${r};background:var(--${d.tone})}`);
      else if (d.k === "box")
        out.push(`${r};background:var(--panel);border-top:4px solid var(--${d.tone})}`);
      else if (d.k === "rule2") out.push(`${r};height:5px;border-color:var(--${d.tone})}`);
      else if (d.k === "circle") out.push(`${r};background:var(--${d.tone})}`);
      else out.push(`${r};color:var(--${d.tone})}`);
    });
    for (const [part, s] of Object.entries(g.parts)) {
      // A part set low or centred in its box is anchored there, its box its words' own: the renderer reports a block
      // of words at its box, so the PPTX sets them where the page does.
      const place =
        s.v === "bottom"
          ? `left:${s.x}px;top:auto;bottom:${PAGE_H - s.y - s.h}px;width:${s.w}px;height:auto;max-height:${s.h}px`
          : s.v === "center"
            ? `left:${s.x}px;top:${s.y + s.h / 2}px;bottom:auto;width:${s.w}px;height:auto;max-height:${s.h}px;transform:translateY(-50%)`
            : `${box(s)};bottom:auto`;
      out.push(
        `${at}>.ss-cv-${part}{${place};${s.dark ? `${darkPart};` : ""}${s.align ? `text-align:${s.align};` : ""}${s.rule ? "border-top:3px solid var(--title);padding-top:12px;" : ""}}`
      );
    }
    out.push(
      `${at}>.ss-cv-title{font-size:${g.title[0]}px;line-height:1.02;max-width:none}`,
      `${at}>.ss-cv-title.ss-long{font-size:${g.title[1]}px;line-height:1.06}`
    );
    if (g.title[2]) out.push(`${at}>.ss-cv-title.ss-xlong{font-size:${g.title[2]}px}`);
    if (g.parts.hero) {
      const k = Math.min(1, g.parts.hero.w / HERO_W);
      out.push(
        `${at}>.ss-cv-hero .ss-hero-value{font-size:${Math.round(88 * k)}px}`,
        `${at}>.ss-cv-hero .ss-hero-value.ss-s64{font-size:${Math.round(64 * k)}px}`,
        `${at}>.ss-cv-hero .ss-hero-value.ss-s48{font-size:${Math.round(48 * k)}px}`
      );
    }
    if (g.heroUnit) out.push(`${at}>.ss-cv-hero{--accent:var(--${g.heroUnit})}`);
    if (g.parts.date) out.push(`${at}>.ss-cv-date{color:var(--faint)}`);
    if (g.parts.foot)
      out.push(
        `${at}>.ss-cv-foot{right:auto;bottom:auto;display:block;padding:8px 0 0}`,
        `${at}>.ss-cv-foot .ss-source{max-height:${Math.ceil(3 * o.foot * 1.35)}px}`
      );
    const meta = g.parts.meta;
    if (meta?.row)
      out.push(
        `${at}>.ss-cv-meta{grid-auto-flow:column;grid-template-rows:auto auto;grid-template-columns:none;gap:4px 28px;padding-top:10px}`
      );
    const contents = g.parts.contents;
    if (contents?.row)
      out.push(`${at}>.ss-cv-contents{grid-auto-flow:column;grid-auto-columns:minmax(0,1fr)}`);
    for (const rule of g.css ?? []) out.push(rule.replace(/&/g, at));
    return out;
  });
  const parts = [
    `.ss-cv-sub{font-size:20px;line-height:1.4;color:var(--body);max-width:none}`,
    `.ss-cv-sub .fig{color:var(--title)}`,
    `.ss-cv-meta{margin:0;border-top:1px solid var(--grid);align-content:start}`,
    `.ss-contents{list-style:none;margin:0;padding:0;counter-reset:cv;display:grid;gap:12px 24px;align-content:start}`,
    `.ss-contents>li{counter-increment:cv;position:relative;padding:4px 0 0 40px;border-top:1px solid var(--grid);font-size:16px;line-height:1.3;color:var(--ink)}`,
    `.ss-contents>li::before{content:counter(cv,decimal-leading-zero);position:absolute;left:0;top:7px;font-family:${o.mono};font-weight:500;font-size:12px;letter-spacing:.06em;color:var(--accent-ink)}`,
  ];
  return [...shapes, ...parts, ...covers].join("\n");
}
