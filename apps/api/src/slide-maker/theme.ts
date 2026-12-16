/**
 * The slide theme: the colours and the font every slide is drawn in (the screen preview, the bench's sample deck and
 * the .pptx). It is content, not code (22 Oct 2026): the JSON block under "## Theme" in
 * packages/shared/skills/design/theme/SKILL.md, content key `skill:design/theme/SKILL.md`, edited on the bench like any
 * skill. Code reads it and uses it as written. There are no checks on it (CEO, 22 Oct): quality comes from the
 * guidance in the skill file and from the bench's sample deck (draft vs live) before publish. The repo file is the
 * default, so an empty store draws today's look.
 *
 * One crash guard, not a taste check (review of PR #915, finding 5): a published theme is laid onto the repo file's,
 * key by key (themeOnto), so valid JSON with a key missing or of the wrong shape draws that key in the repo's colour
 * instead of crashing the layout of every deck.
 *
 * The look (decks S5; the looks engine): a deck carries the id of the look it is drawn in (SlidePlan.look, the simpleslides
 * kit's look), offer to start to job to plan to every later edit. A look is Bench content, a `slides:look/<id>` record
 * (simpleslides/bench/looks.ts): adding one is content, never code. "classic" is the theme skill above as it stands; any
 * other look's colours are laid onto it token by token. An id nothing knows draws classic, so a deck can never fail for
 * want of a look. The simpleslides editor's Look menu lists slideLooks().
 */
import { slidesKey, type SlideLookRecord } from "@simplesurface/shared";
import {
  SLIDE_THEME_KEY,
  inkOn,
  themeFromSkill,
  themeOnto,
  type DesignPalette,
} from "@simplesurface/shared/design";
import { kitFileText } from "../document-agents/skills.js";
import { derive, registeredDefaults } from "../moe-content/store.js";
import {
  DEFAULT_LOOK,
  framesPages,
  lookRecord,
  offeredLooks,
} from "../simpleslides/bench/looks.js";
import { YOUR_TEMPLATE_TAG, isWorkspaceLookId } from "../simpleslides/bench/workspace-looks.js";

const MISSING =
  "The slide theme skill (packages/shared/skills/design/theme/SKILL.md) was not found";

/** The repo file's theme: what a published theme is laid onto. */
function repoTheme(): DesignPalette {
  const text = registeredDefaults().get(SLIDE_THEME_KEY);
  if (typeof text !== "string") throw new Error(MISSING);
  return themeFromSkill(text);
}

/** A look's id (`slides:look/<id>`): any string a record may be stored under; "classic" is the default. */
export type SlideLook = string;

export { DEFAULT_LOOK };

/**
 * Every look a deck can be switched to, the default first: the looks offered now (published, not drafts). What the
 * simpleslides editor offers (3.5.12); a look added on the Bench is offered with no other change.
 */
export function slideLooks(): SlideLook[] {
  const all = offeredLooks().map((l) => l.id);
  return [DEFAULT_LOOK, ...all.filter((l) => l !== DEFAULT_LOOK)];
}

/** A look id as a known look: an id with a record keeps it; an id nothing knows (or none) is classic. */
export function lookOf(look: unknown): SlideLook {
  return typeof look === "string" && look !== DEFAULT_LOOK && lookRecord(look)
    ? look
    : DEFAULT_LOOK;
}

/** The theme skill as the request's content scope resolves it: parsed once per version (derive). */
function classicTheme(): DesignPalette {
  return derive("slideTheme", [SLIDE_THEME_KEY], () => {
    const text = kitFileText("design", "theme/SKILL.md");
    if (text === null) throw new Error(MISSING);
    return themeFromSkill(text, repoTheme());
  });
}

/**
 * A look's colours laid onto the theme: its `slides` tokens over the theme's (a token it leaves out keeps the theme's),
 * and its chart series, when it has them, for the theme's. colour-gaps: its dark ground's series (`darkSeries`) are its
 * own only: a look without them never takes the theme's (classic's), so it draws its dark charts as before.
 */
export function lookOnto(base: DesignPalette, rec: SlideLookRecord): DesignPalette {
  const { darkSeries: _theme, ...laid } = themeOnto(base, {
    ...base,
    slides: { ...(base.slides ?? {}), ...rec.palette.slides },
    ...(rec.palette.series?.length ? { series: rec.palette.series } : {}),
    ...drawnInLook(base, rec),
  });
  return rec.palette.darkSeries?.length ? { ...laid, darkSeries: rec.palette.darkSeries } : laid;
}

/**
 * The colours the design library draws a page's charts and tables in (paper, inks, rules, the lead mark, the context
 * grey, the series), taken from the look's own page tokens, for a person's template look or a look on a dark ground.
 * Staging walk, 26 Nov: those kept classic's, so a template's chart was classic teal and grey, and on a dark template
 * its value and axis labels were classic's dark inks on the dark page (unreadable). W3-B: a Style whose forms reframe
 * its pages (a rail, band or panel: the Wave 3 Styles) draws its charts in its own colours too: Charter's column chart
 * was classic teal beside its burgundy ranked bar. A cover variant alone moves no chart colour. before-live-1 (F1): a
 * light Style that frames no page (Atlas, Ledger) asks for it with `palette.charts: "own"`: without it, its column,
 * doughnut, area, combo, scatter and waterfall charts drew the house teal beside its own ranked, stacked and line
 * series. Every other look draws as before (classic and Editorial on a light ground: none of their colours move).
 */
