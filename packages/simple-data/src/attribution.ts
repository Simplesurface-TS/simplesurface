export const CC_BY_ATTRIBUTION =
  "Source: World Bank Open Data (CC BY 4.0) — https://datacatalog.worldbank.org/public-licenses#cc-by";

export interface Attribution {
  text: string;
  wbLastUpdated: string | null;
  retrievedAt: string;
}

/**
 * Every surface that displays a value must carry this: the CC-BY attribution plus
 * both timestamps (when the WB last updated the underlying figure, and when we
 * retrieved/served it). This is what lets a stored latest-only number be audited
 * later even though it may have since been revised upstream.
 */
export function buildAttribution(
  wbLastUpdated: string | null,
  retrievedAt: Date = new Date()
): Attribution {
  return {
    text: CC_BY_ATTRIBUTION,
    wbLastUpdated,
    retrievedAt: retrievedAt.toISOString(),
  };
}
