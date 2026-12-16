/**
 * Icons on a simpleslides page (W2-B): a short list of Lucide icons (lucide-static, ISC) the writer may place on pillars,
 * process steps, summary cards and the labels of a bar_ranked chart. Kept apart from the design library's
 * storyboard icons (shared design/library.ts), so the old slide builder is untouched.
 *
 * The written form is a token, `<span class="ss-icon ss-icon-truck"></span>`: an empty span the sanitiser keeps, so
 * hand editing and source numbers read the same runs in the written and the drawn page (shared slideRuns skips it).
 * Code draws it as the same span with the icon's inline SVG in it (assemble.ts), in the page's colour (currentColor): a
 * Style's kit CSS may set its colour, stroke and container (`.ss-icon`, `.ss-icon svg`). The deck's .pptx draws each as
 * a PNG at ICON_SCALE times its box (export-pptx.ts), rendered here with sharp: never pptxgenjs's SVG, whose Node
 * fallback is a broken picture.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * The slide types whose items are a set that takes icons (fix-walk-1205): the writer of such a page is told so (make.ts,
 * pageLines `icons`), as the plan row names its type. Any other page takes none, but for a bar_ranked chart's labels.
 * Not summary (review-1392): no summary example draws its points as cards or list items, so the line would point its
 * writer at the ask card or the next steps instead.
 */
const ICON_TYPES: readonly string[] = ["pillars", "process"];
export const isIconType = (type: string): boolean => ICON_TYPES.includes(type);

/** The icons a page may name. Concrete things a research deck shows: modes, places, sectors, money, people, risk. */
export const SIMPLE_ICONS = [
  // Moving things
  "truck",
  "bike",
  "scooter",
  "footprints",
  "car",
  "bus",
  "plane",
  "ship",
  "train-front",
  "package",
  // Places
  "factory",
  "building-2",
  "landmark",
  "store",
  "house",
  "globe",
  "map-pin",
  // Energy and nature
  "zap",
  "battery-charging",
  "sun",
  "wind",
  "flame",
  "droplet",
  "leaf",
  "recycle",
  "thermometer",
  // Technology
  "cpu",
  "bot",
  "server",
  "cloud",
  "network",
  "smartphone",
  // Rules and trust
  "shield-check",
  "lock",
  "scale",
  "gavel",
  "handshake",
  // Money
  "wallet",
  "banknote",
  "coins",
  "piggy-bank",
  "receipt",
  "credit-card",
  // Measures
  "chart-column",
  "trending-up",
  "trending-down",
  "target",
  "gauge",
  // People
  "users",
  "user-check",
  "briefcase",
  "graduation-cap",
  "heart-pulse",
  // Work and ideas
  "file-text",
  "database",
  "search",
  "lightbulb",
  "rocket",
  "clock",
  "calendar",
  "layers",
  "puzzle",
] as const;

type SimpleIcon = (typeof SIMPLE_ICONS)[number];

const KNOWN: ReadonlySet<string> = new Set(SIMPLE_ICONS);
export const isSimpleIcon = (name: string): name is SimpleIcon => KNOWN.has(name);

/** A page icon's box, in px: the measure (fit.ts) and the drawing agree on it. */
export const ICON_PX = 28;
/** An icon beside a bar's label on a chart, in px. */
export const BAR_ICON_PX = 24;
/** The line width, in the icon's 24-unit grid (the boards' 1.714 at 28px, rounded). */
export const ICON_STROKE = 1.75;
/** How many times its box an icon's PNG is drawn in the .pptx, so it stays crisp when the slide is shown large. */
export const ICON_SCALE = 4;
/** The most bars a chart may give icons to. */
export const MAX_ICON_BARS = 8;

/** The token's class and an icon's own class ("ss-icon-truck"). */
export const ICON_CLASS = "ss-icon";
const NAMED = /^ss-icon-([a-z0-9-]+)$/;

/** The icon an element's classes name ("ss-icon ss-icon-truck" → "truck"), or null when they name none. */
export function iconNameOf(cls: string): string | null {
  for (const c of cls.split(/\s+/)) {
    const m = NAMED.exec(c);
    if (m && m[1] !== "svg") return m[1]!;
  }
  return null;
}

