#!/usr/bin/env node
/**
 * Generates the large smart-update fixture: a ~200-page (~80,000-word) working doc.
 *
 *   node scripts/dev/smart-update/large-doc.mjs [--seed 20261007] [--out file.md]
 *
 * Deterministic: the same seed gives byte-identical Markdown (a seeded generator, no clock, no
 * Math.random). Part 1 and the Sources list start from the hand-written working-doc.md fixture,
 * so the same follow-up Moe answer applies to the small and the large document. Part 2 is left out
 * on purpose (the contents list says "not yet written"); Parts 3 to 11 are generated filler with
 * 108 sections, 37 more tables (40 in all) and 138 more sources (150 in all).
 *
 * Everything in it is a synthetic test fixture. Companies, figures and sources are made up.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadWorkingDoc, parseArgs, words } from "./lib.mjs";

export const DEFAULT_SEED = 20261007;
const TARGET_WORDS = 71_000;
const TABLES_TO_ADD = 37;
const FIRST_GENERATED_SOURCE = 13;

/** mulberry32: a small, well-known seeded generator. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PARTS = [
  {
    title: "Regional markets",
    host: "regions",
    topics: [
      "North America",
      "Western Europe",
      "United Kingdom and Ireland",
      "Nordic countries",
      "Middle East and Gulf",
      "India",
      "Japan and South Korea",
      "Greater China",
      "Southeast Asia",
      "Australia and New Zealand",
      "Latin America",
      "Africa",
    ],
    rows: ["Hyperscale cloud", "Neocloud", "On-premises", "Public sector", "Colocation", "Other"],
  },
  {
    title: "Hardware and accelerators",
    host: "hardware",
    topics: [
      "Accelerator generations",
      "Memory and packaging",
      "Networking and interconnect",
      "Cooling",
      "Power delivery",
      "Server design",
      "Edge and on-device inference",
      "Specialised inference chips",
      "Refurbished and secondary hardware",
      "Hardware lifetimes and depreciation",
      "Supply chain concentration",
      "Component pricing",
    ],
    rows: [
      "Current generation",
      "Previous generation",
      "Inference-only chips",
      "Edge devices",
      "Servers",
    ],
  },
  {
    title: "Models and workloads",
    host: "models",
    topics: [
      "Frontier models",
      "Mid-tier models",
      "Open-weight models",
      "Small and on-device models",
      "Multimodal inference",
      "Code generation workloads",
      "Retrieval and search workloads",
      "Document processing",
      "Agentic workflows",
      "Voice and real-time workloads",
      "Batch workloads",
      "Fine-tuned and private models",
    ],
    rows: ["Chat", "Coding", "Documents", "Search", "Agents", "Voice"],
  },
  {
    title: "Pricing and commercial terms",
    host: "pricing",
    topics: [
      "Per-token pricing",
      "Per-hour pricing",
      "Committed-spend agreements",
      "Reserved capacity",
      "Spot and interruptible capacity",
      "Batch discounts",
      "Caching discounts",
      "Volume tiers",
      "Currency and tax",
      "Egress and data fees",
      "Support and service credits",
      "Price-reset mechanisms",
    ],
    rows: ["On-demand", "One-year commitment", "Three-year commitment", "Batch", "Spot"],
  },
  {
    title: "Supplier profiles",
    host: "suppliers",
    topics: [
      "Northwind Cloud",
      "Meridian Compute",
      "Aldervale AI",
      "Kestrel GPU Cloud",
      "Foxglove Compute",
      "Harbourline Hosting",
      "Ironbark Neocloud",
      "Lumenfield Infrastructure",
      "Quillon Models",
      "Tessera Inference",
      "Vantage Racks",
      "Orrin Hardware",
    ],
    rows: ["Capacity", "Reserved share", "Regions", "Availability", "Median contract"],
  },
  {
    title: "Buyer practice",
    host: "buyers",
    topics: [
      "Demand forecasting",
      "Workload tiering",
      "Quote collection",
      "Benchmarking",
      "Total cost modelling",
      "Procurement process",
      "Legal and compliance",
      "Security review",
      "Data residency",
      "Vendor risk assessment",
      "Exit planning",
      "Governance",
    ],
    rows: ["Large enterprise", "Mid-sized enterprise", "Public sector", "Start-up", "Reseller"],
  },
  {
    title: "Risk and resilience",
    host: "risk",
    topics: [
      "Capacity shortfall",
      "Price volatility",
      "Supplier failure",
      "Regulatory change",
      "Export controls",
      "Energy prices",
      "Model deprecation",
      "Lock-in",
      "Quality drift",
      "Outages and throttling",
      "Concentration risk",
      "Insurance and indemnity",
    ],
    rows: ["Low case", "Base case", "High case", "Stress case", "Mitigated case"],
  },
  {
    title: "Sector playbooks",
    host: "sectors",
    topics: [
      "Financial services",
      "Healthcare and life sciences",
      "Public sector",
      "Retail and consumer goods",
      "Manufacturing",
      "Telecommunications",
      "Energy and utilities",
      "Media and publishing",
      "Education",
      "Legal services",
      "Logistics and transport",
      "Software companies",
    ],
    rows: ["Tier 1 buyers", "Tier 2 buyers", "Tier 3 buyers", "New entrants", "Regulated units"],
  },
  {
    title: "Outlook and scenarios",
    host: "outlook",
    topics: [
      "Base case",
      "Low case",
      "High case",
      "2027 in detail",
      "2028 in detail",
      "2029 in detail",
      "2030 in detail",
      "2031 in detail",
      "Signposts to watch",
      "Decision triggers",
      "Budget ranges",
      "Open questions",
    ],
    rows: ["Base", "Low", "High", "Delayed adoption", "Faster efficiency"],
  },
];

/** Figure kinds the sentence templates ask for. */
function makeFigures(r) {
  const pick = (a) => a[Math.floor(r() * a.length)];
  const range = (lo, hi, d = 1) => (lo + r() * (hi - lo)).toFixed(d);
  return {
    usdB: () => `$${range(0.8, 96)}B`,
    pct: () => `${Math.round(3 + r() * 71)}%`,
    usdTok: () => `$${range(0.05, 9, 2)} per million tokens`,
    months: () => `${Math.round(2 + r() * 34)} months`,
    mw: () => `${Math.round(20 + r() * 900)} megawatts`,
    units: () => `${range(0.2, 14)} million units`,
    hours: () => `$${range(0.9, 6.4, 2)} an hour`,
    pp: () => `${range(0.5, 9)} percentage points`,
    pick,
  };
}

