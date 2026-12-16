/**
 * Compact number formatting shared across the canvas (chart axes /
 * tooltips) and the simple.data feature module.
 *
 * `chart-block-node.tsx` is a generic canvas component and must not
 * import from the `simple-data` feature module, so this logic lives
 * here as the single implementation. `formatDataValue` in
 * `apps/web/lib/simple-data.ts` delegates to this function rather
 * than duplicating it.
 */
export function formatCompactNumber(value: number, unit?: string | null): string {
  const absolute = Math.abs(value);
  const compact =
    absolute >= 1_000_000_000_000
      ? `${(value / 1_000_000_000_000).toFixed(2)}T`
      : absolute >= 1_000_000_000
        ? `${(value / 1_000_000_000).toFixed(2)}B`
        : absolute >= 1_000_000
          ? `${(value / 1_000_000).toFixed(2)}M`
          : absolute >= 1_000
            ? `${(value / 1_000).toFixed(1)}K`
            : new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value);
  return unit === "%" ? `${compact}%` : compact;
}