/** Whether an element's classes make it an icon token. */
export const isIconClass = (cls: string): boolean => ` ${cls} `.includes(` ${ICON_CLASS} `);

/* ── The drawing ─────────────────────────────────────────────────── */

const require = createRequire(import.meta.url);
let iconDir: string | null | undefined;
const bodies = new Map<string, string | null>();

/** An icon's marks (its paths and circles), as Lucide draws them on its 24-unit grid; null for a name not listed. */
export function iconBody(name: string): string | null {
  if (!isSimpleIcon(name)) return null;
  if (iconDir === undefined) {
    try {
      iconDir = path.join(path.dirname(require.resolve("lucide-static/package.json")), "icons");
    } catch {
      iconDir = null;
    }
  }
  if (!iconDir) return null;
  if (!bodies.has(name)) {
    let body: string | null = null;
    try {
      const svg = readFileSync(path.join(iconDir, `${name}.svg`), "utf8");
      const m = /<svg\b[^>]*>([\s\S]*?)<\/svg>/.exec(svg);
      body = m ? m[1]!.replace(/\s*\n\s*/g, "").replace(/\s+\/>/g, "/>") : null;
    } catch {
      body = null;
    }
    bodies.set(name, body);
  }
  return bodies.get(name) ?? null;
}

/**
 * An icon as inline SVG `px` square, in `color` (currentColor: the page's words' colour, which a Style's kit CSS sets).
 * Presentation attributes only, so any kit CSS rule overrides them.
 */
export function iconSvg(name: string, px: number = ICON_PX, color = "currentColor"): string | null {
  const body = iconBody(name);
  if (body === null) return null;
  const marks = color === "currentColor" ? body : body.replace(/currentColor/g, color);
  return `<svg class="ss-icon-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${px}" height="${px}" fill="none" stroke="${color}" stroke-width="${ICON_STROKE}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${marks}</svg>`;
}

/**
 * The span code draws for a token: on the line, its middle on the words' middle. Code's own style, never the writer's:
 * the box is the one fit.ts measures.
 */
const ICON_SPAN_STYLE = "display:inline-block;vertical-align:middle;line-height:0";

/** A token as the page draws it; null for a name not listed. */
export function iconHtml(name: string): string | null {
  const svg = iconSvg(name);
  return svg === null
    ? null
    : `<span class="${ICON_CLASS} ${ICON_CLASS}-${name}" style="${ICON_SPAN_STYLE}">${svg}</span>`;
}

/* ── The .pptx's pictures ────────────────────────────────────────── */

/** One icon picture the .pptx draws: its name, colour ("RRGGBB"), box (px) and line width (px at that box). */
export type IconWant = { name: string; color: string; px: number; stroke?: number };

export const iconKey = (w: IconWant): string =>
  `${w.name}|${w.color}|${Math.round(w.px * 100) / 100}|${w.stroke ?? ICON_STROKE}`;

/**
 * Each icon picture rendered with sharp (async, before the slides are drawn: drawing is synchronous), as a PNG
 * ICON_SCALE times its box, by iconKey. A name not listed has none.
 */
export async function iconPngs(wants: readonly IconWant[]): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  if (!wants.length) return out;
  const { default: sharp } = await import("sharp");
  for (const w of wants) {
    const key = iconKey(w);
    if (out.has(key)) continue;
    const body = iconBody(w.name);
    if (body === null) continue;
    const size = Math.max(1, Math.round(w.px * ICON_SCALE));
    // The line is as wide on the picture as on the page: px on the page, in the 24-unit grid.
    const stroke = w.stroke ?? ICON_STROKE;
    const c = `#${w.color}`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="${c}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${body.replace(/currentColor/g, c)}</svg>`;
    out.set(
      key,
      await sharp(Buffer.from(svg), { density: 72 })
        .resize(size, size)
        .png({ compressionLevel: 9 })
        .toBuffer()
    );
  }
  return out;
}
