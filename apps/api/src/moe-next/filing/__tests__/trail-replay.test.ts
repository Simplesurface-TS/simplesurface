/**
 * #97 — the staging thread replayed end to end (trail-fixture.ts), scripted model, no paid call:
 *
 *   answer A (contents, cited) → answer B (the same, typed again with no citations, part 1 empty, part 8 off the plan)
 *   → auto-filing of B → "Add to report" on A.
 *
 * After the fix: parts 1..8 in order, part 1 there and empty and named in the line, parts 2–7 carry A's sources
 * (carry-over), the filed line shows beside the off-plan question, figures are checked against what Moe stored for
 * their source ("$2.5M" qualified, "over €430K" kept, 60% / 25% / 15–30% pass on the page text), and the forced
 * filing of A says "repeats part 3" instead of duplicating in silence.
 */
import { describe, expect, it } from "vitest";
import { documentMap } from "@simplesurface/simpledoc";
import { buildMaterial } from "../../update/material.js";
import { runFiling } from "../engine.js";
import { DOC, model, yReport } from "./helpers.js";
import {
  B_PARTS,
  TRAIL_REPORT,
  TRAIL_SOURCES,
  TRAIL_THREAD,
  trailWriter,
} from "./trail-fixture.js";

const headings = (md: string) =>
  [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1]!.trim()).filter((h) => h !== "Sources");

/** The body of a part as written (its heading to the next heading). */
const partText = (md: string, title: string) => {
  const at = md.indexOf(`## ${title}`);
  const next = md.indexOf("\n## ", at + 3);
  return md.slice(at, next < 0 ? undefined : next);
};

async function replay() {
  const r = yReport(TRAIL_REPORT);
  const loadedB = await r.port.load(DOC);
  if (!loadedB.ok) throw new Error("load");
  // 1. Auto-filing of answer B (answer A was covered earlier and filed nothing).
  const b = await runFiling({
    filingId: "fil-b",
    threadId: "t",
    documentId: DOC,
    docTitle: loadedB.map.title,
    doc: { json: loadedB.json, map: loadedB.map, analystEdited: [] },
    material: buildMaterial({
      messages: TRAIL_THREAD,
      sources: TRAIL_SOURCES,
      documentId: DOC,
      sinceSeq: 2,
      noReuse: true,
    }),
    answerAt: null,
    force: false,
    offerOffPlan: true,
    createdReport: false,
    call: model({
      planner: {
        changes: B_PARTS.map((title) => ({
          kind: "add_section",
          afterSid: null,
          title,
          level: 2,
          label: `Add ${title}`,
          uses: ["A1"],
        })),
        offPlan: {
          topic: "Market entry implications",
          title: "Implications for market entry",
          uses: [],
        },
      },
      writer: trailWriter,
    }),
    port: r.port,
  });
  const afterB = r.md();

  // 2. "Add to report" on answer A: the planner makes part 8 from the whole answer.
  const loadedA = await r.port.load(DOC);
  if (!loadedA.ok) throw new Error("load");
  const forcedCall = model({
    planner: {
      changes: [
        {
          kind: "add_section",
          afterSid: null,
          title: "8. Implications for market entry",
          level: 2,
          label: "Add implications",
          uses: ["A1"],
        },
      ],
      offPlan: null,
    },
    // A writer that restates the market size anyway: code never strips it, the line says so.
    writer: () => ({
      markdown:
        "The market reached $7.43B in 2025 [2], growing 9.8% a year [2]. Entry should start with public buyers.",
      conflicts: [],
    }),
  });
  const a = await runFiling({
    filingId: "fil-a",
    threadId: "t",
    documentId: DOC,
    docTitle: loadedA.map.title,
    doc: { json: loadedA.json, map: loadedA.map, analystEdited: [] },
    material: buildMaterial({
      messages: TRAIL_THREAD,
      sources: TRAIL_SOURCES,
      documentId: DOC,
      onlySeqs: new Set([2]),
    }),
    answerAt: null,
    force: true,
    offerOffPlan: false,
    createdReport: false,
    call: forcedCall,
    port: r.port,
  });
  return { r, b: b.stored.filing, a: a.stored.filing, afterB, forcedCall };
}

describe("#97 replay — the staging thread", () => {
  it("files B as parts 1–7 in order, part 1 empty and named, with the line beside the off-plan question", async () => {
    const { b, afterB } = await replay();
    expect(headings(afterB)).toEqual([
      "1. Executive summary",
      "2. Market definition",
      "3. Market size",
      "4. How buyers buy",
      "5. Competitors",
      "6. Public buyers",
      "7. Pricing",
    ]);
    expect(b.entries.find((e) => e.where === "1. Executive summary")?.empty).toBe(true);
    expect(b.entries).toHaveLength(7);
    expect(b.offPlan?.text).toContain("Market entry implications");
  });

  it("parts 2–7 carry answer A's sources although B cited nothing", async () => {
    const { afterB, b } = await replay();
    const sources = afterB.slice(afterB.indexOf("## Sources"));
    for (const title of [
      "Market size 2025",
      "Buyer survey 2025",
      "Tacto case study",
      "Harris County award",
    ])
      expect(sources).toContain(title);
    expect(partText(afterB, "3. Market size")).toMatch(
      /\$7\.43B in 2025, growing 9\.8% a year \[\[\d+\]\]/
    );
    expect(partText(afterB, "6. Public buyers")).toMatch(/\[\[\d+\]\]/);
    // Nothing is marked "no source": every figure found its trail.
    expect(afterB).not.toContain("(no source)");
    expect(b.addedSourceNs?.length).toBeGreaterThanOrEqual(4);
  });

  it("checks each figure against the stored text of its source", async () => {
    const { afterB } = await replay();
    // "$2.5m+" on the page: the qualifier goes back.
    expect(partText(afterB, "6. Public buyers")).toContain("$2.5M+ contract");
    // "over €430,000" on the page: "over" is kept.
    expect(partText(afterB, "5. Competitors")).toContain("Tacto clients over €430K in savings");
    // In the page text (not in the excerpt): >60%, 25%, 15–30% pass.
    const buyers = partText(afterB, "4. How buyers buy");
    expect(buyers).toContain(">60% of mid-market manufacturers");
    expect(buyers).toContain("25% in 2022");
    expect(partText(afterB, "7. Pricing")).toContain("15–30% of the savings");
    expect(afterB).not.toContain("to check");
  });

  it("the forced filing of A is told what the report already has and says it repeats part 3", async () => {
    const { r, a, forcedCall } = await replay();
    const writerUser = String(
      forcedCall.calls.find((c) => String(c.messages[0]?.content).includes("You write"))
        ?.messages[1]?.content
    );
    expect(writerUser).toContain("ALREADY IN THE REPORT");
    expect(writerUser).toMatch(/\$7\.43B: "3\. Market size"/);
    // A part is named by its title, never pointed to by a number.
    expect(writerUser).not.toMatch(/as part \d/);
    expect(a.entries).toEqual([
      expect.objectContaining({ where: "8. Implications for market entry", repeats: "part 3" }),
    ]);
    // Part 8 lands after part 7; nothing was stripped.
    const md = r.md();
    expect(headings(md)[7]).toBe("8. Implications for market entry");
    expect(partText(md, "8. Implications for market entry")).toContain("$7.43B");
    // Each part has a headline from its first sentence.
    const map = documentMap(r.json());
    expect(map.sections.find((s) => s.title === "8. Implications for market entry")?.headline).toBe(
      "The market reached $7.43B in 2025, growing 9.8% a year"
    );
  });
});