function drawnInLook(base: DesignPalette, rec: SlideLookRecord): Partial<DesignPalette> {
  if (!ownCharts(rec)) return {};
  const t = rec.palette.slides as Record<string, string | undefined>;
  const set = (key: keyof DesignPalette, token: string | undefined) =>
    token ? { [key]: token } : {};
  // The lead mark first (a chart's focus is drawn in it), then the look's own series, then the base's for the rest.
  const lead = t.seriesLead ?? t.accent;
  const own = rec.palette.series?.length ? rec.palette.series : [t.series2, t.series3];
  const mine = [...new Set([lead, ...own].filter((c): c is string => !!c))];
  return {
    ...set("paper", t.ground),
    ...set("ink", t.body ?? t.ink),
    ...set("inkMuted", t.muted),
    ...set("inkFaint", t.faint),
    ...set("rule", t.rule),
    ...set("gridline", t.grid),
    ...set("titleInk", t.title),
    ...set("eyebrowInk", t.accentInk),
    ...set("accent", lead),
    ...set("grey", t.seriesContext),
    ...set("tint", t.panel),
    ...set("tableRule", t.rule),
    ...set("tableHeadRule", t.title),
    ...set("tableHeadInk", t.title),
    ...(mine.length ? { series: [...mine, ...base.series.slice(mine.length)] } : {}),
  };
}

/**
 * Whether a look draws its charts in its own colours (drawnInLook): a look on a dark ground, a person's template look,
 * a Style whose forms reframe its pages, or one that asks for it (`palette.charts: "own"`).
 */
function ownCharts(rec: SlideLookRecord): boolean {
  const ground = (rec.palette.slides as Record<string, string | undefined>).ground;
  return (
    (!!ground && inkOn(ground) === "#FFFFFF") ||
    framesPages(rec) ||
    rec.tags.includes(YOUR_TEMPLATE_TAG) ||
    rec.palette.charts === "own"
  );
}

/** A frozen look's palettes (a deck's kit keeps its look's record), by the record's colours and the theme they lie on. */
const frozen = new Map<string, { base: DesignPalette; out: DesignPalette }>();
const FROZEN_MAX = 128;

/**
 * The palette of a look record as a deck froze it (PR-B: the kit keeps the record it was made in, so a later Bench
 * edit to the look never restyles it): its colours laid onto the theme, kept per record's colours (most recent first,
 * at most FROZEN_MAX, so a hundred looks in use do not thrash).
 */
export function lookPalette(rec: SlideLookRecord): DesignPalette {
  const base = classicTheme();
  // A look that draws its charts in its own colours (ownCharts: a dark ground, a template, forms that reframe its
  // pages, or `palette.charts: "own"`) is another palette from the same colours without it.
  const key = `${JSON.stringify(rec.palette)}${ownCharts(rec) ? "|own" : ""}`;
  const hit = frozen.get(key);
  if (hit && hit.base === base) {
    frozen.delete(key);
    frozen.set(key, hit);
    return hit.out;
  }
  const out = lookOnto(base, rec);
  frozen.set(key, { base, out });
  if (frozen.size > FROZEN_MAX) frozen.delete(frozen.keys().next().value!);
  return out;
}

/**
 * The theme a look is drawn in: classic is the theme skill itself (the same object, as before the looks engine); any
 * other look is its record laid onto it, once per version of the two. An id nothing knows is classic.
 *
 * A workspace look (`ws-<uuid>`) is updated in place when its template is read again (#1319: same id, new record), so
 * it is never kept under its id: it is its record as it is now, kept by that record's colours (lookPalette).
 */
export function slideTheme(look?: string | null): DesignPalette {
  const base = classicTheme();
  const id = lookOf(look);
  if (id === DEFAULT_LOOK) return base;
  if (isWorkspaceLookId(id)) {
    const rec = lookRecord(id);
    return rec ? lookPalette(rec) : base;
  }
  const key = slidesKey("look", id);
  return derive(`slideTheme:${id}`, [SLIDE_THEME_KEY, key], () => {
    const rec = lookRecord(id);
    return rec ? lookOnto(base, rec) : base;
  });
}

/** Each lab palette laid onto the base it was last laid onto (the base changes only with the content version). */
const laidOnto = new WeakMap<DesignPalette, { base: DesignPalette; out: DesignPalette }>();

/**
 * The palette a deck is drawn in: its look's theme, or (lab template-reader only) the template's palette the plan
 * carries, laid onto that theme key by key so nothing missing can crash a layout. No lab palette: exactly
 * slideTheme(look), the same object, so a normal deck draws as before.
 */
export function paletteOf(look?: string | null, lab?: DesignPalette | null): DesignPalette {
  const base = slideTheme(look);
  if (!lab) return base;
  const hit = laidOnto.get(lab);
  if (hit && hit.base === base) return hit.out;
  const laid = themeOnto(base, lab);
  // themeOnto keeps only the palette's own keys (and font): the measuring font and the frame ride along by hand.
  const out =
    typeof lab.measureFont === "string" || lab.frame
      ? {
          ...laid,
          ...(typeof lab.measureFont === "string" ? { measureFont: lab.measureFont } : {}),
          ...(lab.frame ? { frame: lab.frame } : {}),
        }
      : laid;
  laidOnto.set(lab, { base, out });
  return out;
}