const METRICS = [
  ["contracted capacity", "mw"],
  ["average utilisation", "pct"],
  ["annual spend", "usdB"],
  ["blended price", "usdTok"],
  ["delivery lead time", "months"],
  ["share of workloads", "pct"],
  ["rental price", "hours"],
  ["capacity under construction", "mw"],
  ["accelerator shipments", "units"],
  ["committed volume", "usdB"],
];
const TRENDS = [
  "up from a much lower base the year before",
  "roughly in line with the baseline forecast",
  "ahead of most published estimates",
  "with the growth concentrated in the second half of the year",
  "although the range between suppliers was wide",
  "and the buyers interviewed expected it to rise again",
  "with little change expected before the next hardware generation",
  "which is the first time the figure has moved in this direction",
];
const REASONS = [
  "capacity is the first thing a supplier trades away when demand is high",
  "the price a buyer pays depends on commitments made a year or more earlier",
  "the choices made here set the limits on every later negotiation",
  "suppliers differ more on this point than on headline price",
  "small differences compound over a multi-year contract",
  "it is the part of the cost that a buyer can most easily control",
  "a mistake here is expensive to reverse once workloads depend on it",
  "the published figures hide a wide spread between suppliers",
];
const OPINIONS = [
  "the published terms were rarely the terms they signed",
  "they would negotiate this point harder next time",
  "the saving was real but smaller than the supplier promised",
  "the main benefit was flexibility, not price",
  "they had underestimated the effort of moving a workload",
  "the supplier's account team mattered more than the contract",
  "they now ask for the figure by region, not as a company average",
];
const ASSUMPTIONS = [
  "efficiency gains arrive a year earlier than planned",
  "accelerator output grows by a further third",
  "adoption in the slower sectors catches up with the leaders",
  "export rules tighten for two more regions",
  "agentic workloads reach half of all volume",
  "power connections arrive on the schedule suppliers have announced",
  "no new hardware generation ships inside the window",
];
const ACTIONS = [
  "keep the capacity filled",
  "finance the hardware",
  "meet its availability promise",
  "pay for power in the region",
  "hold the price through the second year",
  "serve the workload at that quality",
];
const UNCERTAINTIES = [
  "the pace of efficiency gains",
  "how much capacity is genuinely reserved rather than promised",
  "whether suppliers will hold published prices",
  "the effect of export rules on regional supply",
  "how quickly buyers move work to cheaper tiers",
  "the cost of power in new regions",
];
const CLAUSES = [
  "a price-reset clause tied to a published index",
  "a minimum-spend commitment",
  "an exit right after the first year",
  "a service credit capped at one month's fees",
  "a most-favoured-customer clause",
  "a right to move workloads between regions",
];
const ADJ = ["low", "high", "base", "delayed", "accelerated"];
const YEARS = ["2026", "2027", "2028", "2029", "2030", "2031"];

