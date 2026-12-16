import { describe, expect, it } from "vitest";
import { summarizeCoverageByCountry } from "../src/sync/coverage.js";
import type { WbObservationRow } from "../src/wb/types.js";

function obs(iso3: string, date: string, value: number | null): WbObservationRow {
  return {
    indicator: { id: "SH.XPD.CHEX.GD.ZS", value: "Current health expenditure (% of GDP)" },
    country: { id: iso3, value: iso3 },
    countryiso3code: iso3,
    date,
    value,
  };
}

describe("summarizeCoverageByCountry", () => {
  it("brief §1 fixture: a null newest period with a non-null earlier one yields hasData=true and the earlier period", () => {
    // mrv=5 for one country, newest year (2024) not yet published.
    const rows = [
      obs("IND", "2024", null),
      obs("IND", "2023", 3.33944035),
      obs("IND", "2022", 3.39623499),
      obs("IND", "2021", 3.3468093),
      obs("IND", "2020", 3.34146094),
    ];
    const summary = summarizeCoverageByCountry(rows);
    expect(summary.get("IND")).toEqual({ hasData: true, latestPeriod: "2023" });
  });

  it("is genuinely false when every returned period is null", () => {
    const rows = [obs("XYZ", "2024", null), obs("XYZ", "2023", null)];
    const summary = summarizeCoverageByCountry(rows);
    expect(summary.get("XYZ")).toEqual({ hasData: false, latestPeriod: null });
  });

  it("never emits has_data=false alongside a non-null latest_period", () => {
    const rows = [obs("IND", "2024", null), obs("IND", "2023", 100)];
    const summary = summarizeCoverageByCountry(rows);
    const ind = summary.get("IND")!;
    expect(ind.hasData === false && ind.latestPeriod !== null).toBe(false);
  });

  it("picks the most recent non-null period, not just the first non-null one encountered", () => {
    // Out of order on purpose — must sort, not take array order.
    const rows = [obs("IND", "2021", 10), obs("IND", "2023", 30), obs("IND", "2022", 20)];
    const summary = summarizeCoverageByCountry(rows);
    expect(summary.get("IND")).toEqual({ hasData: true, latestPeriod: "2023" });
  });

  it("summarizes multiple countries independently", () => {
    const rows = [obs("IND", "2023", 5), obs("KEN", "2024", null), obs("KEN", "2023", null)];
    const summary = summarizeCoverageByCountry(rows);
    expect(summary.get("IND")).toEqual({ hasData: true, latestPeriod: "2023" });
    expect(summary.get("KEN")).toEqual({ hasData: false, latestPeriod: null });
  });

  it("falls back to country.id when countryiso3code is empty (coverage brief §1a, GEM/source 15)", () => {
    const rows = [
      {
        ...obs("IND", "2026M02", 4.2),
        countryiso3code: "",
        country: { id: "IND", value: "India" },
      },
      obs("KEN", "2023", 5),
    ];
    const summary = summarizeCoverageByCountry(rows);
    expect(summary.get("IND")).toEqual({ hasData: true, latestPeriod: "2026M02" });
    expect(summary.get("KEN")).toEqual({ hasData: true, latestPeriod: "2023" });
  });

  it("skips rows with no resolvable country code at all", () => {
    const rows = [
      {
        ...obs("IND", "2023", 5),
        countryiso3code: "",
        country: { id: "Advanced Economies", value: "Advanced Economies" },
      },
      obs("KEN", "2023", 5),
    ];
    const summary = summarizeCoverageByCountry(rows);
    expect(summary.has("")).toBe(false);
    expect(summary.get("KEN")).toEqual({ hasData: true, latestPeriod: "2023" });
  });
});
