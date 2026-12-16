/**
 * Regression, live /update on the 79k-word working doc (2026-10-07): the figure guard left out the section's OWN
 * sentences and Moe's sourced figures. Cause: the writer cited as `[19](url)` (a link whose text is the number);
 * that form was not read as a citation, so "19" became a figure no source states, and every sentence carrying a
 * two-digit citation was dropped (on the small doc all citations were single digits, which never count as figures).
 * Reduced from the stored proposal: the 1.1 rewrite (c1) and the 6.1 pricing append (c3).
 */
import { describe, expect, it } from "vitest";
import { planUpdate } from "../engine.js";
import { buildMaterial, type SessionSourceRow, type ThreadMessage } from "../material.js";
import { dropUnsupportedNumbers, figuresIn, withoutMarkup } from "../guards.js";
import { reportDoc, scriptedModel } from "./fixtures.js";

const DOC_ID = "00000000-0000-4000-8000-0000000000d2";
const TRACKER = "https://marketdata.example.org/inference-spend-tracker-2026";

const DOC = `# Sourcing Market Intelligence Report <!-- ss {"sid":"title00001"} -->

## Part 1 — Demand, supply and price <!-- ss {"sid":"part100001"} -->

Part 1 answers four questions in order.

### 1.1 Market size and growth <!-- ss {"sid":"b6uk38dfce"} -->

Global spending on AI inference compute reached an estimated $29.8B in 2025 and is expected to be $38.4B in 2026 [[1]](${TRACKER}). That figure counts what customers pay for running trained models in production.

On the baseline used in this report, spending reaches $48.2B in 2027 and $112.7B in 2031, a compound annual growth rate of about 24% from 2026 [[1]](${TRACKER}).

Their spend grows from $6.9B in 2026 to $37.0B in 2031, an annual rate of about 40%, and their share of the market rises from 18% to 33% over the same years [[2]](https://cloudwatch.example.com/neocloud-overview). As the neocloud share doubles, the average commitment length in the market falls [[2]](https://cloudwatch.example.com/neocloud-overview).

Interviews with enterprise buyers suggest the break-even point sits at roughly 55% to 65% sustained utilisation of the accelerators, below which renting wins [[3]](https://interviews.example.net/buyers-q2-2026).

## Part 6 — Prices <!-- ss {"sid":"part600001"} -->

### 6.1 Per-token pricing <!-- ss {"sid":"kcjet2v6dy"} -->

Rental prices for the current generation averaged $1.35 an hour in 2026 [[3]](https://interviews.example.net/buyers-q2-2026).

## Sources

1. [Inference Compute Spend Tracker](${TRACKER}) — ${TRACKER}
2. [Neocloud Market Overview](https://cloudwatch.example.com/neocloud-overview) — https://cloudwatch.example.com/neocloud-overview
3. [Enterprise Buyer Interviews](https://interviews.example.net/buyers-q2-2026) — https://interviews.example.net/buyers-q2-2026
`;

// 18 chat sources, as in the live thread, so the document's own sources take two-digit local numbers (19 …).
const SOURCES: SessionSourceRow[] = Array.from({ length: 18 }, (_, i) => ({
  sourceId: `s${i + 1}`,
  url:
    i === 0
      ? "https://www.gartner.com/en/newsroom/press-releases/2025-10-15-gartner-ai-iaas"
      : i === 10
        ? "https://developers.openai.com/api/docs/pricing"
        : i === 15
          ? "https://aliteq.com/gpu-cloud-rental-pricing-2026"
          : `https://example.com/source-${i + 1}`,
  title: `Source ${i + 1}`,
  excerpt: i === 16 ? "Spot H100 capacity ran at roughly $1.73–2.04 per GPU-hour." : "",
}));

const text = (t: string) => ({ type: "text", text: t });
const cite = (...ids: string[]) => ({ type: "cite", sourceIds: ids });

const THREAD: ThreadMessage[] = [
  {
    sequenceNum: 1,
    role: "user",
    segments: [text("Who supplies inference capacity and at what price?")],
    toolCalls: [],
  },
  {
    sequenceNum: 2,
    role: "assistant",
    segments: [
      text(
        "## Market size\n\nGartner's series covers inference on AI-optimised IaaS only: $9.2B in 2025 and $23.3B in 2026"
      ),
      cite("s1"),
      text(".\n\n"),
      text("Other sources "),
      ...Array.from({ length: 14 }, (_, i) => cite(`s${i + 2}`)),
      text(
        ".\n\n## Prices\n\nFlagship output is $50.00 per million tokens for OpenAI's GPT-6 Astra, with Gemini 3.1 Pro at $12.00"
      ),
      cite("s11"),
      text(
        ". On-demand GPU rental ranged from $3.85 (Nebius H100) to $8.60 (CoreWeave B200) per GPU-hour across neoclouds"
      ),
      cite("s16", "s17", "s18"),
      text("."),
    ],
    toolCalls: [],
  },
];

/** The live writer's habit: every citation as `[n](url)`, the document's own ones copied from the section. */
const asNumberLinks = (md: string) => md.replace(/\[\[(\d+)\]\]\(([^)]+)\)/g, "[$1]($2)");

