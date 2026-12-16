import type { Fit, SlotMapping } from "./types.js";

/** Closed inventory the Classic slide engine can honour today. */
export const CLASSIC_INVENTORY = {
  skeletons: ["panel", "full", "two", "summary"] as const,
  blocks: [
    "column",
    "bar_ranked",
    "stacked",
    "line",
    "donut",
    "waterfall",
    "scatter",
    "table",
    "kpi_tiles",
    "points",
    "two_sided",
    "timeline",
    "flow",
    "matrix_2x2",
    "profile",
  ] as const,
  messages: [
    "change",
    "ranking",
    "magnitude",
    "part_to_whole",
    "deviation",
    "correlation",
    "flow",
    "sequence",
    "structure",
  ] as const,
  looks: ["classic"] as const,
  fonts: ["Arial", "Calibri", "Georgia", "Times New Roman"] as const,
};

type Rule = {
  re: RegExp;
  fit: Fit;
  skeleton?: string;
  blocks?: string[];
  message?: string;
  note: string;
};

const RULES: Rule[] = [
  {
    re: /\bcover\b/i,
    fit: "supported",
    note: "Cover is code-drawn chrome in Classic (not a planner block).",
  },
  {
    re: /executive summary|kpi|one-page|board readout/i,
    fit: "supported",
    skeleton: "summary",
    blocks: ["kpi_tiles"],
    message: "magnitude",
    note: "Map to summary + kpi_tiles; dense multi-KPI strips may need a table fallback.",
  },
  {
    re: /\bmacc\b|marginal abatement|cost curve/i,
    fit: "unsupported",
    note: "Custom MACC SVG is not a Classic chart. Approximate only as ranked bars + table if forced.",
  },
  {
    re: /pathway|trajectory|emissions path/i,
    fit: "approximate",
    skeleton: "full",
    blocks: ["line"],
    message: "change",
    note: "Pathway charts → line; policy/cap overlays are approximate.",
  },
  {
    re: /sub-?field map|4\s*[×x]\s*4|taxonomy|coordinate system/i,
    fit: "approximate",
    skeleton: "full",
    blocks: ["matrix_2x2"],
    message: "structure",
    note: "4×N maps exceed matrix_2x2; approximate as 2×2 or a dense table.",
  },
  {
    re: /artifact|mockup|gmail|browser chrome|screenshot|fig\.\s*\d/i,
    fit: "unsupported",
    note: "UI/artifact mockups are freeform HTML; Classic has no mockup block.",
  },
  {
    re: /workflow.?decomposition|task.?level|model-doable|human-in-loop/i,
    fit: "approximate",
    skeleton: "full",
    blocks: ["table"],
    message: "structure",
    note: "Task grids → table with tags; logo walls remain unsupported.",
  },
  {
    re: /make\s*\/\s*won'?t|won'?t make|bets we/i,
    fit: "supported",
    skeleton: "two",
    blocks: ["points", "points"],
    message: "structure",
    note: "Two-column make/won't → two points blocks.",
  },
  {
    re: /so-?what|try this week|closing matrix|role.?×/i,
    fit: "supported",
    skeleton: "full",
    blocks: ["table"],
    message: "structure",
    note: "Role action matrix → table.",
  },
  {
    re: /then\s*\/\s*now|what changed|2015|decade/i,
    fit: "supported",
    skeleton: "full",
    blocks: ["table"],
    message: "change",
    note: "Then/now/new pivot → table.",
  },
  {
    re: /thesis|we believe|falsifiable/i,
    fit: "supported",
    skeleton: "full",
    blocks: ["points"],
    message: "structure",
    note: "Single-claim thesis → full + short points / so-what.",
  },
  {
    re: /references|sources|appendix|bibliography|doi/i,
    fit: "supported",
    skeleton: "full",
    blocks: ["points"],
    note: "References → points or table; DOI density may overflow word limits.",
  },
  {
    re: /timeline|milestones|schedule|quarter/i,
    fit: "supported",
    skeleton: "full",
    blocks: ["timeline"],
    message: "sequence",
    note: "Milestones → timeline (≤5 events) or table if denser.",
  },
  {
    re: /capex|financial|disclosure|governance|risk|contingen/i,
    fit: "supported",
    skeleton: "panel",
    blocks: ["table"],
    message: "structure",
    note: "Dense ops/finance pages → panel + table.",
  },
  {
    re: /convergence|divergence|controversy|open questions|synthesis/i,
    fit: "supported",
    skeleton: "panel",
    blocks: ["points"],
    message: "structure",
    note: "Argument clusters → panel + points (or two_sided for divergence).",
  },
  {
    re: /chart|bar|column|donut|waterfall|scatter|stacked/i,
    fit: "supported",
    skeleton: "panel",
    blocks: ["column"],
    message: "magnitude",
    note: "Named chart kinds map into the Classic chart set when data fits SHAPE limits.",
  },
  {
    re: /table|matrix|grid/i,
    fit: "supported",
    skeleton: "full",
    blocks: ["table"],
    message: "structure",
    note: "Tables map directly when ≤8 rows / region column caps.",
  },
];

