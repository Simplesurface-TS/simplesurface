/**
 * Fixture decks beyond the three energy and housing test decks (G1, 18 Nov): a deck on Spanish-language sources, a
 * deck on something other than energy (UK grocery retail), a deck in words only (planning policy options), and the
 * 17 Nov energy and housing material the defect tests read (moved here from the deck-named tests). Each page is written
 * as a model would return it, with `{written}` standing for the token of the figure written so (resolved per deck by
 * replay.ts). The sources are written for the test: the figures are plausible, not quoted, and nothing is personal.
 */
import type { FactsInput } from "../../../slide-maker/facts.js";

export type FixturePage = {
  /** The slide's name in the replay log ("es-2"). */
  key: string;
  /** The sources its outline row draws on. */
  sources: string[];
  env: Record<string, unknown>;
};

export type FixtureDeck = {
  name: string;
  input: FactsInput;
  pages: FixturePage[];
};

/* ── A deck on Spanish-language sources: inbound tourism in Spain ─── */

export const SPANISH: FixtureDeck = {
  name: "spanish-tourism",
  input: {
    title: "Inbound tourism in Spain 2024",
    sources: [
      {
        id: "P1",
        title: "Llegadas y gasto",
        publisher: "",
        text:
          "España recibió 93,8 millones de turistas internacionales en 2024, un 10,1% más que en 2023 [1]. " +
          "El gasto total de esos turistas alcanzó 126.282 millones de euros [2].\n\n" +
          "| Comunidad | Turistas 2024 (millones) | Fuente |\n| --- | --- | --- |\n" +
          "| Cataluña | 19,9 | [1] |\n| Baleares | 15,3 | [1] |\n| Canarias | 15,1 | [3] |\n| Andalucía | 13,5 | [3] |\n",
      },
      {
        id: "P2",
        title: "Empleo",
        publisher: "",
        text: "El sector turístico empleó a 2,9 millones de personas en 2024, el 13,6% del empleo total [4].",
      },
    ],
    citations: [
      {
        n: 1,
        title: "Movimientos turísticos en fronteras (FRONTUR). Diciembre 2024 | INE",
        url: "https://www.ine.es/dyngs/Prensa/FRONTUR1224.htm",
      },
      {
        n: 2,
        title: "Encuesta de gasto turístico (EGATUR). Diciembre 2024 | INE",
        url: "https://www.ine.es/dyngs/Prensa/EGATUR1224.htm",
      },
      {
        n: 3,
        title: "Turismo receptor por comunidades autónomas 2024 - Turespaña",
        url: "https://www.tourspain.es/es-es/conocimiento-turistico/turismo-receptor-2024",
      },
      {
        n: 4,
        title: "Afiliación a la Seguridad Social en actividades turísticas, 2024",
        url: "https://www.example.es/afiliacion-turismo-2024.pdf",
      },
    ],
  },
  // F2 (#1163) reads each source's number style: "93,8 millones", "10,1%", "126.282 millones", "2,9 millones", "13,6%"
  // and the table's cells ("19,9") are read as the source means them (pinned in fixture-decks.test.ts). The pages use
  // them as a writer given these facts would: a hero, a tile, a chart of the regions' cells, two tiles.
  pages: [
    {
      key: "es-2",
      sources: ["P1"],
      env: {
        label: "Arrivals",
        title: "Spain set an <em>arrivals record</em> in 2024.",
        html:
          '<div class="ss-row"><div class="ss-card ss-dark ss-hero" style="flex:2"><p class="ss-kicker">International arrivals</p>' +
          '<div class="ss-hero-value">{93,8 millones}</div><p class="ss-hero-label">international tourists, 2024</p></div>' +
          '<div class="ss-tile ss-grow ss-accent"><p class="ss-kicker">Growth</p><div class="ss-tile-value">{10,1%}</div>' +
          '<p class="ss-tile-label">more arrivals than in 2023</p></div></div>' +
          '<div class="ss-strip"><p class="ss-kicker">So what</p><p class="ss-lede"><b>Tourists spent {126.282 millones} euros.</b> ' +
          '<span class="ss-follow">Demand has passed its pre-pandemic peak.</span></p></div>',
        facts: [
          {
            ref: "{93,8 millones}",
            label: "International tourists to Spain",
            quote: "93,8 millones",
          },
        ],
      },
    },
    {
      key: "es-3",
      sources: ["P1"],
      env: {
        label: "Regions",
        title: "Four regions take <em>most of the arrivals</em>.",
        html:
          '<div class="ss-row"><div class="ss-grow" style="flex:2"><div data-chart="c1" style="height:360px"></div></div>' +
          '<div class="ss-card"><p class="ss-kicker">Concentration</p><p><b>Catalonia leads.</b> <span class="ss-follow">The islands follow close behind.</span></p></div></div>',
        charts: [
          {
            id: "c1",
            w: 720,
            h: 360,
            type: "bar_ranked",
            title: "International tourists by region, 2024",
            items: [
              { label: "Catalonia", value: { ref: "{19,9}" } },
              { label: "Balearic Islands", value: { ref: "{15,3}" } },
              { label: "Canary Islands", value: { ref: "{15,1}" } },
              { label: "Andalusia", value: { ref: "{13,5}" } },
            ],
            focus: "Catalonia",
          },
        ],
      },
    },
    {
      key: "es-4",
      sources: ["P2"],
      env: {
        label: "Jobs",
        title: "Tourism employs <em>about one worker in seven</em>.",
        html:
          '<div class="ss-row"><div class="ss-tile ss-grow ss-accent"><p class="ss-kicker">Tourism jobs</p>' +
          '<div class="ss-tile-value">{2,9 millones}</div><p class="ss-tile-label">people employed, 2024</p></div>' +
          '<div class="ss-tile ss-grow"><p class="ss-kicker">Share of jobs</p><div class="ss-tile-value">{13,6%}</div>' +
          '<p class="ss-tile-label">of all employment</p></div></div>',
      },
    },
  ],
};

