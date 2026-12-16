/**
 * The two real simpleslides decks made on staging on 16 Nov 2026 (workspace "Template lab"), rebuilt for pass 2 from
 * their screenshots (decks/simpleslides-2026-11-16): A, "Global grid-scale battery storage outlook 2025–2030" (13
 * slides, for an investment committee), and B, "European residential heat pump market 2025–2030" (11 slides, for a
 * board). The staging database could not be read (its sign-in needs an interactive login), so, as for pass 1, each page is
 * rebuilt from what the slide showed: its words, figures, classes and source names. Nothing personal.
 *
 * The source passages are reconstructions: the figures and the source names are the slides' own; the words around a
 * figure are written to state it as an answer would, with the citation mark the slide's source line names. Where the
 * slide does not show how a figure was written (A7's 2030 low and high cases with no "/kWh" after them), that is a stated
 * assumption, chosen to reproduce what the slide showed (a chart printed "USD" for a USD/kWh measure).
 */
import type { FactsInput } from "../../../slide-maker/facts.js";

/* ── Deck B: the heat pump board deck ───────────────────────────── */

export const B_TITLE = "European residential heat pump market 2025–2030";

/** Deck B's citations, as its slides' source lines named them (raw names, noise and all). */
export const B_CITATIONS: NonNullable<FactsInput["citations"]> = [
  {
    n: 1,
    title:
      "Heat pump sales drop 21% in 2024, leading to thousands of European job losses - European Heat Pump Association",
    url: "https://www.ehpa.org/news-and-resources/news/heat-pump-sales-drop-21-in-2024/",
  },
  { n: 2, title: "Meeting 2030 Targets: Heat Pump Installation Scenarios in Italy" },
  {
    n: 3,
    title: "Pump it down: why heat pump sales dropped in 2024_EHPA 2025",
    url: "https://www.ehpa.org/wp-content/uploads/2025/02/Pump-it-down_EHPA-2025.pdf",
  },
  { n: 4, title: "Competitiveness of the heat pump sector in Europe" },
  { n: 5, title: "Regulatory framework for the promotion of heat pumps in the European Union" },
  { n: 6, title: "Heat pump sales up 9% in 2025 so far - European Heat Pump Association" },
  {
    n: 7,
    title:
      "European Union needs large heat pump and targeted renovation subsidies to meet heating targets",
  },
  { n: 8, title: "Domestic heat pumps: A rapid assessment of an emerging UK market" },
  {
    n: 9,
    title: "Heatpumpmanufacturerinvestments",
    url: "https://www.ehpa.org/wp-content/uploads/2023/05/Heat-pump-manufacturer-investments.pdf",
  },
];

/** Deck B's material: the parts of Moe's answer the rows drew on (publisher "", so the citations name the sources). */
export const B_SOURCES: FactsInput["sources"] = [
  {
    id: "P1",
    title: "Market size",
    publisher: "",
    text: "Europe has about 26 million heat pumps installed [1]. The industry's turnover was EUR 41 billion in 2020 [2], and it supports 170,000 direct jobs [3].",
  },
  {
    id: "P5",
    title: "Fragile recovery",
    publisher: "",
    text: "Heat pump sales across the surveyed European markets rose 9% in H1 2025 [6]. Sales reached up to 980,000 in H1 2025, against 898,000 a year earlier [6]. Policy stability remains critical: reduced incentives weigh on confidence, while lower electricity prices support cautious optimism in France [6].",
  },
  {
    id: "P6",
    title: "Policy framework",
    publisher: "",
    text: "The Heat Pump Action Plan sets the direction, reinforced by the Renovation Wave and REPowerEU [5]. The revised EPBD aims at a fully decarbonised building stock [5]. The F-gas regulation phases out fluorinated refrigerants, pushing the sector toward propane [5]. Meeting the heating targets needs an estimated EUR 13 billion in annual EU subsidies [7].",
  },
  {
    id: "P9",
    title: "Capacity expansion",
    publisher: "",
    text: "EHPA tallies nearly EUR 5 billion of announced manufacturing investment [9]. The largest announcements are Daikin's EUR 1.2 billion, Viessmann's EUR 1 billion, Bosch's EUR 700 million, Stiebel Eltron's EUR 600 million, NIBE's EUR 460 million and Panasonic's EUR 145 million [9].",
  },
];

