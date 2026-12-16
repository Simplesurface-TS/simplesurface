/**
 * F2 (18 Nov): a web source's clean title and publisher are captured once, in shared code (source-label.ts), when the
 * source is stored. The HTML deck's display-time cleaning (simpleslides/assemble.ts) is the reference: on every title
 * its tests use, the shared capture gives what the deck shows. The word lists are Bench rules (rule:sources.*): a draft
 * changes the capture.
 */
import { describe, expect, it } from "vitest";
import {
  SOURCE_WORDS_DEFAULT,
  cleanSourceTitle,
  domainAsName as sharedDomainAsName,
  isJunkName as sharedIsJunkName,
  sourceLabels,
} from "@simplesurface/shared";
import { domainAsName, isJunkName, sourceName } from "../../simpleslides/assemble.js";
import { sourceWords } from "../sources.js";
import { withContentScope, liveScope } from "../store.js";

/** Every title the deck's tests clean (pass2, tune1, defects-17nov-r3), and a few more of the same kinds. */
const TITLES = [
  "Pump it down: why heat pump sales dropped in 2024_EHPA 2025",
  "heat_pump_market_report.pdf",
  "Heatpumpmanufacturerinvestments",
  "Energy Transition and Expansion of Renewable Energies Transición energética y expansión de energías renovables",
  "Annual review of Nestlé and Danone results",
  "Rapport annuel 2024 Société Générale",
  "Status and prospects of lithium iron phosphate manufacturing in the lithium battery industry | MRS Communications | Springer Nature Link",
  "Search for All Records | OSTI.GOV",
  "Heat pump sales up 9% in 2025 so far - European Heat Pump Association",
  "Grid-scale storage deployment in Latin American markets including São Paulo de la Sierra",
  "DISCLAIMER This report was prepared as an account of work",
  "osti.gov",
  "Cost Projections for Utility-Scale Battery Storage: 2025 Update",
  "Article Grid connection barriers to renewable energy deployment in the United States",
  "Battery energy storage comes of age | Wood Mackenzie",
  "Euromonitor",
  "Review Article How to build a state-of-the-art battery energy storage system",
  "[PDF] Global EV Outlook 2025",
  "[PDF] heat pump market report",
  "Article about heat pumps",
  "This website uses cookies to improve your experience",
  "Privacy Policy",
  "Home | Wood Mackenzie",
  Array.from({ length: 31 }, () => "word").join(" "),
  "A".repeat(40) + " " + "long title ".repeat(12),
  // 19 Nov: a sentence or quote from the page captured as the title, and good titles of the same shapes.
  "“Heat pump sales across Europe fell by 5% in 2024 as subsidies were cut in Germany and France.”",
  "“We expect installations to recover in 2025 once policy certainty returns,” said Paul Kenny",
  "Heat pump sales across Europe fell by 5% in 2024 as subsidies were cut.",
  "Electricity generation capacity by technology in the U.S.",
  "Why did heat pump sales fall in Europe in 2024?",
];
const HOSTS = [null, "ehpa.org", "OSTI", "Wood Mackenzie"];
const DOMAINS = [
  "osti.gov",
  "www.ehpa.org",
  "OSTI.GOV",
  "ons.gov.uk",
  "modoenergy.com",
  "apple.com",
];

describe("source labels captured once (F2)", () => {
  it("cleans every title as the deck's display-time cleaning does", () => {
    for (const t of TITLES)
      for (const h of HOSTS)
        for (const clash of [false, true])
          expect(cleanSourceTitle(t, h, clash), `${t} / ${h} / ${clash}`).toBe(
            sourceName(t, h, clash)
          );
    for (const t of TITLES) expect(sharedIsJunkName(t), t).toBe(isJunkName(t));
    for (const d of DOMAINS) expect(sharedDomainAsName(d), d).toBe(domainAsName(d));
  });

  it("names each host's publisher from the batch, as the deck names it from the other citations on the host", () => {
    const labels = sourceLabels([
      {
        title: "Heat pump sales up 9% in 2025 so far - European Heat Pump Association",
        url: "https://www.ehpa.org/news/sales-up",
      },
      {
        title: "Heatpumpmanufacturerinvestments",
        url: "https://www.ehpa.org/heatpumpmanufacturerinvestments/",
      },
      {
        title: "Planned investments - European Heat Pump Association",
        url: "https://www.ehpa.org/news/planned",
      },
      {
        title: "Search for All Records | OSTI.GOV",
        url: "https://www.osti.gov/search/semantic:heat",
      },
      {
        title: "x",
        url: "https://www.ehpa.org/wp-content/uploads/Planned-heat-pump-investments-in-Europe_up-to-2025_European-Heat-Pump-Association.pdf",
      },
      { title: "A one-off title - A Review", url: "https://example.org/a" },
    ]);
    expect(labels.map((l) => l.publisher)).toEqual([
      "European Heat Pump Association",
      "European Heat Pump Association",
      "European Heat Pump Association",
      "OSTI",
      "European Heat Pump Association",
      // One title's suffix may be a subtitle: the domain stands in.
      "example.org",
    ]);
    expect(labels.map((l) => l.cleanTitle)).toEqual([
      "Heat pump sales up 9% in 2025 so far - European Heat Pump Association",
      "European Heat Pump Association",
      "Planned investments - European Heat Pump Association",
      "OSTI",
      "x",
      "A one-off title - A Review",
    ]);
  });

  it("reads the Bench's word lists in force (a draft changes the capture)", () => {
    const title = "Article Grid connection barriers to renewable energy deployment";
    expect(
      sourceLabels([{ title, url: "https://example.org/a" }], sourceWords())[0]!.cleanTitle
    ).toBe("Grid connection barriers to renewable energy deployment");
    const scope = {
      ...liveScope(),
      drafts: new Map<string, unknown>([["rule:sources.LEAD_LABEL", "^\\[pdf\\]\\s*"]]),
      draftOf: "admin",
    };
    withContentScope(scope, () => {
      expect(
        sourceLabels([{ title, url: "https://example.org/a" }], sourceWords())[0]!.cleanTitle
      ).toBe(title);
    });
    expect(sourceWords().secondLevel).toEqual(SOURCE_WORDS_DEFAULT.secondLevel);
  });
});
