/**
 * The first real simpleslides deck on staging (15 Nov 2026, "Global grid-scale battery storage outlook 2025–2030",
 * 11 slides), rebuilt for tuning pass 1. The staging database could not be read when this was written (its sign-in had
 * lapsed), so this is rebuilt from the deck's screenshots: each page's words, figures, classes and source names as the
 * slide showed them, and each source's sentence around the figure with the unit the slide lost. Nothing personal.
 *
 * The source sentences are reconstructions: the figures and the source names are the slides' own; the words around a
 * figure are written to state it as a source would ("890 GW of storage"). Where a source's unit is not on the slide at
 * all (slide 11's clearing price), it is a stated assumption (/MWh).
 */
import type { FactsInput } from "../../../slide-maker/facts.js";

export const TITLE = "Global grid-scale battery storage outlook 2025–2030";

/** The cover's sentence (the outline's thesis), word for word from slide 1. */
export const THESIS =
  "Grid-scale battery storage is set to grow several-fold to 2030 — from ~150 GW installed at end-2024 to 790–1,500 GW under IEA scenarios — but returns hinge on policy support and supply-chain risks.";

/** The sources, as the slides' source lines named them (page titles, noise and all). */
export const SOURCES: FactsInput["sources"] = [
  {
    id: "S2",
    title:
      "Battery Energy Storage Systems: Energy Market Review, Challenges, and Opportunities in Frequency Control Ancillary Services",
    url: "https://www.mdpi.com/1996-1073/18/15/4174",
    text: "Global installed grid-scale battery storage capacity stood at ~150 GW at the end of 2024. Under the IEA Stated Policies Scenario it reaches 790 GW by 2030, and 1,200–1,500 GW under the Net Zero Emissions scenario.",
  },
  {
    id: "S3",
    title: "Global Progress Toward Renewable Electricity: Tracking the Role of Solar (Version 5)",
    url: "https://www.osti.gov/servlets/purl/3011918",
    text: "Of the 126.1 GW cumulative grid-scale BESS reported, China holds 60%, the US 20.4% and Europe 8.8%.",
  },
  {
    id: "S4",
    title: "Energy storage systems for deep decarbonization: A critical review",
    text: "BESS costs are projected to fall from USD 150/kWh in 2020 to USD 52/kWh by 2030.",
  },
  {
    id: "S5",
    title: "Energy Transition and Expansion of Renewable Energies",
    text: "Lithium-ion pack prices were USD 139/kWh in 2023 and reach about USD 70/kWh for stationary applications in 2025.",
  },
  {
    id: "S6",
    title: "Article Grid connection barriers to renewable energy deployment in the United States",
    text: "Active connection requests in the US total 2,600 GW, against an installed power-plant fleet of 1,280 GW. Connection times rose 70% over the past decade.",
  },
  {
    id: "S7",
    title: "Search for All Records | OSTI.GOV",
    // The slide's source line named this page; its URL is not in the screenshots (the staging record could not be read).
    text: "About 890 GW of storage capacity was awaiting connection at the end of 2024.",
  },
  {
    id: "S8",
    title: "Impact Of FERC Policies On New Generator Interconnection Efficiency",
    text: "Withdrawal rates of around 80% make queue position a weak proxy for deployable capacity.",
  },
  {
    id: "S9",
    title: "Economic and Regulatory Challenges for Energy Storage Integration: A Taiwan Case Study",
    text: "Taiwan's new-service clearing price fell from USD 18/MWh to 6.25/MWh within twelve months.",
  },
  {
    id: "S10",
    title:
      "Status and prospects of lithium iron phosphate manufacturing in the lithium battery industry | MRS Communications | Springer Nature Link",
    text: "LFP represents about 74% of China's cathode material shipments.",
  },
];

/**
 * The pages as the model returned them, rebuilt from the screenshots. `{written}` stands for the token of the figure
 * written so (the test looks its ref up), so a page reads as the slide did.
 */