/**
 * Deck B's pages as the model returned them, rebuilt from the screenshots. `{written}` stands for the token of the
 * figure written so (the test looks its ref up), so a page reads as the slide did.
 */
export const B_PAGES = {
  /** B2: a hero and two tiles over a 167px empty band, then the strip; the tile "170,000" with no unit (label: jobs). */
  b2: {
    sources: ["P1"],
    env: {
      label: "Market size",
      title: "Europe’s heat pump market is <em>large and established</em>.",
      html:
        '<div class="ss-row"><div class="ss-card ss-dark ss-hero" style="flex:2"><p class="ss-kicker">Installed base</p>' +
        '<div class="ss-hero-value">{26 million}</div><p class="ss-hero-label">Heat pumps already installed across Europe</p></div>' +
        '<div class="ss-tile ss-grow"><p class="ss-kicker">Industry turnover</p><div class="ss-tile-value">{EUR 41 billion}</div>' +
        '<p class="ss-tile-label">2020 revenue demonstrates industrial scale</p></div>' +
        '<div class="ss-tile ss-grow"><p class="ss-kicker">Direct employment</p><div class="ss-tile-value">{170,000}</div>' +
        '<p class="ss-tile-label">Direct jobs supported by the industry</p></div></div>' +
        '<div class="ss-strip"><p class="ss-kicker">So what</p><p class="ss-lede"><b>An established installed base anchors the market.</b> ' +
        '<span class="ss-follow">Expansion builds on a substantial industry, not an emerging technology niche.</span></p></div>',
    },
  },
  /** B6: a hero, a column chart labelled "Comparison baseline" and "H1 2025 · up to" (plain counts), a card. */
  b6: {
    sources: ["P5"],
    env: {
      label: "Fragile recovery",
      title: "Heat pump sales are recovering, but <em>confidence remains fragile</em>.",
      html:
        '<div class="ss-row"><div class="ss-card ss-dark ss-hero"><p class="ss-kicker">H1 2025 rebound</p>' +
        '<div class="ss-hero-value">{9%}</div><p class="ss-hero-label">sales growth across surveyed European markets</p></div>' +
        '<div class="ss-grow" style="flex:2"><div data-chart="c1" style="height:320px"></div></div>' +
        '<div class="ss-card"><p class="ss-kicker">Recovery conditions</p><p><b>Policy stability remains critical.</b> ' +
        '<span class="ss-follow">Reduced incentives weigh on confidence; lower electricity prices support cautious optimism in France.</span></p></div></div>' +
        '<div class="ss-strip"><p class="ss-kicker">So what</p><p class="ss-lede"><b>The {9%} rebound is an early recovery signal, not a return to peak confidence.</b> ' +
        '<span class="ss-follow">Keep expansion conditional on sustained sales and stable policy.</span></p></div>',
      charts: [
        {
          id: "c1",
          w: 580,
          h: 320,
          type: "column",
          title: "Heat pump sales",
          series: [
            {
              points: [
                { label: "Comparison baseline", value: { ref: "{898,000}" } },
                { label: "H1 2025 · up to", value: { ref: "{980,000}" } },
              ],
            },
          ],
          focus: "H1 2025 · up to",
        },
      ],
    },
  },
  /** B7: three short cards, nothing under them, then the takeaway strip at the bottom. */
  b7: {
    sources: ["P6"],
    env: {
      label: "Policy framework",
      title:
        "EU policy <em>underpins the 2030 target</em> through buildings and refrigerant rules.",
      html:
        '<div class="ss-grid-3">' +
        '<div class="ss-card"><p class="ss-kicker">Strategic direction</p><p><b>The Heat Pump Action Plan sets the direction.</b> ' +
        '<span class="ss-follow">Renovation Wave and REPowerEU reinforce the policy framework.</span></p></div>' +
        '<div class="ss-card ss-accent"><p class="ss-kicker">Building decarbonisation</p><p><b>The revised EPBD anchors the long-term transition.</b> ' +
        '<span class="ss-follow">Its goal is a fully decarbonised building stock.</span></p></div>' +
        '<div class="ss-card"><p class="ss-kicker">Refrigerant transition</p><p><b>F-gas rules reshape product requirements.</b> ' +
        '<span class="ss-follow">The regulation phases out fluorinated refrigerants, pushing the sector toward propane.</span></p></div></div>' +
        '<div class="ss-strip"><p class="ss-kicker">So what</p><p class="ss-lede"><b>Policy direction still needs funding: an estimated {EUR 13 billion} in annual EU subsidies.</b> ' +
        '<span class="ss-follow">Regulatory support alone does not guarantee delivery of climate targets.</span></p></div>',
    },
  },
  /** B10: a dark hero whose kicker is "Nearly", bar rows of six manufacturers, the strip. */
  b10: {
    sources: ["P9"],
    env: {
      label: "Capacity expansion",
      title:
        "Leading manufacturers are expanding capacity through <em>major investment commitments</em>.",
      html:
        '<div class="ss-row"><div class="ss-card ss-dark ss-hero"><p class="ss-kicker">Nearly</p>' +
        '<div class="ss-hero-value">{EUR 5 billion}</div><p class="ss-hero-label">Announced manufacturing investment tallied by EHPA</p></div>' +
        '<div class="ss-grow"><div data-chart="c1" style="height:320px"></div></div></div>' +
        '<div class="ss-strip"><p class="ss-kicker">So what</p><p class="ss-lede"><b>Nearly {EUR 5 billion} signals substantial supply-side commitment.</b> ' +
        '<span class="ss-follow">A mid-size challenger should stage expansion against demand and installer readiness—not match incumbents’ spending.</span></p></div>',
      charts: [
        {
          id: "c1",
          w: 600,
          h: 320,
          type: "bar_ranked",
          title: "Announced investment by manufacturer",
          items: [
            { label: "Daikin", value: { ref: "{EUR 1.2 billion}" } },
            { label: "Viessmann", value: { ref: "{EUR 1 billion}" } },
            { label: "Bosch", value: { ref: "{EUR 700 million}" } },
            { label: "Stiebel Eltron", value: { ref: "{EUR 600 million}" } },
            { label: "NIBE", value: { ref: "{EUR 460 million}" } },
            { label: "Panasonic", value: { ref: "{EUR 145 million}" } },
          ],
          focus: "Daikin",
        },
      ],
    },
  },
};

