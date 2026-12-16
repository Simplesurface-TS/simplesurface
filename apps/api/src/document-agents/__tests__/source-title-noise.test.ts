/**
 * 19 Nov decks: source titles with capture noise in footers and on the Sources page ("20260325 Pump it up…", "7. Energy
 * Transition…", "8. Actividad…", a title that is just "INE"). The cleaning is the shared source-label.ts: the stored
 * labels are captured with it (sourceLabels), and the deck, which names its sources from the citations of the answers
 * it is made from, reads the same two rules where those citations enter its facts (deck-material.ts captureTitles).
 */
import { describe, expect, it } from "vitest";
import {
  acronymTitle,
  captureTitles,
  cleanSourceTitle,
  sourceLabels,
  withoutCaptureNoise,
} from "@simplesurface/shared";
import { deckMaterial } from "../deck-material.js";
import { sourceName } from "../../simpleslides/assemble.js";
import { DECK_CHAT, DECK_SOURCES } from "./helpers.js";

/** The titles as captured (19 Nov), and each as a source line names it. */
const NOISY: [captured: string, shown: string][] = [
  [
    "20260325 Pump it up: why heat pump sales rose in 2025_EHPA 2026",
    "Pump it up: why heat pump sales rose in 2025 (EHPA 2026)",
  ],
  ["2026-03-25_Pump it up: heat pump sales in 2025", "Pump it up: heat pump sales in 2025"],
  [
    "7. Energy Transition and Expansion of Renewable Energies Transición energética y expansión de energías renovables",
    "Energy Transition and Expansion of Renewable Energies",
  ],
  ["8. Actividad, ocupación y paro", "Actividad, ocupación y paro"],
  ["8) Actividad, ocupación y paro", "Actividad, ocupación y paro"],
  ["Home | 7. Energy Transition in Spain", "Energy Transition in Spain"],
];

/** Good titles that start with a number: none is touched. */
const GOOD = [
  "2024 Annual Report",
  "2030 Climate Target Plan",
  "3M Annual Report 2024",
  "5G in Europe: the state of rollout",
  "1.5 degrees: the pathway for industry",
  "20 years of heat pumps in Sweden",
  "2. Quartal 2024 Ergebnisse",
  "15. November 2024 press release",
  "1. Introduction",
  "20241231",
  "Global EV Outlook 2025",
  "Pump it down: why heat pump sales dropped in 2024_EHPA 2025",
  "Euromonitor: coffee pods in Germany 2025",
];