function pickRule(title: string, html: string): Rule {
  const hay = `${title}\n${html.slice(0, 2500)}`;
  for (const rule of RULES) {
    if (rule.re.test(hay)) return rule;
  }
  return {
    re: /.*/,
    fit: "approximate",
    skeleton: "panel",
    blocks: ["points"],
    message: "structure",
    note: "No strong pattern — default panel + points.",
  };
}

export function mapSlot(opts: {
  n: number;
  title: string;
  sourceFile: string;
  html: string;
  objectTypes: Record<string, number>;
}): SlotMapping {
  const rule = pickRule(opts.title, opts.html);
  let fit = rule.fit;
  let note = rule.note;

  // Freeform charts in HTML that aren't simple Classic charts.
  if ((opts.objectTypes.chart ?? 0) > 0 && /<svg[\s>]/i.test(opts.html) && fit === "supported") {
    if (/\bmacc\b|waterfall-like|custom/i.test(opts.html + opts.title)) {
      fit = "approximate";
      note = `${note} SVG chart present — verify against Classic chart kinds.`;
    }
  }
  if ((opts.objectTypes.shape ?? 0) > 40) {
    fit = fit === "unsupported" ? fit : "approximate";
    note = `${note} Dense shape composition (${opts.objectTypes.shape} shapes) will not preserve freeform layout.`;
  }

  return {
    n: opts.n,
    title: opts.title,
    sourceFile: opts.sourceFile,
    fit,
    classic: {
      skeleton: rule.skeleton,
      blocks: rule.blocks,
      message: rule.message,
      note,
    },
  };
}

/** Guess a Classic theme palette from scraped tokens / hexes. */
export function themeGuess(tokens: Record<string, string>): Record<string, string> {
  const values = Object.values(tokens);
  // Prefer near-white papers; avoid mistaking hairline greys (#E5E5E5) for the page.
  const paper =
    values.find((h) => /^#F[8-9A-F][0-9A-F]{4}$/i.test(h) || /^#FFFFFF$/i.test(h)) ??
    values.find((h) => /^#F[0-9A-F]{5}$/i.test(h)) ??
    "#FFFFFF";
  const ink =
    values.find((h) => /^#0[0-9A-F]{5}$/i.test(h) || /^#1[0-4][0-9A-F]{4}$/i.test(h)) ?? "#111111";
  const accent =
    values.find((h) => /^(#A619|#0F766E|#D643|#B453|#A6)/i.test(h)) ??
    values.find((h) => h !== paper && h !== ink && !/^#E[0-9A-F]{5}$/i.test(h)) ??
    "#0F766E";
  return {
    paper,
    ink,
    accent,
    band: ink,
    tint: paper,
    font: "Arial",
  };
}
