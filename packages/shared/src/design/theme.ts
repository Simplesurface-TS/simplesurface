/**
 * The slide theme's file format (packages/shared/skills/design/theme/SKILL.md, content key
 * `skill:design/theme/SKILL.md`): the JSON block under the "## Theme" heading is the DesignPalette, font included.
 * Read and used as written; there are no checks (CEO, 22 Oct 2026). The API draws slides with it
 * (apps/api/src/slide-maker/theme.ts); the bench lays out a sample deck with the draft and the live theme from it.
 */
import type { DesignPalette } from "./frame.js";

/** The content key that holds the slide theme. */
export const SLIDE_THEME_KEY = "skill:design/theme/SKILL.md";

/**
 * The JSON block under the skill's "## Theme" heading. Throws when there is no block or no JSON.
 *
 * With `base` (the repo's theme), the parsed theme is laid onto it (themeOnto), so a published theme with valid JSON
 * but a key missing or of the wrong shape can never crash the layout of every deck (review of PR #915, finding 5).
 * Without it, the JSON is returned as it is.
 */
export function themeFromSkill(skillText: string, base?: DesignPalette): DesignPalette {
  const at = skillText.search(/^## Theme\s*$/m);
  const block = /```json\s*\n([\s\S]*?)\n```/.exec(at >= 0 ? skillText.slice(at) : skillText);
  if (!block) throw new Error("The slide theme has no JSON block under ## Theme");
  const parsed: unknown = JSON.parse(block[1]!);
  return base ? themeOnto(base, parsed) : (parsed as DesignPalette);
}

const isString = (v: unknown): v is string => typeof v === "string";
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A value on one line, spaced as the skill file writes it: `["#1F9A90", "#2A5B9A"]`, `{ "bg": "#F7E6E0" }`. */
function inline(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(inline).join(", ")}]`;
  if (isRecord(v))
    return `{ ${Object.entries(v)
      .map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`)
      .join(", ")} }`;
  return JSON.stringify(v);
}

/**
 * The theme as the skill file writes it: a key a line; an object of objects (`rating`) a level a line, and a long flat
 * object (`slides`) a key a line, as Prettier sets it.
 */
function themeJson(theme: Record<string, unknown>): string {
  const lines = Object.entries(theme).map(([k, v]) => {
    const nested =
      isRecord(v) &&
      (Object.values(v).every(isRecord) || `  ${JSON.stringify(k)}: ${inline(v)},`.length > 100);
    const value = nested
      ? `{\n${Object.entries(v)
          .map(([l, x]) => `    ${JSON.stringify(l)}: ${inline(x)}`)
          .join(",\n")}\n  }`
      : inline(v);
    return `  ${JSON.stringify(k)}: ${value}`;
  });
  return `{\n${lines.join(",\n")}\n}`;
}

/**
 * The skill text with `theme` written into its JSON block under "## Theme" (the inverse of themeFromSkill). Every other
 * line of the skill stays as it was. Throws when there is no block to write into.
 */
export function themeToSkill(skillText: string, theme: DesignPalette): string {
  const at = skillText.search(/^## Theme\s*$/m);
  const from = at >= 0 ? at : 0;
  const rest = skillText.slice(from);
  const block = /```json\s*\n([\s\S]*?)\n```/.exec(rest);
  if (!block) throw new Error("The slide theme has no JSON block under ## Theme");
  // The block's JSON ends just before its closing fence (a newline, then three backticks).
  const start = from + block.index + block[0].length - 4 - block[1]!.length;
  const json = themeJson(theme as unknown as Record<string, unknown>);
  return skillText.slice(0, start) + json + skillText.slice(start + block[1]!.length);
}

/**
 * `theme` laid onto `base`, key by key. A crash guard, not a taste check: a value of the shape the layout reads (a
 * string colour, a non-empty list of string colours, a rating level's string bg/fg/mark) is used as written; anything
 * else keeps the base's. Keys the palette does not have are dropped.
 */
export function themeOnto(base: DesignPalette, theme: unknown): DesignPalette {
  if (!isRecord(theme)) return base;
  const out: Record<string, unknown> = { ...base };
  for (const [key, def] of Object.entries(base)) {
    const v = theme[key];
    if (key === "series") {
      if (Array.isArray(v) && v.length > 0 && v.every(isString)) out.series = v;
    } else if (key === "rating") {
      const rating = { ...base.rating };
      if (isRecord(v))
        for (const level of Object.keys(rating) as (keyof DesignPalette["rating"])[]) {
          const r = v[level];
          if (!isRecord(r)) continue;
          const b = rating[level];
          rating[level] = {
            bg: isString(r.bg) ? r.bg : b.bg,
            fg: isString(r.fg) ? r.fg : b.fg,
            mark: isString(r.mark) ? r.mark : b.mark,
          };
        }
      out.rating = rating;
    } else if (key === "slides") {
      // The simpleslides tokens: a published colour replaces its default; a key the base does not have is kept too.
      if (isRecord(v))
        out.slides = {
          ...(isRecord(def) ? def : {}),
          ...Object.fromEntries(Object.entries(v).filter(([, c]) => isString(c))),
        };
    } else if (isString(def) && isString(v)) out[key] = v;
  }
  // The font is optional in the palette (absent = Arial), so the base may not carry it.
  if (isString(theme.font)) out.font = theme.font;
  // So are the dark ground's series (colour-gaps), and they are the theme's own only: a theme without them (a
  // template's palette, a theme published before them) never takes the base's (classic's), so its dark charts draw
  // its own series as before. A non-empty list of string colours is used as written.
  // Set in the base's place, so a theme written back (themeToSkill) keeps its key order.
  const dark = theme.darkSeries;
  if (Array.isArray(dark) && dark.length > 0 && dark.every(isString)) out.darkSeries = dark;
  else delete out.darkSeries;
  return out as unknown as DesignPalette;
}