export const PAGES = {
  /** Slide 2: a table and two lines; the lower half empty; "~150" (the model typed the "~"), "790", "1,200–1,500" with no GW. */
  p2: {
    sources: ["S2"],
    env: {
      label: "Capacity outlook",
      title: "Grid-scale battery storage capacity is set to grow several-fold by 2030.",
      html:
        '<div class="ss-kicker">Global installed battery storage capacity</div>' +
        '<div class="ss-row"><div class="ss-grow" style="flex:2"><div class="ss-panel">' +
        '<table class="ss-table"><thead><tr><th>Period</th><th>Scenario</th><th class="ss-num">Capacity</th></tr></thead>' +
        '<tbody><tr><td>End of 2024</td><td>Installed base</td><td class="ss-num">~{150}</td></tr>' +
        '<tr class="ss-focus"><td>2030</td><td>IEA Stated Policies</td><td class="ss-num">{790}</td></tr>' +
        '<tr><td>2030</td><td>IEA Net Zero Emissions</td><td class="ss-num">{1,200–1,500}</td></tr></tbody></table></div>' +
        '<p class="ss-note">The outlook spans distinct policy scenarios, not a single forecast range.</p></div>' +
        '<div class="ss-col ss-grow"><div class="ss-kicker">Stated-policy case</div>' +
        '<p class="ss-lede">{790} by 2030 puts substantial expansion inside the existing policy outlook.</p>' +
        '<div class="ss-kicker">Policy-driven upside</div>' +
        "<p>Net zero requires {1,200–1,500} by 2030—a materially larger deployment opportunity.</p></div></div>",
    },
  },
  /** Slide 3: the tile "126.1" with no GW; a kicker above the chart saying what its title says. */
  p3: {
    sources: ["S3"],
    env: {
      label: "Regional concentration",
      title: "China, the US and Europe dominate global grid-scale battery storage capacity.",
      html:
        '<div class="ss-row"><div class="ss-grow" style="flex:2">' +
        '<div class="ss-kicker">Share of global cumulative grid-scale BESS capacity</div>' +
        '<div data-chart="c1" style="height:360px"></div>' +
        '<p class="ss-note">Shares reflect cumulative capacity, not annual additions.</p></div>' +
        '<div class="ss-col ss-grow"><div class="ss-panel"><div class="ss-kicker">Global installed base</div>' +
        '<div class="ss-tile-value">{126.1}</div><div class="ss-tile-label">Cumulative grid-scale BESS capacity</div></div>' +
        '<p class="ss-lede">China alone accounts for {60%}—making it the primary market for assessing deployment scale.</p>' +
        "<p>The US holds {20.4%} and Europe {8.8%}, defining the next priorities for geographic exposure.</p></div></div>",
      charts: [
        {
          id: "c1",
          w: 740,
          h: 360,
          type: "bar_ranked",
          title: "Share of global cumulative grid-scale BESS capacity",
          items: [
            { label: "China", value: { ref: "{60%}" } },
            { label: "US", value: { ref: "{20.4%}" } },
            { label: "Europe", value: { ref: "{8.8%}" } },
          ],
          focus: "China",
        },
      ],
    },
  },
  /** Slide 4: "USD 150 in 2020 to USD 52 by 2030", the per-kWh lost. */
  p4: {
    sources: ["S4", "S5"],
    env: {
      label: "Storage economics",
      title:
        "Battery pack and system costs are falling sharply, improving grid-scale storage economics.",
      html:
        '<div class="ss-row"><div class="ss-grow" style="flex:2"><div class="ss-kicker">Pack cost reset</div>' +
        '<div data-chart="c1" style="height:340px"></div>' +
        '<p class="ss-note">The 2025 estimate is for stationary applications.</p></div>' +
        '<div class="ss-col ss-grow"><div class="ss-panel ss-tint"><div class="ss-kicker">System cost outlook</div>' +
        '<p class="ss-lede">BESS costs are projected to fall from {USD 150} in 2020 to {USD 52} by 2030.</p></div>' +
        '<p class="ss-lede">Stationary packs reach roughly {USD 70} by 2025, versus {USD 139} in 2023.</p>' +
        '<p class="ss-note">Pack prices and BESS costs use different units; they are not directly comparable.</p></div></div>',
      charts: [
        {
          id: "c1",
          w: 740,
          h: 340,
          type: "column",
          title: "Lithium-ion battery pack cost (USD/kWh)",
          series: [
            {
              points: [
                { label: "2023", value: { ref: "{USD 139}" } },
                { label: "2025", value: { ref: "{USD 70}" } },
              ],
            },
          ],
          focus: "2025",
        },
      ],
    },
  },
  /** Slide 9: the tile "890", the bars "2,600" and "1,280" with no GW, and the last box cut off. */
  p9: {
    sources: ["S6", "S7", "S8"],
    env: {
      label: "Deployment bottleneck",
      title:
        "Interconnection is the biggest deployment bottleneck, with US queues exceeding twice the installed fleet.",
      html:
        '<div class="ss-kicker">US grid access constraint</div>' +
        '<div class="ss-row"><div class="ss-grow" style="flex:2">' +
        '<div data-chart="c1" style="height:400px"></div></div>' +
        '<div class="ss-col ss-grow">' +
        '<div class="ss-tile ss-accent"><div class="ss-tile-value">{890}</div>' +
        '<div class="ss-tile-label">Storage awaiting connection at end-2024: grid access gates an investable pipeline.</div></div>' +
        '<div class="ss-panel"><p class="ss-lede">Connection times rose {70%} over the past decade, delaying revenue commencement.</p>' +
        '<hr class="ss-rule" style="margin:12px 0"><p>Withdrawal rates of around {80%} make queue position a weak proxy for deployable capacity.</p></div>' +
        '<div class="ss-tint" style="padding:16px 18px"><strong>Underwrite grid access before equipment:</strong> connection certainty is a prerequisite for committing capital.</div>' +
        "</div></div>",
      charts: [
        {
          id: "c1",
          w: 740,
          h: 400,
          type: "bar_ranked",
          title: "US capacity: active connection requests versus installed power-plant fleet",
          items: [
            { label: "Active connection requests", value: { ref: "{2,600}" } },
            { label: "Installed power-plant fleet", value: { ref: "{1,280}" } },
          ],
          focus: "Active connection requests",
        },
      ],
    },
  },
  /** Slide 11: "USD 18 to 6.25", the unit lost on both. */
  p11: {
    sources: ["S9"],
    env: {
      label: "Investment implications",
      title: "Storage's strong outlook demands returns resilient to policy and supply-chain risks.",
      html:
        '<div class="ss-panel ss-tint"><div class="ss-kicker">Underwrite returns, not deployment</div>' +
        '<p class="ss-lede">Taiwan\'s new-service price fell from {USD 18} to {6.25} within twelve months.</p></div>',
    },
  },
} as const;

