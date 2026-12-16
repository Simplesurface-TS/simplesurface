/**
 * The design pass (DESIGN-LIBRARY-2026-09-28): the storyboard a model returns for a checked
 * section, the library it chooses from, the checks code runs (V1–V8), and the one layout both
 * renderers draw from (measured with Arial's widths). Pure: no DOM, no network, no model calls.
 *
 *   storyboard → checkStoryboard (resolve refs, check, lay out) → elements → HTML | .pptx
 */
export * from "./geometry.js";
export * from "./metrics.js";
export { SLIDE_THEME_KEY, themeFromSkill, themeOnto, themeToSkill } from "./theme.js";
export * from "./numbers.js";
export * from "./figures.js";
export * from "./storyboard.js";
export * from "./chart-kinds.js";
export * from "./library.js";
export * from "./elements.js";
export {
  Frame,
  BLOCK_SIZES,
  textBox,
  runsOf,
  plainRuns,
  numRun,
  type BlockSizes,
  type DesignPalette,
  type RunData,
  type TextOpts,
} from "./frame.js";
export * from "./resolve.js";
export { cleanSlideWords, cleanWords, doubledAfterFigure } from "./clean.js";
export {
  layoutSlide,
  layoutCover,
  layoutOpener,
  numbersOf,
  blockNumbers,
  regionsOf,
  twoRegions,
  type LayoutContext,
  type SlideLayout,
  type CoverInput,
  type OpenerInput,
} from "./layout.js";
export type { DeckFrame, EyebrowNumber, PageFormat } from "./deck-frame.js";
export {
  unitsOf,
  unitLine,
  labelOf,
  niceScale,
  isPeriodLabel,
  DONUT_LEGEND_GAP,
  type Units,
} from "./charts.js";
export { drawBlock } from "./blocks.js";
export { elementsToSvg, type KitType } from "./svg.js";
export { reconcileHeader } from "./units.js";
export * from "./heal.js";
export * from "./checks.js";
export * from "./written.js";
export * from "./content.js";
export * from "./eligible.js";
export { pageMeasures, COVERAGE_GRID_PT, type PageMeasures } from "./measures.js";
