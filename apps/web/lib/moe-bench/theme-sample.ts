/**
 * The slide theme's sample deck (the theme's draft → evals step, engine-launch-scope §12): the same slides laid out
 * with the live theme and with the caller's draft, so a bad colour or font shows before publish. Pure; no React.
 *
 * The slides are the design lab's library: a cover, then every block drawn with its sample figures (library-deck.ts),
 * through the same checks and layout the slide maker uses. Laid out in the browser with the shared design package, so
 * it costs nothing and needs no renderer: no model call, no file, no OnlyOffice.
 */

import {
  SLIDE_THEME_KEY,
  layoutCover,
  themeFromSkill,
  type DesignPalette,
  type SlideLayout,
} from "@simplesurface/shared/design";
import type { ContentKeyRow } from "@simplesurface/shared";

import type { DeckPage } from "@/components/slide-design/deck-types";
import { buildLibrary, type LibraryLab } from "@/components/slide-design/library-deck";
import type { SlidePreviewPage } from "@/lib/api-files";

export { SLIDE_THEME_KEY };

export const THEME_SAMPLE_COPY = {
  title: "Sample deck: draft vs live",
  here: "The same sample slides laid out with the live theme and with your draft. Read every slide before you publish: text must read on its background and the chart colours must stay apart.",
  live: "Live theme",
  draft: "Your draft",
  noDraft: "No draft of the slide theme. Edit it in Build (Design kit → Slide theme) to compare.",
  unreadable: (side: string, why: string) => `The ${side} theme can't be read: ${why}`,
  cover: {
    title: "Sample deck",
    subtitle: "How the slide theme looks",
    kind: "Theme preview",
    date: "Sample",
  },
} as const;

/** A lab with no report: only the library's sample-figure slides draw. */
const EMPTY_LAB: LibraryLab = {
  data: { report: { title: "Sample deck", fields: {}, evidence: {} } },
  fieldByEngineId: new Map(),
  book: new Map(),
  sections: [],
};

/**
 * The sample deck in one theme with what its checks found: the cover, and every library page, the ones a check failed
 * (not drawn, with the reason) included. The new Bench's Design shows both.
 */
export function sampleLibrary(palette: DesignPalette): { cover: SlideLayout; pages: DeckPage[] } {
  return {
    cover: layoutCover({ ...THEME_SAMPLE_COPY.cover }, palette),
    pages: buildLibrary({ lab: EMPTY_LAB, palette }).pages,
  };
}

/** The sample deck in one theme: the cover, then each library slide the theme lays out. */
export function sampleDeck(palette: DesignPalette): SlidePreviewPage[] {
  const { cover, pages: library } = sampleLibrary(palette);
  const pages: SlidePreviewPage[] = [{ page: 1, layout: cover }];
  for (const p of library)
    if (p.kind === "designed") pages.push({ page: pages.length + 1, layout: p.layout });
  return pages;
}

export type ThemeSide = { pages: SlidePreviewPage[] } | { error: string };

/**
 * One side's deck from a theme skill's text; the reason when it can't be read (a broken JSON block shows here).
 * `repoText` is the repo file's theme text (the key's default): the theme is laid onto it, the way the API lays a
 * published theme onto the repo's (themeFromSkill's `base`), so valid JSON with a key missing or of the wrong shape
 * draws that key in the repo's colour here too instead of crashing the sample deck.
 */
export function sideOf(text: unknown, repoText?: unknown): ThemeSide {
  if (typeof text !== "string") return { error: "the value is not text" };
  try {
    const base = typeof repoText === "string" ? themeFromSkill(repoText) : undefined;
    return { pages: sampleDeck(themeFromSkill(text, base)) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** The theme key's live text and the caller's draft text (null when there is no draft). */
export function themeTexts(row: ContentKeyRow | undefined): {
  live: unknown;
  draft: unknown | null;
} {
  if (!row) return { live: null, draft: null };
  const live = row.live ?? row.default;
  if (!row.draft) return { live, draft: null };
  return { live, draft: row.draft.value ?? row.default };
}
