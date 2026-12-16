/**
 * Design's data container (B5a): the one slide theme there is today (`skill:design/theme/SKILL.md`), live and your
 * draft, each laid out as the sample deck in the browser (no model, no file) with what V1 and V6 found; and the
 * layouts and chart kinds the code has, read-only.
 *
 * - A theme is read the way the API reads a published one: laid onto the repo's (themeFromSkill's `base`), so a theme
 *   with a key missing still draws. A theme that can't be read at all says why.
 * - The deck is the cover and every library page that can be drawn without a simpledoc. A page that a fit check
 *   failed stays in its place, not drawn, with the reason; pages that need a simpledoc's own numbers are left out.
 * - V6 measures in the theme's own font: the layout sets text with that font's widths (layout.ts `withFont`).
 */

import { useMemo } from "react";
import type { ContentKeyRow } from "@simplesurface/shared";
import {
  BLOCKS,
  BODY_BOTTOM,
  BODY_TOP,
  FURNITURE,
  OPENER,
  SKELETONS,
  SLIDE_THEME_KEY,
  regionBox,
  themeFromSkill,
  type Box,
  type DesignPalette,
  type SkeletonId,
} from "@simplesurface/shared/design";

import type { ContentStore } from "@/lib/moe-bench/content-api";

import { sampleLibrary, themeTexts } from "@/lib/moe-bench/theme-sample";
import type {
  ChartItem,
  DesignScreenData,
  FitFailure,
  LayoutItem,
  SamplePage,
  ThemeSide,
} from "./types";

export { SLIDE_THEME_KEY };

/** The checks Design shows: V1 (each block fits its region) and V6 (every text fits its measured space). */
const FIT_CHECKS = new Set(["V1", "V6"]);

/** Plain names for the blocks the sample deck draws. */
const BLOCK_NAME: Record<string, string> = {
  column: "Column chart",
  bar_ranked: "Ranked bars",
  stacked: "Stacked columns",
  line: "Line chart",
  donut: "Donut",
  waterfall: "Waterfall",
  scatter: "Scatter",
  area: "Stacked area",
  combo: "Columns and a line",
  table: "Table",
  kpi_tiles: "Headline figures",
  points: "Points with icons",
  two_sided: "Two sides",
  timeline: "Timeline",
  flow: "Flow",
  matrix_2x2: "2×2 matrix",
  profile: "Profile",
};

/** A library page's label in plain words: "Block: line · Sample data…" → "Line chart". */
function pageName(label: string): string {
  const head = label.split(" · ")[0] ?? label;
  const block = /^Block: (\S+)/.exec(head)?.[1];
  return block ? (BLOCK_NAME[block] ?? block) : head;
}

/** "V6: The headline runs to 3 lines" → V6 and its reason. */
function fitOf(line: string): FitFailure | { other: string } {
  const m = /^(V\d): ([\s\S]*)$/.exec(line);
  if (m && FIT_CHECKS.has(m[1]!)) return { check: m[1] as FitFailure["check"], reason: m[2]! };
  return { other: line };
}

/** The sample deck in one theme, with the fit failures on each page. */
function sampleDeckOf(palette: DesignPalette): SamplePage[] {
  const { cover, pages } = sampleLibrary(palette);
  const out: SamplePage[] = [
    {
      key: "cover",
      name: "Cover",
      layout: cover,
      fit: cover.overflow.map((reason) => ({ check: "V6", reason })),
    },
  ];
  for (const p of pages) {
    if (p.kind === "designed")
      out.push({ key: p.key, name: pageName(p.label), layout: p.layout, fit: [] });
    else if (p.kind === "failed") {
      const found = (p.badge?.detail ?? []).map(fitOf);
      // Failed for anything but fit (a page that needs a simpledoc's numbers): not part of the sample deck.
      if (!found.length || found.some((f) => "other" in f)) continue;
      out.push({ key: p.key, name: pageName(p.label), layout: null, fit: found as FitFailure[] });
    }
  }
  return out;
}

