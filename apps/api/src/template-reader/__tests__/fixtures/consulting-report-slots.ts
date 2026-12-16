/**
 * The Consulting Report template's compile, as the staging walk of 13 Nov got it (OpenAI interpretation): each slot's
 * title, layout and note ("<what it is for> role:<role>"). archive/Template Workspaces/Consulting Report, 28 slides.
 */
import type { SlotMapping } from "../../types.js";

type Row = [
  title: string,
  skeleton: string | null,
  blocks: string[],
  message: string | null,
  note: string,
];

const ROWS: Row[] = [
  ["simplesurface", null, [], null, "Cover/title treated as Classic cover chrome. role:cover"],
  ["Contents", null, [], null, "Table of contents slide. role:other"],
  [
    "Executive Summary",
    "summary",
    ["kpi_tiles"],
    "magnitude",
    "High-level summary of key findings. role:thesis",
  ],
  [
    "Engagement Context & Objectives",
    "panel",
    ["points"],
    "structure",
    "Describes the context and goals of the engagement. role:argument",
  ],
  [
    "Current State",
    "panel",
    ["points"],
    "structure",
    "Details the current situation. role:exhibit",
  ],
  [
    "Performance Metrics",
    "panel",
    ["points"],
    "structure",
    "Presents key performance data. role:exhibit",
  ],
  [
    "Stakeholder Map",
    "panel",
    ["points"],
    "structure",
    "Maps out stakeholders involved. role:exhibit",
  ],
  [
    "External Changes",
    "panel",
    ["points"],
    "structure",
    "Discusses external factors affecting the situation. role:exhibit",
  ],
  [
    "Internal Issues",
    "panel",
    ["points"],
    "structure",
    "Highlights internal challenges. role:exhibit",
  ],
  [
    "Timing Considerations",
    "panel",
    ["points"],
    "structure",
    "Explains why the timing is critical. role:exhibit",
  ],
  [
    "Key Insight",
    "panel",
    ["points"],
    "structure",
    "Presents the central insight of the analysis. role:thesis",
  ],
  [
    "Strategic Options",
    "panel",
    ["points"],
    "structure",
    "Outlines three strategic paths forward. role:argument",
  ],
  [
    "Option A: Defend & Optimise",
    "panel",
    ["points"],
    "structure",
    "Details the first strategic option. role:exhibit",
  ],
  [
    "Option B: Selective Expansion",
    "panel",
    ["points"],
    "structure",
    "Details the second strategic option. role:exhibit",
  ],
  [
    "Option C: Bold Reinvention",
    "panel",
    ["points"],
    "structure",
    "Details the third strategic option. role:exhibit",
  ],
  [
    "Options Comparison",
    "full",
    ["table"],
    "structure",
    "Compares the trade-offs between options. role:exhibit",
  ],
  [
    "Recommendation",
    "panel",
    ["points"],
    "structure",
    "Presents the recommended course of action. role:thesis",
  ],
  [
    "Why This Option",
    "panel",
    ["points"],
    "structure",
    "Explains the rationale behind the recommendation. role:argument",
  ],
  [
    "Implementation: Mobilise (Days 0–30)",
    "panel",
    ["points"],
    "structure",
    "Details the first phase of implementation. role:exhibit",
  ],
  [
    "Implementation: Build (Days 30–90)",
    "panel",
    ["points"],
    "structure",
    "Details the second phase of implementation. role:exhibit",
  ],
  [
    "Implementation: Scale (Days 90–180)",
    "panel",
    ["points"],
    "structure",
    "Details the third phase of implementation. role:exhibit",
  ],
  [
    "Implementation: Embed (Days 180–365)",
    "panel",
    ["points"],
    "structure",
    "Details the final phase of implementation. role:exhibit",
  ],
  [
    "Operating Model Changes",
    "panel",
    ["points"],
    "structure",
    "Explains changes to the operating model. role:argument",
  ],
  [
    "Financial Impact: Investment Requirement",
    "panel",
    ["table"],
    "structure",
    "Presents financial investment details. role:exhibit",
  ],
  [
    "Financial Impact: Returns & Payback",
    "panel",
    ["table"],
    "structure",
    "Presents financial returns and payback period. role:exhibit",
  ],
  [
    "Risks & Mitigation",
    "full",
    ["timeline"],
    "sequence",
    "Outlines risks and mitigation strategies. role:exhibit",
  ],
  [
    "Sources & Methodology",
    "full",
    ["points"],
    null,
    "Lists sources and methodology used. role:appendix",
  ],
  [
    "Thank You",
    "panel",
    ["points"],
    "structure",
    "Closing slide with contact information. role:other",
  ],
];

export const CONSULTING_REPORT_SLOTS: SlotMapping[] = ROWS.map(
  ([title, skeleton, blocks, message, note], i) => ({
    n: i + 1,
    title,
    sourceFile: `slide${i + 1}.xml`,
    fit: blocks.includes("points") ? "approximate" : "supported",
    classic: {
      ...(skeleton ? { skeleton } : {}),
      ...(blocks.length ? { blocks } : {}),
      ...(message ? { message } : {}),
      note,
    },
  })
);
