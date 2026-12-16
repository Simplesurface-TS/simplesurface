import { CATEGORY_BLUEPRINT } from "./category.js";
import { COUNTRY_BLUEPRINT } from "./country.js";
import { MARKET_BLUEPRINT } from "./market.js";
import type { Blueprint, ReportType } from "./types.js";

export const BLUEPRINTS: Record<ReportType, Blueprint> = {
  market: MARKET_BLUEPRINT,
  category: CATEGORY_BLUEPRINT,
  country: COUNTRY_BLUEPRINT,
};

export * from "./types.js";
export * from "./families.js";
