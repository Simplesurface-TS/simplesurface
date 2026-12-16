// @vitest-environment jsdom

/**
 * Coverage brief §2/§2a — never-checked must not render as confirmed-absent.
 * Exercises the pure availability classifier/sort directly (no network, no
 * store providers) plus <ConceptRow>'s three visual states.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  ConceptRow,
  FredEscapeHatch,
  SelectedSeries,
  SimpleDataTitle,
  familyAvailability,
  sortByAvailability,
} from "../simple-data-pane";
import type {
  FredEscapeHatchResult,
  SimpleDataFamilyResult,
  SimpleDataVariant,
} from "@/lib/simple-data";

afterEach(() => {
  cleanup();
});

function variant(
  code: string,
  overrides: Partial<SimpleDataVariant["availability"]> = {}
): SimpleDataVariant {
  return {
    seriesKey: `world-bank:2:${code}`,
    code,
    title: code,
    unit: null,
    variantLabel: code,
    availability: {
      requested: ["IND"],
      available: [],
      missing: ["IND"],
      covered: [],
      ...overrides,
    },
  };
}

function family(
  familyStem: string,
  variants: SimpleDataVariant[],
  conceptName = familyStem,
  overrides: Partial<
    Pick<SimpleDataFamilyResult, "providerId" | "datasetName" | "upstreamSourceName" | "boundIso3">
  > = {}
): SimpleDataFamilyResult {
  return {
    conceptName,
    familyStem,
    providerId: "world-bank",
    datasetId: "2",
    datasetName: "World Development Indicators",
    upstreamSourceName: null,
    boundIso3: null,
    nativeFrequency: "A",
    variants,
    ...overrides,
  };
}

describe("familyAvailability", () => {
  it("is 'available' when any variant has data for the country", () => {
    const f = family("NY.GDP.MKTP", [
      variant("NY.GDP.MKTP.CD", { available: ["IND"], covered: ["IND"] }),
    ]);
    expect(familyAvailability(f)).toBe("available");
  });

  it("is 'absent' only when every variant has been checked and none has data", () => {
    const f = family("SP.POP.TOTL", [variant("SP.POP.TOTL", { available: [], covered: ["IND"] })]);
    expect(familyAvailability(f)).toBe("absent");
  });

  it("is 'unknown' — not 'absent' — when a variant has never been warmed for the country", () => {
    const f = family("SH.XPD.CHEX", [variant("SH.XPD.CHEX.GD.ZS", { available: [], covered: [] })]);
    expect(familyAvailability(f)).toBe("unknown");
  });

  it("is 'unknown' when at least one variant is uncovered, even if a sibling variant is confirmed absent", () => {
    const f = family("MIX", [
      variant("MIX.A", { available: [], covered: ["IND"] }),
      variant("MIX.B", { available: [], covered: [] }),
    ]);
    expect(familyAvailability(f)).toBe("unknown");
  });

  it("treats a variant with no availability object as uncovered (defensively unknown, never absent)", () => {
    const f = family("NO.AVAIL", [{ ...variant("NO.AVAIL.X"), availability: undefined }]);
    expect(familyAvailability(f)).toBe("unknown");
  });
});

describe("sortByAvailability", () => {
  it("sinks confirmed-absent families but leaves available/unknown in their original relative order", () => {
    const available = family("AVAIL", [variant("A", { available: ["IND"], covered: ["IND"] })]);
    const unknown = family("UNKNOWN", [variant("U", { available: [], covered: [] })]);
    const absent = family("ABSENT", [variant("X", { available: [], covered: ["IND"] })]);

    // Unknown ranked ABOVE available in the input order — must stay there;
    // only "absent" gets sunk (coverage brief §2's "do not sink" for unknown).
    const ordered = sortByAvailability([absent, unknown, available]);
    expect(ordered.map((f) => f.familyStem)).toEqual(["UNKNOWN", "AVAIL", "ABSENT"]);
  });
});

describe("<ConceptRow> — three display states", () => {
  it("available: full opacity, chips shown, 'data available' text", () => {
    const f = family(
      "NY.GDP.MKTP",
      [variant("NY.GDP.MKTP.CD", { available: ["IND"], covered: ["IND"] })],
      "GDP"
    );
    render(
      <ConceptRow family={f} countryName="India" selectedCode={null} onSelectVariant={vi.fn()} />
    );
    const row = screen.getByTestId("concept-row");
    expect(row.dataset.availability).toBe("available");
    expect(row.className).not.toContain("opacity-50");
    expect(screen.getByText("India data available")).toBeTruthy();
    expect(screen.getByTitle("NY.GDP.MKTP.CD")).toBeTruthy();
  });

  it("absent: dimmed, chips replaced, explicit 'no data' text (coverage brief §2a)", () => {
    const f = family(
      "SP.POP.TOTL",
      [variant("SP.POP.TOTL", { available: [], covered: ["IND"] })],
      "Population"
    );
    render(
      <ConceptRow family={f} countryName="India" selectedCode={null} onSelectVariant={vi.fn()} />
    );
    const row = screen.getByTestId("concept-row");
    expect(row.dataset.availability).toBe("absent");
    expect(row.className).toContain("opacity-50");
    expect(screen.getByText("no India data")).toBeTruthy();
    expect(screen.queryByTitle("SP.POP.TOTL")).toBeNull();
    expect(screen.getByText(/Not published for India/)).toBeTruthy();
  });

  it("unknown: NOT dimmed, chips still shown, no absence claim rendered (coverage brief §2a)", () => {
    const f = family(
      "SH.XPD.CHEX",
      [variant("SH.XPD.CHEX.GD.ZS", { available: [], covered: [] })],
      "Current health expenditure"
    );
    render(
      <ConceptRow family={f} countryName="India" selectedCode={null} onSelectVariant={vi.fn()} />
    );
    const row = screen.getByTestId("concept-row");
    expect(row.dataset.availability).toBe("unknown");
    expect(row.className).not.toContain("opacity-50");
    // Chips render normally — an unwarmed indicator might still have data.
    expect(screen.getByTitle("SH.XPD.CHEX.GD.ZS")).toBeTruthy();
    // No claim of any kind, positive or negative.
    expect(screen.queryByText(/no India data/)).toBeNull();
    expect(screen.queryByText(/India data available/)).toBeNull();
    expect(screen.queryByText(/Not published for India/)).toBeNull();
  });

  it("regression case: Current health expenditure is 'available' for India once item 1 is warmed", () => {
    const f = family(
      "SH.XPD.CHEX",
      [variant("SH.XPD.CHEX.GD.ZS", { available: ["IND"], covered: ["IND"] })],
      "Current health expenditure"
    );
    render(
      <ConceptRow family={f} countryName="India" selectedCode={null} onSelectVariant={vi.fn()} />
    );
    expect(screen.getByTestId("concept-row").dataset.availability).toBe("available");
    expect(screen.getByText("India data available")).toBeTruthy();
  });
});

describe("<ConceptRow> — title is the primary click target (CPO live-browser review, 2026-08-23, finding A)", () => {
  it("clicking the title selects the first (default) variant, same as the first chip", () => {
    const first = variant("NY.GDP.MKTP.CD", { available: ["IND"], covered: ["IND"] });
    const second = variant("NY.GDP.MKTP.KD", { available: ["IND"], covered: ["IND"] });
    const f = family("NY.GDP.MKTP", [first, second], "GDP");
    const onSelectVariant = vi.fn();
    render(
      <ConceptRow
        family={f}
        countryName="India"
        selectedCode={null}
        onSelectVariant={onSelectVariant}
      />
    );
    fireEvent.click(screen.getByText("GDP"));
    expect(onSelectVariant).toHaveBeenCalledWith(first);
  });
});

describe("<ConceptRow> — provider disclosure (Gate 4)", () => {
  it("shows a FRED row's upstream publisher inline, not as a separate badge", () => {
    const f = family(
      "DEXINUS",
      [
        {
          seriesKey: "fred:17:DEXINUS",
          code: "DEXINUS",
          title: "India / U.S. Foreign Exchange Rate",
          unit: "Indian Rupees to One U.S. Dollar",
          variantLabel: "",
          availability: { requested: ["IND"], available: ["IND"], missing: [], covered: ["IND"] },
        },
      ],
      "India / U.S. Foreign Exchange Rate",
      {
        providerId: "fred",
        datasetName: "H.10 Foreign Exchange Rates",
        upstreamSourceName: "Board of Governors of the Federal Reserve System (US)",
        boundIso3: "IND",
      }
    );
    render(
      <ConceptRow family={f} countryName="India" selectedCode={null} onSelectVariant={vi.fn()} />
    );
    expect(
      screen.getByText(
        "H.10 Foreign Exchange Rates · via Board of Governors of the Federal Reserve System (US)"
      )
    ).toBeTruthy();
    // Bound geography reads as baked-in, not a query-time match.
    expect(screen.getByText("India-specific series")).toBeTruthy();
    expect(screen.queryByText("India data available")).toBeNull();
  });

  it("shows just the release name for FRED-original data with no upstream publisher", () => {
    const f = family(
      "DCOILWTICO",
      [
        {
          seriesKey: "fred:445:DCOILWTICO",
          code: "DCOILWTICO",
          title: "Crude Oil Prices: WTI",
          unit: "Dollars per Barrel",
          variantLabel: "",
          availability: undefined,
        },
      ],
      "Crude Oil Prices: WTI",
      { providerId: "fred", datasetName: "Spot Prices", upstreamSourceName: null, boundIso3: null }
    );
    render(
      <ConceptRow family={f} countryName="India" selectedCode={null} onSelectVariant={vi.fn()} />
    );
    expect(screen.getByText("Spot Prices")).toBeTruthy();
    expect(screen.queryByText(/via/)).toBeNull();
  });

  it("leaves a WB row's metadata unchanged (no provider text added)", () => {
    const f = family(
      "NY.GDP.MKTP",
      [variant("NY.GDP.MKTP.CD", { available: ["IND"], covered: ["IND"] })],
      "GDP"
    );
    render(
      <ConceptRow family={f} countryName="India" selectedCode={null} onSelectVariant={vi.fn()} />
    );
    expect(screen.getByText("World Development Indicators")).toBeTruthy();
    expect(screen.getByText("India data available")).toBeTruthy();
  });
});

function escapeHatchResult(overrides: Partial<FredEscapeHatchResult> = {}): FredEscapeHatchResult {
  return {
    id: "SLGSDODNS",
    title: "State and Local Governments; Gross Debt",
    units: "Mil. of U.S. $",
    frequency: "Q",
    observationStart: "1945-10-01",
    observationEnd: "2026-01-01",
    lastUpdated: "2026-08-01 08:00:00-05",
    url: "https://fred.stlouisfed.org/series/SLGSDODNS",
    ...overrides,
  };
}

describe("<SelectedSeries> — provenance (Gate 5)", () => {
  function selectedSeries(overrides: Partial<Parameters<typeof SelectedSeries>[0]["series"]> = {}) {
    return {
      unit: "current international $",
      points: [{ period: "2020-01-01", value: 46.52 }],
      latestPeriod: "2020-01-01",
      latestValue: 46.52,
      datasetName: "H.10 Foreign Exchange Rates",
      seriesKey: "fred:17:DEXINUS",
      licence: null,
      citation: "Indian Rupees to U.S. Dollar Spot Exchange Rate (DEXINUS) — retrieved from FRED",
      asPublishedOn: null,
      ...overrides,
    };
  }

  it("f-sr7: a rate changes in points, not as a relative percent", () => {
    render(
      <SelectedSeries
        series={selectedSeries({
          unit: "Inflation, consumer prices (annual %)",
          points: [
            { period: "2014", value: 6.7 },
            { period: "2024", value: 2.4 },
          ],
          latestPeriod: "2024",
          latestValue: 2.4,
        })}
      />
    );
    expect(screen.getByText(/-4\.3 pts since 2014/)).toBeTruthy();
    expect(screen.queryByText(/-64%/)).toBeNull();
  });

  it("f-sr7: a level keeps the relative percent", () => {
    render(
      <SelectedSeries
        series={selectedSeries({
          unit: "current US$",
          points: [
            { period: "2014", value: 100 },
            { period: "2024", value: 150 },
          ],
          latestPeriod: "2024",
          latestValue: 150,
        })}
      />
    );
    expect(screen.getByText(/\+50% since 2014/)).toBeTruthy();
  });

  it("5.2: renders the full citation text, not just the provider:dataset:code identity", () => {
    render(<SelectedSeries series={selectedSeries()} />);
    expect(screen.getByText(/retrieved from FRED/)).toBeTruthy();
    // Identity is still shown (it's useful), but it is not the only thing shown.
    expect(screen.getByText("fred:17:DEXINUS")).toBeTruthy();
  });

  it("5.3: renders 'as published on', distinct from the observation period", () => {
    render(<SelectedSeries series={selectedSeries({ asPublishedOn: "2026-08-15" })} />);
    expect(screen.getByText(/Published\/revised 2026-08-15/)).toBeTruthy();
  });

  it("5.3: renders nothing extra when as-published-on is unknown", () => {
    render(<SelectedSeries series={selectedSeries({ asPublishedOn: null })} />);
    expect(screen.queryByText(/Published\/revised/)).toBeNull();
  });

  it("5.1: renders a human-readable licence label for a citation-required series", () => {
    render(<SelectedSeries series={selectedSeries({ licence: "citation-required" })} />);
    expect(screen.getByText("Citation required")).toBeTruthy();
  });

  it("5.1: renders the pre-approval-required label distinctly from citation-required", () => {
    render(<SelectedSeries series={selectedSeries({ licence: "pre-approval-required" })} />);
    expect(screen.getByText("Pre-approval required from publisher")).toBeTruthy();
  });

  it("5.1: renders nothing extra for a WB row (licence is null)", () => {
    render(<SelectedSeries series={selectedSeries({ licence: null })} />);
    expect(screen.queryByText(/required/)).toBeNull();
  });
});

describe("<FredEscapeHatch> — series id shown per card (CPO live-browser review, 2026-08-23, finding B)", () => {
  it("shows each result's FRED series id, distinguishing otherwise-identical cards", () => {
    // Same title, units, frequency, and span — the concrete case from the
    // review: nothing but the id told these two apart.
    const a = escapeHatchResult({ id: "SLGSDODNS" });
    const b = escapeHatchResult({ id: "SLGTCMDODNS" });
    render(<FredEscapeHatch loading={false} error={null} results={[a, b]} />);
    expect(screen.getByText(/SLGSDODNS/)).toBeTruthy();
    expect(screen.getByText(/SLGTCMDODNS/)).toBeTruthy();
  });
});

describe("<SimpleDataTitle> (CEO, 4 Nov 2026)", () => {
  it("names the pane simple.data, with a quiet lowercase beta pill beside it", () => {
    render(<SimpleDataTitle />);
    const heading = screen.getByRole("heading", { name: "simple.data" });
    const beta = screen.getByTestId("simple-data-beta");
    expect(beta.textContent).toBe("beta");
    expect(heading.parentElement).toBe(beta.parentElement);
    // Tokens only: a parchment border and medium ink, no raw colour.
    expect(beta.className).toContain("border-paper-parchment");
    expect(beta.className).toContain("text-ink-medium");
    expect(beta.className).not.toMatch(/#[0-9a-f]{3,8}/i);
  });
});