function sentence(r, f, topic, cite) {
  const pick = f.pick;
  const [metric, kind] = pick(METRICS);
  const year = pick(YEARS);
  const t = Math.floor(r() * 9);
  switch (t) {
    case 0:
      return `In ${year}, ${metric} for ${topic} was ${f[kind]()}${cite()}, ${pick(TRENDS)}.`;
    case 1:
      return `${topic} matters to a sourcing team because ${pick(REASONS)}.`;
    case 2:
      return `Buyers interviewed for this section reported ${metric} of ${f[kind]()}${cite()} and said ${pick(OPINIONS)}.`;
    case 3:
      return `The ${pick(ADJ)} case assumes ${pick(ASSUMPTIONS)}, which would move ${metric} to ${f[kind]()} by ${year}.`;
    case 4:
      return `A supplier quoting below ${f.usdTok()} should be asked how it intends to ${pick(ACTIONS)}.`;
    case 5:
      return `Compared with ${pick(YEARS.slice(0, 3))}, ${metric} for ${topic} is ${f.pct()} higher${cite()}, mostly because ${pick(REASONS)}.`;
    case 6:
      return `Contracts in this area typically run ${f.months()}${cite()}, with ${pick(CLAUSES)} as the usual protection for the buyer.`;
    case 7:
      return `The main uncertainty is ${pick(UNCERTAINTIES)}, which could move ${metric} by as much as ${f.pp()}.`;
    default:
      return `Rental prices for the current generation averaged ${f.hours()} in ${year}${cite()}, and the spread between the cheapest and dearest supplier was ${f.pct()}.`;
  }
}

function paragraph(r, f, topic, cite, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(sentence(r, f, topic, cite));
  return out.join(" ");
}