/** Deck B's source lines, slide by slide (2–11), as the footers named them: 9 distinct sources. The cover said 10. */
export const B_FOOTERS: readonly (readonly number[])[] = [
  [1, 2, 3],
  [4, 5],
  [4, 1, 3],
  [3],
  [6],
  [7],
  [8],
  [4],
  [9],
  [3, 9],
];

/* ── Deck A: the battery storage investment-committee deck ──────── */

export const A_TITLE = "Global grid-scale battery storage outlook 2025–2030";

/** Deck A's source names as its footers showed them (raw, before the display clean-up), by citation number. */
export const A_CITATIONS: NonNullable<FactsInput["citations"]> = [
  {
    n: 1,
    title:
      "Profitability Analysis of Long Duration Grid-scale Battery Storage Assets in the Nordic Spot Market and the Swedish Ancillary Services Market",
  },
  {
    n: 2,
    title:
      "Advanced and Long-Duration Energy Storage: A Review of Emerging Technologies, Applications, and Policy",
  },
  {
    n: 3,
    title:
      "Energy Transition and Expansion of Renewable Energies Transición energética y expansión de energías renovables",
  },
  {
    n: 4,
    title: "Global Progress Toward Renewable Electricity: Tracking the Role of Solar (Version 5)",
  },
  { n: 5, title: "Battery Operations in Electricity Markets: Strategic Behavior and Distortions" },
  {
    n: 6,
    title:
      "Circular Economy and Sustainability in Lithium-Ion Battery Development in China and the USA",
  },
  { n: 7, title: "The Spanish Energy Storage Market: Foundations for a Clean Energy Future" },
  {
    n: 8,
    title:
      "Battery Energy Storage Systems: Energy Market Review, Challenges, and Opportunities in Frequency Control Ancillary Services",
  },
  { n: 9, title: "Cost Projections for Utility-Scale Battery Storage: 2025 Update" },
  {
    n: 10,
    title:
      "Status and prospects of lithium iron phosphate manufacturing in the lithium battery industry",
  },
  { n: 11, title: "Energy storage systems for deep decarbonization: A critical review" },
  {
    n: 12,
    title:
      "Organizational Influence on Supply Chain for Digital Energy Infrastructure: Business Models, and Policy Implications",
  },
  { n: 13, title: "Grid connection barriers to renewable energy deployment in the United States" },
  { n: 14, title: "Research on Investment Strategy of CATL in the New Energy Battery Industry" },
  /** Slide 13 named the source of slide 3's second name by its English title alone. */
  { n: 15, title: "Energy Transition and Expansion of Renewable Energies" },
];

