/**
 * The Library tab: every skeleton and every block drawn once, through the same checks and layout
 * as the designed slides. A block draws the report's own numbers where the report has content of
 * its shape; where it has none (a waterfall, a scatter, a flow, a 2x2, a profile, a line or a
 * stacked mix), it draws sample figures, and the slide says so: "Sample data, not from this
 * report". Pure; no React.
 */

import {
  checkStoryboard,
  layoutOpener,
  layoutSlide,
  numberBook,
  scopeOf,
  type DesignPalette,
  type EngineNumberIn,
  type LayoutContext,
  type NumberBook,
  type Resolved,
} from "@simplesurface/shared/design";
import type { ParsedTable } from "@simplesurface/shared/report-numbers";

import type { Badge, Deck, DeckPage, StoryboardFile } from "./deck-types";

/**
 * What the library reads of the report it draws from: the engine numbers, each section's content ids and tables, the
 * title, and the evidence behind a field (for the source line). The bench's theme sample passes an empty one.
 */
export interface LibraryLab {
  data: {
    report: {
      title: string;
      fields: Record<string, { provenance?: { evidenceId?: string | null } | null } | undefined>;
      evidence: Record<string, { publisher?: string | null; title?: string | null } | undefined>;
    };
  };
  /** Engine id ("market-size:n12") → the report field that shows it. */
  fieldByEngineId: Map<string, string>;
  book: NumberBook;
  sections: { id: string; title: string; contentIds: string[]; parsedTables: ParsedTable[] }[];
}

