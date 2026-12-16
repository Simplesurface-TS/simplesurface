/**
 * The planner never gets the raw document map: on a 200-page report the map's per-section figure lists alone are
 * ~100k tokens. It gets one compact line per section, bounded whatever the document's size.
 */
import { describe, expect, it } from "vitest";
import type { DocMap, DocMapSection } from "@simplesurface/simpledoc";
import { plannerSystem, mapText, plannerUserMessage, writerSystem } from "../prompts.js";
import { characterBrief } from "../../chat-kit.js";
import type { Material } from "../material.js";

/** A worst-case section: long title, 40 figures, three tables, many citations. */
function section(i: number, level: number): DocMapSection {
  return {
    sid: `s${String(i).padStart(9, "0")}`,
    number: String(i),
    level,
    title: `Section ${i}: a deliberately long heading about regional markets, pricing and supply ${"x".repeat(40)}`,
    headline: null,
    words: 700,
    hash: "h".repeat(14),
    tables: Array.from({ length: 3 }, (_, t) => ({
      tid: `t${i}-${t}`,
      caption: "Revenue by region and segment, 2021 to 2025, in US dollars",
      columns: ["Region", "Segment", "2021", "2022", "2023", "2024", "2025"],
      rowCount: 12,
    })),
    charts: [{ cid: `c${i}`, tableId: `t${i}-0`, title: "Revenue" }],
    citations: Array.from({ length: 12 }, (_, k) => k + 1),
    figures: Array.from({ length: 40 }, (_, f) => ({
      text: `$${i}.${f}B`,
      sentence: `The segment was worth $${i}.${f}B in 2024 according to several industry sources [3].`,
      citations: [3],
    })),
  };
}

const mapOf = (n: number, levelOf = (i: number) => (i % 4 === 0 ? 2 : 3)): DocMap => ({
  title: "Generated report",
  sections: Array.from({ length: n }, (_, i) => section(i + 1, levelOf(i))),
  sources: Array.from({ length: 150 }, (_, k) => ({
    n: k + 1,
    title: `Source ${k + 1}`,
    url: `https://example.com/${k + 1}`,
  })),
  preambleWords: 80,
});

const material: Material = {
  answers: [
    {
      id: "A1",
      seq: 2,
      question: "What changed in 2025?",
      markdown: "The market reached $18.2B in 2025 [1].",
      sourceNs: [1],
      parts: [],
    },
  ],
  sources: [{ localN: 1, title: "IEA", url: "https://iea.org/x" }],
  throughSeq: 2,
  reused: false,
  figureText: "",
};

describe("planner input size", () => {
  it("a 120-section map gives a planner prompt under 20k characters, one line per section", () => {
    const map = mapOf(120);
    const user = plannerUserMessage({ map, analystEdited: new Set(), instructions: "", material });
    // The map and the material stay small; the system prompt carries the character brief besides.
    expect(user.length).toBeLessThan(18_000);
    expect(plannerSystem("update").length + user.length).toBeLessThan(22_500);
    const text = mapText(map, new Set());
    expect(text.split("\n")).toHaveLength(2 + 120);
    // A few figures as a hint — never the section's whole list or its sentences.
    expect(text).toContain("figures: $1.0B, $1.1B, $1.2B");
    expect(text).not.toContain("$1.3B");
    expect(text).not.toContain("according to several industry sources");
  });

  it("stays bounded on a huge document: detail drops first, then deep subsections", () => {
    const big = mapText(mapOf(2_000), new Set(["s000000006"]));
    expect(big.length).toBeLessThanOrEqual(40_100);
    expect(big).toMatch(/\(\d+ more sections not listed\)$/);
    expect(big.match(/### /g)).toHaveLength(1); // level-3 sections went first…
    expect(big).toContain("s000000006 | 6 | ### "); // …except an edited one
    expect(big).not.toContain("figures:");
  });

  it("a long newest answer is clipped for the planner (the writers still read it whole)", () => {
    const long: Material = {
      ...material,
      answers: [{ ...material.answers[0]!, markdown: "word ".repeat(10_000) }],
    };
    const msg = plannerUserMessage({
      map: mapOf(5),
      analystEdited: new Set(),
      instructions: "",
      material: long,
    });
    expect(msg.length).toBeLessThan(20_000);
    expect(msg).toContain("the rest of this answer is left out here");
  });
});

describe("writer prompts", () => {
  it("every writer loads the one character brief, and carries no word list", () => {
    for (const kind of [
      "replace_section",
      "append_to_section",
      "add_section",
      "new_document",
    ] as const) {
      const system = writerSystem(kind, "# Writing standard");
      expect(system.startsWith(characterBrief("makers"))).toBe(true);
      expect(system).not.toMatch(/Never use the words|hallucination|defensible|say slides/);
    }
  });

  it("both planners load the character once, ahead of the task", () => {
    for (const system of [plannerSystem("update"), plannerSystem("filing")]) {
      expect(system.startsWith(characterBrief("makers"))).toBe(true);
      expect(system.split("You are Moe, a seasoned research analyst").length - 1).toBe(1);
    }
  });

  it("carries the writing standard it is given, before the reply's shape", () => {
    const system = writerSystem("append_to_section", "# Writing standard\n\nThe figure first.");
    const at = system.indexOf("# Writing standard\n\nThe figure first.");
    expect(at).toBeGreaterThan(0);
    expect(system.indexOf("Return JSON only")).toBeGreaterThan(at);
  });
});