/** One side's theme and deck from the key's text; the reason when it can't be read. */
function themeSide(text: unknown, repoText: unknown): ThemeSide {
  if (typeof text !== "string") return { error: "the value is not text" };
  try {
    const base = typeof repoText === "string" ? themeFromSkill(repoText) : undefined;
    const palette = themeFromSkill(text, base);
    return { text, palette, deck: sampleDeckOf(palette) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// ---------------------------------------------------------------------------------------------- layouts and charts

const LAYOUT_COPY: Partial<Record<SkeletonId, { name: string; line: string }>> = {
  panel: {
    name: "Panel",
    line: "One chart or table with two to four takeaways beside it. The default.",
  },
  full: {
    name: "Full width",
    line: "One wide chart or table: long series, wide tables, flows, timelines.",
  },
  two: { name: "Two exhibits", line: "Two charts or tables side by side that make one point." },
  summary: {
    name: "Executive summary",
    line: "The answer first: findings with page pointers, and headline figures.",
  },
  opener: {
    name: "Section opener",
    line: "Made by code: the section's number, title, a short lede and its headlines.",
  },
};

const box = (b: Box, kind: LayoutItem["regions"][number]["kind"]) => ({ ...b, kind });

/** Where a layout puts things, from the code's geometry. `two` is decided per slide: drawn as halves. */
function regionsOf(id: SkeletonId): LayoutItem["regions"] {
  if (id === "opener")
    return [
      box(OPENER.picture, "band"),
      box(OPENER.number, "text"),
      box(OPENER.title, "text"),
      box(OPENER.lede, "text"),
      box(OPENER.list, "text"),
    ];
  const top = [box(FURNITURE.headline, "text")];
  const bottom = id === "summary" ? BODY_BOTTOM.plain : BODY_BOTTOM.withSowhat;
  const sowhat = id === "summary" ? [] : [box(FURNITURE.sowhat, "strip")];
  const body =
    id === "panel"
      ? [
          box(regionBox("two_thirds", BODY_TOP, bottom), "exhibit"),
          box(regionBox("one_third", BODY_TOP, bottom), "panel"),
        ]
      : id === "full"
        ? [box(regionBox("full", BODY_TOP, bottom), "exhibit")]
        : id === "two"
          ? [
              box(regionBox("half_left", BODY_TOP, bottom), "exhibit"),
              box(regionBox("half_right", BODY_TOP, bottom), "exhibit"),
            ]
          : [
              box(regionBox("two_thirds", BODY_TOP, bottom), "text"),
              box(regionBox("one_third", BODY_TOP, bottom), "exhibit"),
            ];
  return [...top, ...body, ...sowhat];
}

const LAYOUTS: LayoutItem[] = (Object.keys(SKELETONS) as SkeletonId[]).map((id) => ({
  id,
  name: LAYOUT_COPY[id]?.name ?? id,
  line: LAYOUT_COPY[id]?.line ?? SKELETONS[id].model.intent,
  regions: regionsOf(id),
}));

const CHART_LINE: Record<string, string> = {
  column: "Change over time, or size across a few groups.",
  bar_ranked: "A ranking: one measure across items at one time.",
  stacked: "Parts of a total across periods or groups; a mix shift in percent.",
  line: "A trend: one to four series over five or more periods.",
  donut: "Parts of one whole at one time, each part at least 5%.",
  waterfall: "From a start to an end through the steps up and down.",
  scatter: "Two measures for each item, to show how they relate.",
  area: "Parts of a total over many periods.",
  combo: "An amount and a rate over the same periods, each on its own axis.",
};

const REGION_NAME = {
  full: "full width",
  two_thirds: "two thirds",
  half: "half",
  one_third: "one third",
} as const;

/** The chart kinds the code draws: the blocks drawn as a native chart. */
const CHARTS: ChartItem[] = Object.values(BLOCKS)
  .filter((b) => b.code.pptx.primitive === "addChart")
  .map((b) => ({
    id: b.id,
    name: BLOCK_NAME[b.id] ?? b.id,
    line: CHART_LINE[b.id] ?? b.model.needs,
    fits: b.model.fits.map((r) => REGION_NAME[r]),
  }));

// ---------------------------------------------------------------------------------------------------- the container

export function useDesignData(store: ContentStore): DesignScreenData {
  const row: ContentKeyRow | null = store.rowOf(SLIDE_THEME_KEY);
  const { live, draft } = themeTexts(row ?? undefined);
  const repo = row?.default;
  // Keyed on the texts (strings compare by value), so a refresh of the keys lays nothing out again.
  const liveSide = useMemo(() => (live !== null ? themeSide(live, repo) : null), [live, repo]);
  const draftSide = useMemo(() => (draft !== null ? themeSide(draft, repo) : null), [draft, repo]);
  return { store, row, live: liveSide, draft: draftSide, layouts: LAYOUTS, charts: CHARTS };
}
