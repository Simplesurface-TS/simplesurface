// The composer's blueprint families (the chips). Three have a blueprint today; the others are
// listed as not available yet.
import type { ReportType } from "./types.js";

export const FAMILIES = [
  { id: "category-watch", label: "Procurement category watch", type: "category" },
  { id: "market-size", label: "Market size reference", type: "market" },
  { id: "annual-ranking", label: "Annual ranking", type: null },
  { id: "market-report-from-data", label: "Market report from data", type: null },
  { id: "webinar-thought-leadership", label: "Webinar and thought leadership", type: null },
  { id: "country-overview", label: "Country overview", type: "country" },
] as const satisfies readonly { id: string; label: string; type: ReportType | null }[];

export type FamilyId = (typeof FAMILIES)[number]["id"];
export type AvailableFamilyId = Extract<(typeof FAMILIES)[number], { type: ReportType }>["id"];

export const AVAILABLE_FAMILY_IDS = FAMILIES.filter((f) => f.type !== null).map(
  (f) => f.id
) as AvailableFamilyId[];

export function typeOfFamily(id: AvailableFamilyId): ReportType {
  return FAMILIES.find((f) => f.id === id)!.type as ReportType;
}