async function planLive() {
  const { json, map } = reportDoc(DOC);
  const model = scriptedModel({
    planner: [
      JSON.stringify({
        changes: [
          {
            kind: "replace_section",
            targetSid: "b6uk38dfce",
            label: "Update market size with Gartner's narrower series",
            uses: ["A1.1"],
          },
          {
            kind: "append_to_section",
            targetSid: "kcjet2v6dy",
            label: "Add typical 2026 prices",
            uses: ["A1.2"],
          },
        ],
      }),
    ],
    writer: (user) => {
      if (user.includes("CURRENT SECTION\nGlobal spending")) {
        const current = user.split("CURRENT SECTION\n")[1]!.split("\n\nMATERIAL")[0]!;
        return JSON.stringify({
          markdown: [
            asNumberLinks(current),
            "Gartner's series covers inference on AI-optimised IaaS only: $9.2B in 2025 and $23.3B in 2026 [1](https://www.gartner.com).",
            `The market may reach $999B by 2040 [19](${TRACKER}).`,
          ].join("\n\n"),
          conflicts: [],
        });
      }
      return JSON.stringify({
        markdown: [
          "Flagship output is $50.00 per million tokens for OpenAI's GPT-6 Astra, with Gemini 3.1 Pro at $12.00 [11](https://developers.openai.com).",
          "On-demand GPU rental ranged from $3.85 (Nebius H100) to $8.60 (CoreWeave B200) per GPU-hour [16](https://aliteq.com)[17](https://aicomputetracker.com).",
          "Spot H100 capacity runs at roughly $1.73–2.04 per GPU-hour [17](https://aicomputetracker.com).",
        ].join(" "),
        conflicts: [],
      });
    },
  });
  return planUpdate({
    proposalId: "upd-large",
    threadId: "t1",
    documentId: DOC_ID,
    instructions: "",
    material: buildMaterial({ messages: THREAD, sources: SOURCES, documentId: DOC_ID }),
    doc: { json, map, analystEdited: [] },
    call: model,
  });
}

describe("figure guard on a large document (live regression)", () => {
  it("keeps every sentence the section already has, whatever the writer's citation form", async () => {
    const { proposal } = await planLive();
    const c1 = proposal.changes.find((c) => c.targetSid === "b6uk38dfce")!;
    for (const kept of [
      "$29.8B in 2025 and is expected to be $38.4B in 2026",
      "$48.2B in 2027 and $112.7B in 2031",
      "$6.9B in 2026 to $37.0B in 2031",
      "As the neocloud share doubles",
      "55% to 65% sustained utilisation",
      "$9.2B in 2025 and $23.3B in 2026",
    ])
      expect(c1.after).toContain(kept);
    // Only the invented figure is left out.
    expect(c1.leftOut).toHaveLength(1);
    expect(c1.leftOut[0]).toMatch(/^Left out: The market may reach \$999B by 2040/);
    // Citations end up as proper links in the document's numbering: the doc's own [1] stays [1] with its url,
    // and Gartner's becomes a cited source with its full url, not the bare host the writer wrote.
    expect(c1.after).toContain(`$38.4B in 2026 [[1]](${TRACKER})`);
    expect(c1.after).toMatch(
      /\$23\.3B in 2026 \[\[\d+\]\]\(https:\/\/www\.gartner\.com\/en\/newsroom\/press-releases\//
    );
    expect(c1.after).not.toContain("(https://www.gartner.com)");
    expect(c1.sourceNs.length).toBeGreaterThan(1);
  });

  it("keeps Moe's sourced figures in an append, including one only a cited source's excerpt states", async () => {
    const { proposal } = await planLive();
    const c3 = proposal.changes.find((c) => c.targetSid === "kcjet2v6dy")!;
    expect(c3.leftOut).toEqual([]);
    expect(c3.after).toContain("$50.00 per million tokens");
    expect(c3.after).toContain("$3.85 (Nebius H100) to $8.60 (CoreWeave B200)");
    expect(c3.after).toContain("$1.73–2.04 per GPU-hour");
    expect(c3.after).toContain("(https://developers.openai.com/api/docs/pricing)");
  });
});

describe("citation markers and urls are never figures", () => {
  it("reads no figure in [19](url), [[19]](url), [19] or a bare url", () => {
    const s = `Spend rose [19](${TRACKER}) and [[23]](https://x.org/a-2031) [41] see https://y.org/q-2029/77 and www.z.com/2030.`;
    expect(figuresIn(s)).toEqual([]);
    expect(withoutMarkup(s)).not.toMatch(/\d/);
  });

  it("a sentence already in the section is always kept, even with a figure no source states", () => {
    const section = `Spend was $29.8B in 2025 [[19]](${TRACKER}).`;
    const out = dropUnsupportedNumbers(
      `Spend was $29.8B in 2025 [19](${TRACKER}). It hit $31B in 2026.`,
      [],
      [section]
    );
    expect(out.markdown).toBe(`Spend was $29.8B in 2025 [19](${TRACKER}).`);
    expect(out.removedTexts).toEqual(["It hit $31B in 2026."]);
  });
});