function numberTable(r, part, tableNo, years) {
  const rows = part.rows;
  const head = ["Item", ...years];
  const lines = [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`];
  for (const label of rows) {
    let v = 4 + r() * 60;
    const cells = years.map(() => {
      v *= 1 + (r() * 0.34 - 0.04);
      return v.toFixed(1);
    });
    lines.push(`| ${label} | ${cells.join(" | ")} |`);
  }
  return `Table ${tableNo}. ${part.title}: ${part.rows.length} measures by year (index, 2026 = baseline)\n\n${lines.join("\n")}`;
}

/** Pulls Part 1 (and everything before it) and the Sources list out of the small fixture. */
function splitWorkingDoc(md) {
  const sourcesAt = md.indexOf("\n## Sources\n");
  if (sourcesAt < 0) throw new Error("working-doc.md has no Sources section");
  const head = md.slice(0, sourcesAt).trimEnd();
  const sourcesBody = md
    .slice(sourcesAt + "\n## Sources\n".length)
    .trim()
    .split("\n")
    .filter((l) => /^\d+\./.test(l));
  return { head, sourcesBody };
}

export function generateLargeDoc({ seed = DEFAULT_SEED } = {}) {
  const r = rng(seed);
  const f = makeFigures(r);
  const { head, sourcesBody } = splitWorkingDoc(loadWorkingDoc());

  // 138 generated sources, numbered from 13, grouped by part (15 or 16 each).
  const perPart = Math.ceil(138 / PARTS.length);
  const generatedSources = [];
  const partRange = [];
  let n = FIRST_GENERATED_SOURCE;
  PARTS.forEach((part, p) => {
    const first = n;
    const count = Math.min(perPart, FIRST_GENERATED_SOURCE + 138 - n);
    for (let i = 0; i < count; i++, n++) {
      const topic = part.topics[i % part.topics.length];
      const url = `https://${part.host}.example.org/${topic.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${n}`;
      const title = `${topic}: ${["market note", "data release", "survey", "briefing", "price file"][i % 5]} ${2024 + (i % 3)}`;
      generatedSources.push(`${n}. [${title}](${url}) — ${url}`);
    }
    partRange[p] = { first, last: n - 1 };
  });
  const urlOf = (num) => {
    const line = generatedSources[num - FIRST_GENERATED_SOURCE] ?? sourcesBody[num - 1];
    return /\]\((\S+?)\)/.exec(line)[1];
  };

  // Which generated sections carry a table.
  const sectionCount = PARTS.reduce((a, p) => a + p.topics.length, 0);
  const order = [...Array(sectionCount).keys()];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const withTable = new Set(order.slice(0, TABLES_TO_ADD));

  const perSectionWords = Math.round((TARGET_WORDS - words(head)) / sectionCount);
  const body = [];
  let tableNo = 4;
  let sectionIndex = 0;
  PARTS.forEach((part, p) => {
    const partNo = p + 3;
    body.push(`## Part ${partNo} — ${part.title}`);
    body.push(
      `Part ${partNo} covers ${part.title.toLowerCase()} for the sourcing plan. It is generated filler for the large test document and carries made-up figures.`
    );
    const range = partRange[p];
    const span = range.last - range.first + 1;
    part.topics.forEach((topic, k) => {
      body.push(`### ${partNo}.${k + 1} ${topic}`);
      let cycle = k * 2;
      const cite = () => {
        let num;
        const roll = r();
        if (roll < 0.1) num = 1 + Math.floor(r() * 12);
        else if (roll < 0.2) num = FIRST_GENERATED_SOURCE + Math.floor(r() * 138);
        else num = range.first + (cycle++ % span);
        return ` [[${num}]](${urlOf(num)})`;
      };
      const target = Math.round(perSectionWords * (0.85 + r() * 0.3));
      let have = 0;
      let tableDone = !withTable.has(sectionIndex);
      while (have < target) {
        const para = paragraph(r, f, topic, cite, 3 + Math.floor(r() * 3));
        body.push(para);
        have += words(para);
        if (!tableDone && have > target / 2) {
          body.push(numberTable(r, part, tableNo++, ["2026", "2027", "2028", "2029", "2030"]));
          tableDone = true;
        }
      }
      sectionIndex++;
    });
  });

  // Contents: Part 1 as written, Part 2 still empty, Parts 3 to 11 written.
  const contentsStart = head.indexOf("**Contents**");
  const part1At = head.indexOf("\n## Part 1 ");
  const contents = [
    "**Contents**",
    "",
    "- Part 1 — Demand, supply and price (written)",
    "  - 1.1 Market size and growth",
    "  - 1.2 Demand drivers",
    "  - 1.3 Unit costs and pricing",
    "  - 1.4 Supply constraints",
    "- Part 2 — Supplier landscape and sourcing options (not yet written)",
    ...PARTS.map((part, p) => `- Part ${p + 3} — ${part.title} (written)`),
  ].join("\n");
  const marker =
    "> Synthetic test fixture (large version, about 200 pages) for the smart-update walk. Generated by scripts/dev/smart-update/large-doc.mjs. Every figure, company description and source in this document is illustrative and made up. It is not real data. The source links use reserved example domains and do not open real pages.";
  const headNew = (head.slice(0, contentsStart) + contents + "\n" + head.slice(part1At)).replace(
    /^> Synthetic test fixture[^\n]*$/m,
    marker
  );

  const markdown = `${headNew}\n\n${body.join("\n\n")}\n\n## Sources\n\n${[...sourcesBody, ...generatedSources].join("\n")}\n`;
  const stats = {
    words: words(markdown),
    headings: (markdown.match(/^#{1,6} /gm) ?? []).length,
    tables: (markdown.match(/^\|\s*-{3,}\s/gm) ?? []).length,
    sources: sourcesBody.length + generatedSources.length,
  };
  return { markdown, stats };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const { markdown, stats } = generateLargeDoc({
    seed: args.seed ? Number(args.seed) : DEFAULT_SEED,
  });
  if (args.out) fs.writeFileSync(args.out, markdown);
  console.log(`large doc: ${JSON.stringify(stats)}${args.out ? ` -> ${args.out}` : ""}`);
}