describe("a title's capture noise comes off, once, in the shared cleaning", () => {
  it("strips a leading date stamp and a leading list number", () => {
    for (const [captured, shown] of NOISY) {
      expect(cleanSourceTitle(captured), captured).toBe(shown);
      // The deck's own display-time cleaning, given the captured title without its noise, shows the same.
      expect(sourceName(withoutCaptureNoise(captured)), captured).toBe(shown);
    }
  });

  it("leaves a good title as it is", () => {
    for (const t of GOOD) {
      expect(withoutCaptureNoise(t), t).toBe(t);
      expect(acronymTitle(t, "https://example.org/a", "Example"), t).toBe(t);
      expect(cleanSourceTitle(t), t).toBe(sourceName(t));
    }
  });

  it("a title that is only an acronym gets its publisher and its page title", () => {
    const labels = sourceLabels([
      // The page's title is another part of the title as captured.
      { title: "INE | Encuesta de población activa", url: "https://www.ine.es/dyngs/x.htm" },
      // Or the page's address as words.
      { title: "INE", url: "https://www.ine.es/en/prensa/labour-force-survey" },
      // With neither, the publisher's name as the batch knows it.
      { title: "INE", url: "https://www.ine.es/" },
      { title: "EPA results - Instituto Nacional de Estadística", url: "https://www.ine.es/a" },
      { title: "Paro registrado - Instituto Nacional de Estadística", url: "https://www.ine.es/b" },
    ]);
    expect(labels.slice(0, 3).map((l) => l.cleanTitle)).toEqual([
      "Instituto Nacional de Estadística: Encuesta de población activa",
      "Instituto Nacional de Estadística: Labour force survey",
      "Instituto Nacional de Estadística",
    ]);
    // Alone, with nothing else known: the acronym is the publisher, and the page its address names.
    expect(
      sourceLabels([{ title: "INE", url: "https://www.ine.es/en/prensa/labour-force-survey" }])[0]!
        .cleanTitle
    ).toBe("INE: Labour force survey");
    expect(sourceLabels([{ title: "INE", url: "https://www.ine.es/" }])[0]!.cleanTitle).toBe("INE");
    // An acronym on someone else's site is the page's subject, not a publisher: the title stands as captured.
    const subjects = [
      {
        title: "GDP | U.S. Bureau of Economic Analysis (BEA)",
        url: "https://www.bea.gov/data/gdp/gross-domestic-product",
      },
      {
        title: "Consumer Spending | U.S. Bureau of Economic Analysis (BEA)",
        url: "https://www.bea.gov/data/consumer-spending/main",
      },
      {
        title: "AI | MIT Technology Review",
        url: "https://www.technologyreview.com/topic/artificial-intelligence/",
      },
    ];
    expect(captureTitles(subjects).map((r) => r.title)).toEqual(subjects.map((r) => r.title));
    expect(sourceLabels(subjects)[0]!.cleanTitle).toBe("GDP");
    // A locale at the end of the address is the site's language, not a page title: the title stays.
    expect(captureTitles([{ title: "ASML", url: "https://www.asml.com/en-us" }])[0]!.title).toBe(
      "ASML"
    );
    expect(captureTitles([{ title: "SAP", url: "https://www.sap.com/de-de" }])[0]!.title).toBe(
      "SAP"
    );
    expect(
      sourceLabels([{ title: "ASML", url: "https://www.asml.com/en-us" }])[0]!.cleanTitle
    ).toBe("ASML");
    expect(sourceLabels([{ title: "SAP", url: "https://www.sap.com/de-de" }])[0]!.cleanTitle).toBe(
      "SAP"
    );
    // A name that is not an acronym is a title.
    expect(sourceLabels([{ title: "Euromonitor", url: "https://x.org/a-b" }])[0]!.cleanTitle).toBe(
      "Euromonitor"
    );
  });

  it("a file's date stamp comes off its name too", () => {
    const [label] = sourceLabels([
      {
        title: "x.pdf",
        url: "https://www.ehpa.org/wp-content/uploads/20260325_Pump-it-up-heat-pump-sales-2025.pdf",
      },
    ]);
    expect(label!.cleanTitle).not.toMatch(/^2026/);
  });
});

describe("the deck names its sources from citations cleaned the same way", () => {
  it("every citation of the deck's facts has its capture noise off", () => {
    const titles = [
      "20260325 Euromonitor: coffee pods in Germany 2025",
      "7. Retail price check, May 2025",
    ];
    const read = deckMaterial(
      {
        messages: DECK_CHAT,
        sessionSources: DECK_SOURCES.map((s, i) => ({ ...s, title: titles[i]! })),
        report: null,
      },
      [
        { title: "The market reached €1.9B", from: { answers: [1] } },
        { title: "Discounters undercut the brand", from: { answers: [2] } },
      ],
      "Coffee pods"
    );
    // One citation for each answer's mark, in the deck's one numbering: each with its noise off.
    expect([...new Set(read.facts.citations!.map((c) => c.title))].sort()).toEqual([
      "Euromonitor: coffee pods in Germany 2025",
      "Retail price check, May 2025",
    ]);
  });

  it("captureTitles returns a clean batch as it was given", () => {
    const rows = [{ n: 1, title: "Global EV Outlook 2025", url: "https://iea.org/geo-2025" }];
    expect(captureTitles(rows)[0]).toBe(rows[0]);
  });
});