/** "Source: Mordor Intelligence; ConsultingQuest." with what code worked out. */
function sourceLineFor(lab: LibraryLab, keys: readonly string[], worked: boolean): string {
  const fields = lab.data.report.fields;
  const evidence = lab.data.report.evidence;
  const publishers: string[] = [];
  for (const k of keys) {
    const f = fields[lab.fieldByEngineId.get(k) ?? ""];
    const ev = f?.provenance?.evidenceId ? evidence[f.provenance.evidenceId] : undefined;
    const who = (ev?.publisher || ev?.title)?.replace(/^www\./, "");
    if (who && !publishers.includes(who)) publishers.push(who);
  }
  const cited = publishers.length
    ? `Source${publishers.length > 1 ? "s" : ""}: ${publishers.join("; ")}.`
    : "";
  return [
    cited,
    worked ? "Growth rates and totals worked out by Simplesurface from these figures." : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export const SAMPLE_LABEL = "Sample data, not from this simpledoc";

const s = (
  id: string,
  value: number,
  written: string,
  extra: Partial<EngineNumberIn> = {}
): EngineNumberIn => ({
  fieldId: `sample:${id}`,
  value,
  written,
  verdict: "confirmed",
  ...extra,
});

/** Invented figures for the blocks the report has no content for. */
const SAMPLE: EngineNumberIn[] = [
  // stacked: channel mix, per cent of sales
  s("n1", 62, "62%", { unit: "%", period: "2022" }),
  s("n2", 28, "28%", { unit: "%", period: "2022" }),
  s("n3", 10, "10%", { unit: "%", period: "2022" }),
  s("n4", 55, "55%", { unit: "%", period: "2024" }),
  s("n5", 31, "31%", { unit: "%", period: "2024" }),
  s("n6", 14, "14%", { unit: "%", period: "2024" }),
  s("n7", 47, "47%", { unit: "%", period: "2026" }),
  s("n8", 33, "33%", { unit: "%", period: "2026" }),
  s("n9", 20, "20%", { unit: "%", period: "2026" }),
  // line: price index, two grades, eight quarters
  ...[100, 104, 109, 113, 111, 116, 121, 119].map((v, i) => s(`n${11 + i}`, v, String(v))),
  ...[100, 101, 103, 106, 108, 107, 110, 114].map((v, i) => s(`n${21 + i}`, v, String(v))),
  // waterfall: cost build-up, USD per tonne
  s("n31", 410, "USD 410", { currency: "USD" }),
  s("n32", 120, "USD 120", { currency: "USD" }),
  s("n33", 65, "USD 65", { currency: "USD" }),
  s("n34", 25, "USD 25", { currency: "USD" }),
  s("n35", 620, "USD 620", { currency: "USD" }),
  // scatter: share vs growth by segment
  ...[
    [24, 3.1],
    [18, 6.8],
    [15, 4.2],
    [12, 9.5],
    [9, 2.4],
    [7, 11.2],
  ].flatMap(([share, g], i) => [
    s(`n${41 + i}`, share!, `${share}%`, { unit: "%" }),
    s(`n${51 + i}`, g!, `${g}%`, { unit: "%", sentence: `grew ${g}% a year` }),
  ]),
  // flow: margin per stage, per cent
  s("n61", 12, "12%", { unit: "%" }),
  s("n62", 18, "18%", { unit: "%" }),
  s("n63", 9, "9%", { unit: "%" }),
  s("n64", 22, "22%", { unit: "%" }),
  // profile
  s("n71", 4.2e9, "USD 4.2 billion", { currency: "USD", period: "2025" }),
  s("n72", 11, "11%", { unit: "%", period: "2025" }),
  s("n73", 38000, "38,000"),
  s("n74", 21, "21", {}),
];

const pt = (label: string, ref: string) => ({ label, value: { ref } });

interface Entry {
  key: string;
  label: string;
  section: string;
  sample: boolean;
  slide: Record<string, unknown>;
}

const takeaways = (a: string, b: string, c?: string) => [
  { lead: "What it shows", text: a },
  { lead: "Why it matters", text: b },
  ...(c ? [{ lead: "Caveat", text: c }] : []),
];

/** The report's content where a block fits it; sample figures where the report has none. */
function entries(): Entry[] {
  const sample = (key: string, label: string, slide: Record<string, unknown>): Entry => ({
    key,
    label,
    section: "sample",
    sample: true,
    slide,
  });
  const report = (
    key: string,
    label: string,
    section: string,
    slide: Record<string, unknown>
  ): Entry => ({ key, label, section, sample: false, slide });
  return [
    // Skeletons
    report("sk-panel", "Skeleton: panel (one block, two to four takeaways)", "market-size", {
      skeleton: "panel",
      headline: "Europe's consulting market grows {cagr n1 n3} a year to {n3} by 2031",
      takeaways: takeaways(
        "Europe's consulting services market from 2025 to the 2031 forecast.",
        "Europe grows faster than North America's management consulting market."
      ),
      blocks: [
        {
          type: "column",
          title: "Europe consulting services market size",
          series: [{ points: [pt("2025", "n1"), pt("2026F", "n2"), pt("2031F", "n3")] }],
          forecast_from: "2026F",
          focus: "2031F",
          growth: "cagr",
        },
      ],
      from: ["p1"],
    }),
    report("sk-full", "Skeleton: full (one wide block)", "drivers-constraints", {
      skeleton: "full",
      headline:
        "Digital transformation lifts demand while scarce talent and falling real fees press on margins",
      sowhat: "Growth goes to firms that can hire and price for outcomes",
      blocks: [
        {
          type: "two_sided",
          title: "Drivers and constraints",
          left: {
            title: "Drivers",
            tone: "up",
            items: [
              { text: "Digital transformation drives {n1} of new contracts, up from {n2} in 2020" },
              { text: "Reporting rules cover {n5}+ companies and need third-party assurance" },
              { text: "Over {n6} of enterprises rely more on consultants" },
            ],
          },
          right: {
            title: "Constraints",
            tone: "down",
            items: [
              { text: "Attrition runs at {n12} a year" },
              { text: "Real hourly rates for strategy work fell {n14} over 2022–2025" },
              { text: "Big Four, strategy houses and IT majors converge in Europe" },
            ],
          },
        },
      ],
      from: ["p2", "p3", "p4", "p5", "p6", "p7"],
    }),
    report("sk-two", "Skeleton: two (two blocks, one point)", "market-size", {
      skeleton: "two",
      headline: "North America is larger today; Europe grows faster to 2031",
      notes: ["", "North America's figures cover management consulting only."],
      blocks: [
        {
          type: "kpi_tiles",
          tiles: [
            { value: { ref: "n4" }, label: "Europe, growth a year 2026–2031" },
            { value: { ref: "n8" }, label: "North America, growth a year 2026–2031" },
          ],
        },
        {
          type: "column",
          title: "Market size by region",
          series: [
            { name: "Europe", points: [pt("2025", "n1"), pt("2026F", "n2"), pt("2031F", "n3")] },
            {
              name: "North America",
              points: [pt("2025", "n5"), pt("2026F", "n6"), pt("2031F", "n7")],
            },
          ],
          forecast_from: "2026F",
        },
      ],
      from: ["p1", "p2"],
    }),
    // Blocks
    report("b-column", "Block: column", "market-size", {
      skeleton: "panel",
      headline: "North America's management consulting market passes {n7} by 2031",
      takeaways: takeaways(
        "North America's market size, 2025 to the 2031 forecast.",
        "The US holds nearly {n10} of the region's spend."
      ),
      blocks: [
        {
          type: "column",
          title: "North America management consulting",
          series: [{ points: [pt("2025", "n5"), pt("2026F", "n6"), pt("2031F", "n7")] }],
          forecast_from: "2026F",
          focus: "2025",
        },
      ],
      from: ["p2"],
    }),
    report("b-bar", "Block: bar_ranked", "product-segments", {
      skeleton: "panel",
      headline: "Technology is Europe's largest service line, with {n6} of turnover",
      takeaways: takeaways(
        "Share of turnover by service line in a nine-country panel, 2024.",
        "The top three lines hold {sum n6 n7 n8} of turnover."
      ),
      blocks: [
        {
          type: "bar_ranked",
          title: "Share of turnover by service line",
          items: [
            pt("Technology", "n6"),
            pt("Strategy", "n7"),
            pt("Operations", "n8"),
            pt("Finance & Risk", "n9"),
            pt("People & Change", "n10"),
            pt("Sales & Marketing", "n11"),
            pt("Other", "n12"),
          ],
          focus: "Technology",
        },
      ],
      from: ["t1"],
    }),
    sample("b-stacked", "Block: stacked", {
      skeleton: "panel",
      headline: "Online sales take share from stores every year in the sample",
      takeaways: takeaways(
        "A channel mix over three years, per cent of sales.",
        "Stores fall from {n1} to {n7} of sales."
      ),
      blocks: [
        {
          type: "stacked",
          title: "Sales by channel",
          labels: ["2022", "2024", "2026"],
          series: [
            { name: "Stores", values: [{ ref: "n1" }, { ref: "n4" }, { ref: "n7" }] },
            { name: "Online", values: [{ ref: "n2" }, { ref: "n5" }, { ref: "n8" }] },
            { name: "Wholesale", values: [{ ref: "n3" }, { ref: "n6" }, { ref: "n9" }] },
          ],
          percent: true,
          focus: "Online",
        },
      ],
      from: [],
    }),
    sample("b-line", "Block: line", {
      skeleton: "full",
      headline: "Grade A prices ran ahead of grade B through the sample period",
      blocks: [
        {
          type: "line",
          title: "Price index by grade",
          series: [
            {
              name: "Grade A",
              points: [
                "Q1 2024",
                "Q2 2024",
                "Q3 2024",
                "Q4 2024",
                "Q1 2025",
                "Q2 2025",
                "Q3 2025",
                "Q4 2025",
              ].map((q, i) => pt(q, `n${11 + i}`)),
            },
            {
              name: "Grade B",
              points: [
                "Q1 2024",
                "Q2 2024",
                "Q3 2024",
                "Q4 2024",
                "Q1 2025",
                "Q2 2025",
                "Q3 2025",
                "Q4 2025",
              ].map((q, i) => pt(q, `n${21 + i}`)),
            },
          ],
          focus: "Grade A",
        },
      ],
      from: [],
    }),
    report("b-donut", "Block: donut", "product-segments", {
      skeleton: "panel",
      headline: "Technology, strategy and operations hold two thirds of turnover",
      takeaways: takeaways(
        "Turnover by service line, 2024; the four smaller lines added.",
        "Technology alone holds {n6}."
      ),
      blocks: [
        {
          type: "donut",
          title: "Share of turnover by service line",
          parts: [
            pt("Technology", "n6"),
            pt("Strategy", "n7"),
            pt("Operations", "n8"),
            { label: "All other lines", value: { calc: "sum", of: ["n9", "n10", "n11", "n12"] } },
          ],
          focus: "Technology",
        },
      ],
      from: ["t1"],
    }),
    sample("b-waterfall", "Block: waterfall", {
      skeleton: "full",
      headline: "Energy and freight add most to the delivered cost in the sample",
      blocks: [
        {
          type: "waterfall",
          title: "Delivered cost build-up",
          start: pt("Material", "n31"),
          steps: [
            { label: "Energy", value: { ref: "n32" }, direction: "up" },
            { label: "Freight", value: { ref: "n33" }, direction: "up" },
            { label: "Margin", value: { ref: "n34" }, direction: "up" },
          ],
          end: pt("Delivered", "n35"),
        },
      ],
      from: [],
    }),
    sample("b-scatter", "Block: scatter", {
      skeleton: "full",
      headline: "The smaller segments grow fastest in the sample",
      blocks: [
        {
          type: "scatter",
          title: "Share against growth by segment",
          x_title: "Share of market",
          y_title: "Growth a year",
          items: ["Retail", "Industrial", "Public", "Health", "Energy", "Digital"].map(
            (label, i) => ({ label, x: { ref: `n${41 + i}` }, y: { ref: `n${51 + i}` } })
          ),
          focus: "Digital",
        },
      ],
      from: [],
    }),
    report("b-table", "Block: table", "outlook", {
      skeleton: "full",
      headline: "Europe's markets grow faster than North America's on every forecast scope",
      blocks: [
        {
          type: "table",
          title: "Forecasts by market scope",
          columns: ["Market scope", "Size, 2031", "Growth a year, 2026–2031"],
          rows: [
            { label: "Europe consulting services", cells: [{ ref: "n32" }, { ref: "n33" }] },
            { label: "Europe management consulting", cells: [{ ref: "n34" }, { ref: "n35" }] },
            {
              label: "North America management consulting",
              cells: [{ ref: "n36" }, { ref: "n37" }],
            },
            {
              label: "North America strategic consulting",
              cells: [{ ref: "n38" }, { ref: "n39" }],
            },
          ],
          focus_row: "Europe management consulting",
        },
      ],
      from: ["t1"],
    }),
    report("b-kpi", "Block: kpi_tiles", "market-size", {
      skeleton: "full",
      headline: "North America is the larger market; Europe grows faster",
      blocks: [
        {
          type: "kpi_tiles",
          tiles: [
            { value: { ref: "n5" }, label: "North America, management consulting, 2025" },
            { value: { ref: "n1" }, label: "Europe, consulting services, 2025" },
            { value: { ref: "n8" }, label: "North America, growth to 2031" },
            { value: { ref: "n4" }, label: "Europe, growth to 2031" },
          ],
        },
      ],
      from: ["p1", "p2"],
    }),
    report("b-points", "Block: points", "drivers-constraints", {
      skeleton: "full",
      headline: "Four forces shape consulting demand in both regions",
      blocks: [
        {
          type: "points",
          items: [
            {
              icon: "cpu",
              heading: "Digital transformation",
              text: "Drives {n1} of new consulting contracts, up from {n2} in 2020.",
            },
            {
              icon: "gavel",
              heading: "Reporting rules",
              text: "Sustainability reporting covers {n5}+ companies and needs third-party assurance.",
            },
            {
              icon: "users",
              heading: "Scarce talent",
              text: "Attrition runs at {n12} a year; demand outgrows hiring at many firms.",
            },
            {
              icon: "trending-up",
              heading: "Hiring plans",
              text: "{n26} of consultancies plan to recruit in 2026.",
            },
          ],
        },
      ],
      from: ["p2", "p3", "p5", "p9"],
    }),
    report("b-two", "Block: two_sided", "drivers-constraints", {
      skeleton: "full",
      headline: "Opportunities come from AI and new delivery models, risks from talent and price",
      blocks: [
        {
          type: "two_sided",
          left: {
            title: "Opportunities",
            tone: "up",
            items: [
              { text: "Hybrid consulting grows fastest, at {n21} a year" },
              { text: "Remote delivery in Europe grows {n23} a year to 2031" },
            ],
          },
          right: {
            title: "Risks",
            tone: "down",
            items: [
              { text: "Salary rises of {n17} run ahead of inflation of {n18}" },
              { text: "Technology integrators and AI specialists enter the field" },
            ],
          },
        },
      ],
      from: ["p6", "p7", "p8"],
    }),
    report("b-timeline", "Block: timeline", "drivers-constraints", {
      skeleton: "full",
      headline: "Digital work's share of new contracts rose as industry growth picks up",
      blocks: [
        {
          type: "timeline",
          title: "Milestones in the section",
          events: [
            { date: "2020", text: "Digital transformation drives {n2} of new contracts" },
            { date: "2025", text: "Digital transformation's share reaches {n1}" },
            {
              date: "2026",
              text: "Industry growth projected at {n24}; {n26} of firms plan to hire",
            },
            { date: "2027", text: "Industry growth projected at {n25}" },
          ],
        },
      ],
      from: ["p2", "p9"],
    }),
    sample("b-flow", "Block: flow", {
      skeleton: "full",
      headline: "Distribution earns the widest margin along the sample value chain",
      blocks: [
        {
          type: "flow",
          title: "Value chain and margin by stage",
          stages: [
            {
              name: "Raw material",
              text: "Mining and first processing of ore",
              value: { ref: "n61" },
            },
            {
              name: "Conversion",
              text: "Smelting, rolling and finishing into grades",
              value: { ref: "n62" },
            },
            {
              name: "Fabrication",
              text: "Cutting and forming parts to order",
              value: { ref: "n63" },
            },
            {
              name: "Distribution",
              text: "Stockholding and delivery to buyers",
              value: { ref: "n64" },
            },
          ],
        },
      ],
      from: [],
    }),
    sample("b-matrix", "Block: matrix_2x2", {
      skeleton: "full",
      headline: "Two categories are strategic and need long-term supply deals in the sample",
      blocks: [
        {
          type: "matrix_2x2",
          title: "Categories by supply risk and spend",
          x: { title: "Spend", low: "Low", high: "High" },
          y: { title: "Supply risk", low: "Low", high: "High" },
          quadrants: [
            { title: "Bottleneck", items: ["Specialty resins", "Test equipment"] },
            { title: "Strategic", items: ["Steel coil", "Aluminium sheet"] },
            { title: "Non-critical", items: ["Office supplies", "Packaging tape"] },
            { title: "Leverage", items: ["Freight", "Corrugated boxes", "Fasteners"] },
          ],
          focus: 1,
        },
      ],
      from: [],
    }),
    sample("b-profile", "Block: profile", {
      skeleton: "full",
      headline: "The sample leader pairs scale with the highest margin in its field",
      blocks: [
        {
          type: "profile",
          name: "Example Holdings",
          figures: [
            { label: "Revenue, 2025", value: { ref: "n71" } },
            { label: "Operating margin, 2025", value: { ref: "n72" } },
            { label: "Employees", value: { ref: "n73" } },
            { label: "Countries served", value: { ref: "n74" } },
          ],
          facts: [
            { label: "Focus", text: "Industrial services for energy and transport customers." },
            {
              label: "Strategy",
              text: "Buys regional specialists and moves them onto one delivery platform.",
            },
            {
              label: "Watch",
              text: "Depends on a few large contracts that come up for renewal soon.",
            },
          ],
        },
      ],
      from: [],
    }),
  ];
}

export function buildLibrary(input: {
  lab: LibraryLab;
  palette: DesignPalette;
  summary?: StoryboardFile;
}): Deck {
  const { lab, palette } = input;
  const sampleBook: NumberBook = numberBook([{ sectionId: "sample", numbers: SAMPLE }]);
  const book = new Map([...lab.book, ...sampleBook]);
  const pages: DeckPage[] = [];
  const calcs = new Map<string, Resolved>();
  const ctx = (e: { sample: boolean; section: string }, page: number): LayoutContext => {
    const sec = lab.sections.find((x) => x.id === e.section);
    return {
      palette,
      eyebrow: e.sample ? SAMPLE_LABEL : `${sec?.title ?? ""} · From this simpledoc`,
      footer: e.sample ? SAMPLE_LABEL : lab.data.report.title,
      page,
      sourceFor: (keys) => (e.sample ? `${SAMPLE_LABEL}.` : sourceLineFor(lab, keys, false)),
    };
  };
  let page = 1;
  // The opener skeleton: the first section's, as the Designed tab draws it.
  const first = lab.sections[0];
  if (first)
    pages.push({
      kind: "designed",
      key: "lib:opener",
      section: first.id,
      page: page,
      label: "Skeleton: opener (made by code)",
      badge: null,
      notes: null,
      layout: layoutOpener(
        {
          number: 1,
          title: first.title,
          lede: null,
          headlines: ["The section's slide headlines are listed here, in order"],
        },
        { ...ctx({ sample: false, section: first.id }, page++) }
      ),
      blocks: [],
      skeleton: "opener",
    });
  // The summary skeleton: the report's own executive summary storyboard, when there is one.
  if (input.summary) {
    const res = checkStoryboard({
      storyboard: input.summary.json,
      context: { section: "summary", scope: scopeOf(lab.book, "summary"), tables: [] },
      contentIds: [],
      layout: {
        ...ctx({ sample: false, section: "" }, page),
        eyebrow: "Executive summary · From this simpledoc",
      },
    });
    const c = res.slides[0];
    if (c?.ok && c.resolved) {
      const layout = layoutSlide(c.resolved, {
        ...ctx({ sample: false, section: "" }, page),
        eyebrow: "Executive summary · From this simpledoc",
      });
      layout.calcs.forEach((x) => x.key && calcs.set(x.key, x));
      pages.push({
        kind: "designed",
        key: "lib:summary",
        section: null,
        page: page++,
        label: "Skeleton: summary (executive summary only)",
        badge: { tone: "ok", text: "Fits · Numbers linked", detail: [] },
        notes: null,
        layout,
        blocks: ["kpi_tiles"],
        skeleton: "summary",
      });
    }
  }
  for (const e of entries()) {
    const ids = lab.sections.find((x) => x.id === e.section)?.contentIds ?? [];
    const from = (e.slide.from as string[] | undefined) ?? [];
    const res = checkStoryboard({
      storyboard: {
        section: e.section,
        slides: [e.slide],
        unused: ids.filter((id) => !from.includes(id)),
      },
      context: {
        section: e.section,
        scope: scopeOf(book, e.section),
        tables: lab.sections.find((x) => x.id === e.section)?.parsedTables ?? [],
      },
      contentIds: ids,
      layout: ctx(e, page),
    });
    const c = res.slides[0]!;
    const label = `${e.label}${e.sample ? ` · ${SAMPLE_LABEL}` : " · from this simpledoc"}`;
    if (!c.ok || !c.layout) {
      const badge: Badge = {
        tone: "plain",
        text: `Not drawn: ${c.failures[0]?.reason ?? res.frameError ?? ""}`,
        detail: c.failures.map((f) => `${f.check}: ${f.reason}`),
      };
      pages.push({
        kind: "failed",
        key: `lib:${e.key}`,
        section: e.section,
        page: page++,
        label,
        badge,
        notes: null,
        reason: badge.text,
      });
      continue;
    }
    c.layout.calcs.forEach((x) => x.key && calcs.set(x.key, x));
    pages.push({
      kind: "designed",
      key: `lib:${e.key}`,
      section: e.section,
      page: page++,
      label,
      badge: {
        tone: "ok",
        text: e.sample ? `Fits · ${SAMPLE_LABEL}` : "Fits · Numbers linked",
        detail: c.notes,
      },
      notes: null,
      layout: c.layout,
      blocks: c.slide!.blocks.map((b) => b.type),
      skeleton: c.slide!.skeleton,
    });
  }
  return { pages, sections: [], calcs: [...calcs.values()] };
}