/* ── A deck on something other than energy: UK grocery retail ───── */

export const GROCERY: FixtureDeck = {
  name: "grocery-retail",
  input: {
    title: "UK grocery retail 2024",
    sources: [
      {
        id: "S1",
        title: "Grocery market share, 12 weeks to 1 December 2024 - Kantar",
        url: "https://www.kantar.com/uki/inspiration/fmcg/2024-grocery-market-share",
        text:
          "Market share of the main grocers in the 12 weeks to 1 December 2024:\n\n" +
          "| Retailer | Share (%) |\n| --- | --- |\n| Tesco | 28.0 |\n| Sainsbury's | 15.2 |\n| Asda | 12.6 |\n| Aldi | 10.2 |\n| Other | 34.0 |\n",
      },
      {
        id: "S2",
        title: "Grocery price index 2021-2024 - Office for National Statistics",
        url: "https://www.ons.gov.uk/economy/inflationandpriceindices/grocery-2024",
        text: "Grocery price inflation fell from 17.5% in March 2023 to 1.9% in March 2024. The grocery price index (2021 = 100) stood at 112 in 2022, 121 in 2023 and 124 in 2024.",
      },
      {
        id: "S3",
        title: "Packaging report 2024 - Retail Packaging Council",
        url: "https://www.example.org/packaging-report-2024.pdf",
        text: "Plastic packaging fell to 0.031 kg/kg of food sold in 2024, from 0.036 kg/kg in 2020. Store Scope 1 emissions fell 12% between 2019 and 2024.",
      },
    ],
  },
  pages: [
    {
      key: "gr-2",
      sources: ["S1"],
      env: {
        label: "Market share",
        title: "Tesco holds <em>more than a quarter</em> of the market.",
        html:
          '<div class="ss-row"><div class="ss-grow" style="flex:2"><div data-chart="c1" style="height:360px"></div>' +
          "<figcaption>by retailer, latest quarter</figcaption></div>" +
          '<div class="ss-card"><p class="ss-kicker">Leader</p><p><b>Tesco leads on {28.0%}.</b> <span class="ss-follow">The discounters keep gaining.</span></p></div></div>',
        charts: [
          {
            id: "c1",
            w: 720,
            h: 340,
            type: "donut",
            title: "Grocery market share",
            parts: [
              { label: "Tesco", value: { ref: "{28.0%}" } },
              { label: "Sainsbury's", value: { ref: "{15.2%}" } },
              { label: "Asda", value: { ref: "{12.6%}" } },
              { label: "Aldi", value: { ref: "{10.2%}" } },
              { label: "Other", value: { ref: "{34.0%}" } },
            ],
            focus: "Tesco",
          },
        ],
      },
    },
    {
      key: "gr-3",
      sources: ["S2"],
      env: {
        label: "Prices",
        title: "Grocery inflation is <em>back below two per cent</em>.",
        html:
          '<div class="ss-row"><div class="ss-grow" style="flex:2"><div data-chart="c1" style="height:360px"></div></div>' +
          '<div class="ss-card"><p class="ss-kicker">Inflation</p><p><b>From {17.5%} to {1.9%} in a year.</b> ' +
          '<span class="ss-follow">This slide in inflation reflects cheaper commodities.</span></p></div></div>',
        charts: [
          {
            id: "c1",
            w: 720,
            h: 360,
            type: "line",
            title: "Grocery price index, 2021 base",
            series: [
              {
                name: "Index",
                points: [
                  { label: "2022", value: { ref: "{112}" } },
                  { label: "2023", value: { ref: "{121}" } },
                  { label: "2024", value: { ref: "{124}" } },
                ],
              },
            ],
          },
        ],
      },
    },
    {
      key: "gr-4",
      sources: ["S3"],
      env: {
        label: "Packaging",
        title: "Stores use <em>less plastic per kilo</em> of food.",
        html:
          '<div class="ss-row"><div class="ss-tile ss-grow ss-accent"><p class="ss-kicker">Plastic packaging</p>' +
          '<div class="ss-tile-value">{0.031}</div><p class="ss-tile-label">of plastic per kilo of food, 2024</p></div>' +
          '<div class="ss-card ss-grow"><p class="ss-kicker">Intensity</p><p><b>Down from {0.036}/kg in 2020 to {0.031}/kg in 2024.</b></p>' +
          "<p>Scope 1 (S1) emissions from stores fell {12%}.</p>" +
          '<p class="ss-note">Plastic intensity is reported in kg/kg of food sold.</p></div></div>',
      },
    },
  ],
};