/**
 * Slides 3 and 9 written in the bold Classic kit (look study §3–4), as the new WRITE asks: one emphasis in the title, a
 * hero card with its unit in ss-unit, bar rows (a bar_ranked chart, its title the kicker), cards and the takeaway strip.
 * The same facts and figures as the deck's own pages; slide 9 asks for the dark ground (it is the deck's turn).
 */
export const KIT = {
  p3: {
    sources: ["S3"],
    env: {
      label: "Regional concentration",
      title:
        "Grid batteries are a <em>China-first market</em>; the US and Europe trail far behind.",
      html:
        '<div class="ss-row" style="gap:28px">' +
        '<div class="ss-card ss-dark ss-hero" style="flex:2">' +
        '<p class="ss-kicker">Global installed base</p>' +
        '<div class="ss-hero-value">{126.1}<span class="ss-unit">GW</span></div>' +
        '<p class="ss-hero-label">of grid-scale battery storage, cumulative, worldwide</p>' +
        '<p class="ss-note">Shares are of cumulative capacity, not annual additions.</p></div>' +
        '<div class="ss-grow" style="flex:3"><div data-chart="c1" style="height:290px"></div></div>' +
        "</div>" +
        '<div class="ss-strip"><p class="ss-kicker">So what</p>' +
        '<p class="ss-lede"><b>Three markets hold {sum 60% 20.4% 8.8%} of the world\'s grid batteries.</b> ' +
        '<span class="ss-follow">China alone is the market that sets deployment scale, so its policy and its prices move every other one.</span></p></div>',
      charts: [
        {
          id: "c1",
          w: 680,
          h: 290,
          type: "bar_ranked",
          title: "Share of global installed capacity",
          items: [
            { label: "China", value: { ref: "{60%}" } },
            { label: "US", value: { ref: "{20.4%}" } },
            { label: "Europe", value: { ref: "{8.8%}" } },
          ],
          focus: "China",
        },
      ],
    },
  },
  p9: {
    sources: ["S6", "S7", "S8"],
    env: {
      label: "Deployment bottleneck",
      title:
        "Interconnection is the <em>binding constraint</em>: US queues run twice the installed fleet.",
      ground: "dark",
      html:
        '<div class="ss-row" style="gap:28px">' +
        '<div class="ss-grow" style="flex:3"><div data-chart="c1" style="height:230px"></div></div>' +
        '<div class="ss-tile ss-accent" style="flex:2"><p class="ss-kicker">Awaiting connection</p>' +
        '<div class="ss-tile-value">{890}<span class="ss-unit">GW</span></div>' +
        '<p class="ss-tile-label">of storage in US queues at end-2024</p></div></div>' +
        '<div class="ss-grid-2">' +
        '<div class="ss-card"><p class="ss-kicker">Slower</p><p><b>Connection times rose {70%} in a decade.</b> <span class="ss-follow">Revenue starts later.</span></p></div>' +
        '<div class="ss-card"><p class="ss-kicker">Weak signal</p><p><b>About {80%} of requests are withdrawn.</b> <span class="ss-follow">A queue place proves little.</span></p></div>' +
        "</div>" +
        '<div class="ss-strip"><p class="ss-lede"><b>Underwrite grid access before equipment.</b> <span class="ss-follow">Connection certainty comes before capital.</span></p></div>',
      charts: [
        {
          id: "c1",
          w: 680,
          h: 230,
          type: "bar_ranked",
          title: "US capacity: queue against fleet",
          items: [
            { label: "Connection requests", value: { ref: "{2,600}" } },
            { label: "Installed fleet", value: { ref: "{1,280}" } },
          ],
          focus: "Connection requests",
        },
      ],
    },
  },
} as const;