/** Deck A's source lines, slide by slide (2–13): 14 distinct sources once a name is cleaned. The cover said 10. */
export const A_FOOTERS: readonly (readonly number[])[] = [
  [1],
  [2, 3],
  [4, 5],
  [4, 6],
  [7, 8, 4],
  [9],
  [10, 11],
  [],
  [],
  [12, 13],
  [14, 12],
  [15],
];

/** Deck A's slide 7 material: the 2030 low and high cases written with no "/kWh" after them (see the header). */
export const A_SOURCES: FactsInput["sources"] = [
  {
    id: "P6",
    title: "Storage economics",
    publisher: "",
    text: "NREL puts the overnight capital cost of a four-hour battery system at USD 334/kWh in 2024 [9]. Its 2030 projections run from USD 207 in the low case to USD 354 in the high case, with a mid case of USD 279/kWh [9].",
  },
];

export const A_PAGES = {
  /** A7: a column chart of the four costs (code printed "USD" under its title), then the strip. */
  a7: {
    sources: ["P6"],
    env: {
      label: "Storage economics",
      title: "Falling system costs <em>strengthen storage economics</em> through 2030.",
      html:
        '<div data-chart="c1" style="height:300px"></div>' +
        '<div class="ss-strip"><p class="ss-kicker">So what</p><p class="ss-lede"><b>The mid-case system cost falls from {USD 334}/kWh to {USD 279}/kWh by 2030.</b> ' +
        '<span class="ss-follow">Lower capital needs strengthen project economics, but the high-cost scenario argues against underwriting every investment on continued cost declines.</span></p></div>',
      charts: [
        {
          id: "c1",
          w: 1152,
          h: 300,
          type: "column",
          title: "Overnight capital cost of a four-hour battery system",
          series: [
            {
              points: [
                { label: "2024 actual", value: { ref: "{USD 334}" } },
                { label: "2030 low", value: { ref: "{USD 207}" } },
                { label: "2030 mid", value: { ref: "{USD 279}" } },
                { label: "2030 high", value: { ref: "{USD 354}" } },
              ],
            },
          ],
          focus: "2030 mid",
        },
      ],
    },
  },
};
