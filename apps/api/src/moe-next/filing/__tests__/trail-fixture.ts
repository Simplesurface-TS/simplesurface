/**
 * The staging thread of 12 Oct, rebuilt from its stored facts (#97): Moe answered a table of contents WITH citations
 * (answer A), the analyst asked for it in the report, Moe typed it again with NO citations (answer B). Auto-filing
 * filed B; then the analyst pressed "Add to report" on A. Sources carry the text Moe stored for them.
 */
import type { SessionSourceRow, ThreadMessage } from "../../update/material.js";

export const TRAIL_REPORT = [
  "# Procurement software for mid-market manufacturers",
  "",
  "For the board. Whether to enter the US market.",
  "",
].join("\n");

/** Answer A: the contents, cited the way the harness stores it (text and cite segments). */
export const ANSWER_A: ThreadMessage = {
  sequenceNum: 2,
  role: "assistant",
  segments: [
    {
      type: "text",
      text: "Here is a table of contents for the report.\n\n**1. Executive summary**\n\n",
    },
    {
      type: "text",
      text: "**2. Market definition**: procurement software sold to mid-market manufacturers",
    },
    { type: "cite", sourceIds: ["s1"] },
    { type: "text", text: ".\n\n**3. Market size**: the global market reached $7.43B in 2025" },
    { type: "cite", sourceIds: ["s2"] },
    { type: "text", text: ", growing 9.8% a year" },
    { type: "cite", sourceIds: ["s2"] },
    {
      type: "text",
      text: ".\n\n**4. How buyers buy**: most order by email: >60% of mid-market manufacturers",
    },
    { type: "cite", sourceIds: ["s3"] },
    { type: "text", text: ", against 25% in 2022 that used a portal" },
    { type: "cite", sourceIds: ["s3"] },
    { type: "text", text: ".\n\n**5. Competitors**: Tacto clients €430K in savings" },
    { type: "cite", sourceIds: ["s4"] },
    { type: "text", text: ".\n\n**6. Public buyers**: Harris County signed a $2.5M contract" },
    { type: "cite", sourceIds: ["s5"] },
    { type: "text", text: ".\n\n**7. Pricing**: fees run at 15–30% of the savings" },
    { type: "cite", sourceIds: ["s3"] },
    {
      type: "text",
      text: ".\n\n**8. Implications for market entry** (positioning, first buyers, pricing)",
    },
  ],
  toolCalls: [],
};

/** Answer B: the same contents typed again as plain text, no citations, part 8 left out. */
export const ANSWER_B: ThreadMessage = {
  sequenceNum: 4,
  role: "assistant",
  segments: [
    {
      type: "text",
      text: [
        "I can't write into the report myself, but here is the outline to paste:",
        "",
        "**1. Executive summary**",
        "",
        "**2. Market definition**: procurement software sold to mid-market manufacturers.",
        "",
        "**3. Market size**: the global market reached $7.43B in 2025, growing 9.8% a year.",
        "",
        "**4. How buyers buy**: most order by email: >60% of mid-market manufacturers, against 25% in 2022 that used a portal.",
        "",
        "**5. Competitors**: Tacto clients €430K in savings.",
        "",
        "**6. Public buyers**: Harris County signed a $2.5M contract.",
        "",
        "**7. Pricing**: fees run at 15–30% of the savings.",
        "",
        "Market entry implications would follow once the parts above are in.",
      ].join("\n"),
    },
  ],
  toolCalls: [],
};

export const TRAIL_THREAD: ThreadMessage[] = [
  {
    sequenceNum: 1,
    role: "user",
    segments: [{ type: "text", text: "Give me a table of contents for a US market entry report." }],
    toolCalls: [],
  },
  ANSWER_A,
  {
    sequenceNum: 3,
    role: "user",
    segments: [{ type: "text", text: "Draft that into the report." }],
    toolCalls: [],
  },
  ANSWER_B,
];

/**
 * Sources with what Moe stored: the survey's figures are in its page text but not in its 400-character excerpt;
 * Harris County's page says "$2.5m+"; Tacto's says "over €430,000" (for one client).
 */
export const TRAIL_SOURCES: SessionSourceRow[] = [
  {
    sourceId: "s1",
    url: "https://example.com/definition",
    title: "Mid-market procurement",
    excerpt: "Mid-market manufacturers buy procurement software differently from enterprises.",
    bodyText: null,
  },
  {
    sourceId: "s2",
    url: "https://example.com/market-size",
    title: "Market size 2025",
    excerpt: "The global procurement software market reached USD 7.43 billion in 2025.",
    bodyText:
      "The global procurement software market reached USD 7.43 billion in 2025 and is set to grow at 9.8% a year to 2030.",
  },
  {
    sourceId: "s3",
    url: "https://example.com/buyer-survey",
    title: "Buyer survey 2025",
    excerpt: "We surveyed 1,200 buyers at manufacturers with 100 to 1,000 staff.",
    bodyText:
      "We surveyed 1,200 buyers at manufacturers with 100 to 1,000 staff. More than 60 per cent still place orders by email; in 2022 only 25% used a supplier portal. Software fees typically run at 15 to 30 per cent of the savings they deliver.",
  },
  {
    sourceId: "s4",
    url: "https://example.com/tacto",
    title: "Tacto case study",
    excerpt: "One Tacto client saved over €430,000 in its first year.",
    bodyText: "One Tacto client saved over €430,000 in its first year on direct materials.",
  },
  {
    sourceId: "s5",
    url: "https://example.com/harris",
    title: "Harris County award",
    excerpt: "Harris County awarded a $2.5m+ procurement platform contract.",
    bodyText: "Harris County awarded a $2.5m+ procurement platform contract in March.",
  },
];

/** The parts B plans, as the planner names them, in a jumbled order. */
export const B_PARTS = [
  "3. Market size",
  "1. Executive summary",
  "2. Market definition",
  "5. Competitors",
  "4. How buyers buy",
  "7. Pricing",
  "6. Public buyers",
];

/** A writer that writes a part from the material line under its heading, citations as given, and nothing for part 1. */
export function trailWriter(user: string): { markdown: string; conflicts: [] } {
  const heading = /HEADING OF THE NEW SECTION: (.+)/.exec(user)?.[1]?.trim() ?? "";
  const bare = heading.replace(/^\d+\.\s*/, "");
  const line = user
    .split("\n")
    .find((l) => l.startsWith(`**${heading}**`) || l.includes(`**${heading}**`));
  const body = line ? line.replace(/^\*\*[^*]+\*\*:?\s*/, "").trim() : "";
  if (!body || bare === "Executive summary") return { markdown: "", conflicts: [] };
  return { markdown: body.charAt(0).toUpperCase() + body.slice(1), conflicts: [] };
}