/* ── A deck in words only: planning policy options ──────────────── */

export const WORDS: FixtureDeck = {
  name: "words-only-planning",
  input: {
    title: "Options to speed up local planning",
    sources: [
      {
        id: "P1",
        title: "Options",
        publisher: "",
        text:
          "Councils report that planning departments lack specialist staff [1]. A shared regional service lets small councils pool ecologists and urban designers [2]. " +
          "Fee increases tied to service standards have been piloted [3].",
      },
      {
        id: "P2",
        title: "Risks",
        publisher: "",
        text: "Pooled services can slow decisions where councils disagree on priorities [2]. Fee rises meet resistance from small builders [4].",
      },
    ],
    citations: [
      { n: 1, title: "Planning capacity survey: local authority planning departments" },
      { n: 2, title: "Shared planning services: lessons from regional pilots" },
      { n: 3, title: "Planning fees and performance: evaluation of the pilot" },
      { n: 4, title: "Small builders and the planning system" },
    ],
  },
  pages: [
    {
      key: "wo-2",
      sources: ["P1"],
      env: {
        label: "Options",
        title:
          "Two options address the <em>specialist staff gap</em> in planning departments across the country this year.",
        html:
          '<ol class="ss-points"><li><h3>Pool specialists regionally</h3><p>Small councils share ecologists and urban designers.</p></li>' +
          "<li><h3>Tie fees to service</h3><p>Higher fees fund staff where service standards are met.</p></li></ol>" +
          '<div class="ss-card"><p class="ss-kicker">Decision</p><p>to be decided by the board in the first quarter.</p></div>',
      },
    },
    {
      key: "wo-3",
      sources: ["P2"],
      env: {
        label: "Risks",
        title: "Each option carries <em>a delivery risk</em>.",
        html:
          '<table class="ss-table"><thead><tr><th>Option</th><th>Risk</th></tr></thead><tbody>' +
          "<tr><td>Pooled service</td><td>Slower decisions where councils disagree.</td></tr>" +
          "<tr><td>Higher fees</td><td>Resistance from small builders.</td></tr></tbody></table>" +
          '<p class="ss-note">Source: shared planning services pilots; small builders survey.</p>',
      },
    },
  ],
};

