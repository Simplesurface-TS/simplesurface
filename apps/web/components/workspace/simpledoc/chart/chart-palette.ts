/**
 * Chart colours. On screen they are the app's tokens, so the chart follows the cream paper look and flips with
 * `.dark`; for a copied PNG they are the same hues as plain hex (an image has no page to read tokens from) on white.
 */
export interface ChartPalette {
  series: readonly string[];
  /** Text on marks and the title. */
  ink: string;
  /** Axis text, legend and source line. */
  axis: string;
  grid: string;
  /** Plot background (the PNG fills it; on screen the page shows through). */
  paper: string;
  /** The gap between pie slices. */
  gap: string;
  font: string;
}

export const SCREEN_PALETTE: ChartPalette = {
  series: [
    "var(--color-accent-amber-muted, #c99a3d)",
    "var(--color-semantic-info, #5c7a9b)",
    "var(--color-semantic-success, #5b8c5a)",
    "var(--color-semantic-error, #b85c5c)",
    "var(--color-ink-medium, #6b6b6b)",
    "var(--color-accent-amber-light, #e8c96a)",
  ],
  ink: "var(--color-ink-black, #1a1a1a)",
  axis: "var(--color-ink-medium, #6b6b6b)",
  grid: "var(--color-paper-parchment, #ded4c2)",
  paper: "transparent",
  gap: "var(--color-paper-white, #fff8f0)",
  font: "var(--font-body, system-ui, sans-serif)",
};

export const EXPORT_PALETTE: ChartPalette = {
  series: ["#c99a3d", "#5c7a9b", "#5b8c5a", "#b85c5c", "#6b6b6b", "#e8c96a"],
  ink: "#1a1a1a",
  axis: "#6b6b6b",
  grid: "#e5dbc8",
  paper: "#ffffff",
  gap: "#ffffff",
  font: "Arial, Helvetica, sans-serif",
};

export const seriesColor = (palette: ChartPalette, i: number): string =>
  palette.series[i % palette.series.length]!;