/* ── The 17 Nov energy and housing material (decks A, B and C) ───── */

/** Deck A (battery storage), its slides 2 and 7 (r2) and slide 3 (r3): Moe's answer, its tables and sentences. */
const ENERGY_A =
  "| Metric | Value | Source |\n| --- | --- | --- |\n" +
  "| Grid-scale storage 2024 (IEA) | 150 GW | [3] |\n| Grid-scale storage 2030 (IEA) | ~1,000 GW | [3] |\n\n" +
  "The IEA's net-zero path is steeper still: grid-scale storage from 150 GW in 2024 to nearly 1,000 GW by 2030 [3].";
/** Deck A's system costs (r3 slide 3). */
const ENERGY_A3 =
  "NREL's 2025 update projects the overnight capital cost of a complete 4-hour lithium-ion system falling from **$334/kWh in 2024** to **$207/kWh (low) or $279/kWh (mid) by 2030** [5].\n\n" +
  "| Year | 4-hour system cost (2024$/kWh) | Source |\n| --- | --- | --- |\n" +
  "| 2024 | 334 | [5] |\n| 2030 (low) | 207 | [5] |\n| 2030 (mid) | 279 | [5] |\n| 2030 (high) | 354 | [5] |\n";
/** Deck B (heat pumps), its sales table (r3 slide 2): its citations in their own column. */
const ENERGY_B =
  "On a wider 21-country basis, sales hit a record 3.31 million in 2022, then 3.19 million in 2023 and 2.56 million in 2024 [2].\n\n" +
  "| Year | Sales (million units) | Scope | Source |\n| --- | --- | --- | --- |\n" +
  "| 2014 | 0.7 | 14 countries | [1] |\n| 2022 | 2.8 | 14 countries | [1] |\n| 2025 | 2.88 |  | [2] |\n";
/** Deck C (housing), slide 7 (a rate and its base) and slide 10 (cited sentences with no figure). */
const HOUSING_C7 =
  "But the low supply elasticity (0.14) means supply responds slowly, and the new target requires England to add 15 dwellings per 1,000 a year against the 8.38 actually achieved [4].";
const HOUSING_C10 =
  "Help to Buy raised house prices and had no detectable effect on construction in supply-constrained Greater London [7]. Stamp duty land tax creates a disincentive to move [8].";

export const ENERGY_17NOV: FixtureDeck = {
  name: "energy-housing-17nov",
  input: {
    title: "17 Nov energy and housing material",
    sources: [
      { id: "P1", title: "Battery storage", text: ENERGY_A, publisher: "" },
      { id: "P2", title: "System costs", text: ENERGY_A3, publisher: "" },
      { id: "P3", title: "Heat pump market", text: ENERGY_B, publisher: "" },
      { id: "P6", title: "Housing supply", text: HOUSING_C7, publisher: "" },
      { id: "P9", title: "Demand-side options", text: HOUSING_C10, publisher: "" },
    ],
    citations: [
      { n: 1, title: "Pump it down: why heat pump sales dropped in 2024_EHPA 2025" },
      { n: 2, title: "European heat pump sales increased 13% last year - pv magazine Global" },
      { n: 3, title: "IEA Grid-scale Storage" },
      { n: 4, title: "The determinants of local housing supply in England" },
      { n: 5, title: "Cost Projections for Utility-Scale Battery Storage: 2025 Update" },
      { n: 7, title: "Help to Buy and the housing market" },
      { n: 8, title: "Stamp duty land tax reforms" },
    ],
  },
  pages: [
    {
      // A2: the table cell written "150 GW" in bar rows, a sentence and a hero; B1: the hero's label ends "nearly".
      key: "A2",
      sources: ["P1"],
      env: {
        label: "Scale",
        title: "Grid-scale storage must grow <em>several-fold</em> by 2030.",
        html:
          '<div data-chart="requirement" style="height:170px"></div><p>Capacity was {150 GW} in 2024.</p>' +
          '<div class="ss-hero"><div class="ss-hero-value">{150 GW}</div><p class="ss-hero-label">EHPA estimate of total EU installed heat-pump stock, nearly</p></div>',
        charts: [
          {
            id: "requirement",
            type: "bar_ranked",
            title: "Grid-scale capacity — net-zero pathway",
            items: [
              { label: "2024", value: { ref: "{150 GW}" } },
              { label: "2030 requirement", value: { ref: "{1,000}" } },
            ],
          },
        ],
        facts: [
          {
            ref: "{150 GW}",
            label: "EHPA estimate of total EU installed heat-pump stock, nearly",
            quote: "150 GW",
          },
        ],
      },
    },
    {
      // A3: bare cells under "(2024$/kWh)" in the title, sentences and a column chart.
      key: "A3",
      sources: ["P2"],
      env: {
        label: "Costs",
        title: "Lithium-ion system costs could fall <em>to {207}</em> by 2030 in the low case.",
        html: '<div data-chart="c1" style="height:300px"></div><p><b>The low case falls from {334} to {207}.</b></p><p>It reaches USD {207} in the low case.</p>',
        charts: [
          {
            id: "c1",
            type: "column",
            title: "Complete four-hour lithium-ion system cost",
            series: [
              {
                points: [
                  { label: "2024", value: { ref: "{334}" } },
                  { label: "2030 low", value: { ref: "{207}" } },
                  { label: "2030 mid", value: { ref: "{279}" } },
                  { label: "2030 high", value: { ref: "{354}" } },
                ],
              },
            ],
          },
        ],
      },
    },
    {
      // A8: a lede that starts mid-sentence.
      key: "A8",
      sources: ["P1"],
      env: {
        label: "Supply chain",
        title: "Cathode supply is <em>concentrated</em>.",
        html:
          '<div class="ss-row"><div class="ss-hero-value">{150 GW}</div><p class="ss-lede"><b>of NMC cathodes contain minerals passing through China.</b></p></div>' +
          '<div class="ss-tile"><div class="ss-tile-value">{150 GW}</div><p class="ss-tile-label">of global capacity</p></div>',
      },
    },
    {
      // B2: a bare table cell under "Sales (million units)" as a tile, then a sales chart from the cited column table.
      key: "B2",
      sources: ["P3"],
      env: {
        label: "Sales",
        title: "Heat pump sales are <em>recovering</em>.",
        html:
          '<div class="ss-row"><div class="ss-col"><p class="ss-kicker">Latest recovery indicator</p><div class="ss-tile-value">{2.88}<span class="ss-unit">heat pumps</span></div><p class="ss-tile-label">annual sales in 2025</p></div>' +
          '<div class="ss-grow"><div data-chart="c1" style="height:320px"></div></div></div>',
        charts: [
          {
            id: "c1",
            type: "column",
            title: "Heat pump sales, units sold",
            series: [
              {
                points: [
                  { label: "2014", value: { ref: "{0.7}" } },
                  { label: "2022", value: { ref: "{2.8}" } },
                ],
              },
            ],
          },
        ],
      },
    },
    {
      // C7: a rate's base charted as an amount.
      key: "C7",
      sources: ["P6"],
      env: {
        label: "Supply",
        title: "England builds <em>half the homes</em> its target needs.",
        html: '<div data-chart="c1" style="height:440px"></div><p><b>{1,000} required annually.</b></p>',
        charts: [
          {
            id: "c1",
            type: "column",
            title: "Annual housing additions in England",
            series: [
              {
                points: [
                  { label: "Achieved", value: { ref: "{8.38}" } },
                  { label: "Required", value: { ref: "{1,000}" } },
                ],
              },
            ],
          },
        ],
      },
    },
    {
      // C10: a page in words; its foot names the sources its row's sentences cite.
      key: "C10",
      sources: ["P9"],
      env: {
        label: "Demand side",
        title: "Demand subsidies <em>raise prices</em>, not supply.",
        html: '<table class="ss-table"><tr><td>Help to Buy raised prices.</td></tr></table>',
      },
    },
  ],
};

export const SPREAD_DECKS: readonly FixtureDeck[] = [SPANISH, GROCERY, WORDS, ENERGY_17NOV];
