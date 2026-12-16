/**
 * What Moe reads about a made simplesheet's sourcing (sheets/sourcing.ts; walk 18 Nov: Moe said figures were "cited in
 * my answer above" and called an EHPA figure sourced that the file labels Moe's assumption). The job's record keeps,
 * per figure, what the file handed over labels Source and Moe's assumption, and Moe's briefing names them with the
 * Bench's line on how to speak of them. No paid call, no box.
 */
import { describe, expect, it } from "vitest";
import { inputProvenanceOf } from "../../file-maker/simplesheet.js";
import { briefingLine, outcomeOf } from "../../file-maker/outcome.js";
import type { BoxRun, MakeFileResult } from "../../file-maker/types.js";
import { provenanceOf, provenanceText } from "../sourcing.js";
import { briefingAtLevels, type BriefingInput } from "../../moe-next/briefing.js";
import { fileJobLine } from "../../routes/moe/briefing.js";
import { FIXED_INPUTS, WALK_SOURCES, walkFixture } from "./fixtures/walk.js";

/** The fixed walk model as a round leaves it, with inputs.json as code reconciled it: mixed Source and assumption. */
function round(): BoxRun {
  const inputs = FIXED_INPUTS.map((d) =>
    d.cell === "'Inputs'!B6" ? { ...d, where: "No source found" } : d
  );
  return {
    exit: 0,
    timedOut: false,
    seconds: 1,
    stdout: "",
    stderr: "",
    files: [
      { name: "model.xlsx", bytes: Buffer.from(walkFixture("fixed-model.xlsx")) },
      { name: "inputs.json", bytes: Buffer.from(JSON.stringify(inputs)) },
    ],
    checks: { type: "xlsx", file: "model.xlsx", problems: [], details: {} },
  };
}

describe("a made simplesheet's sourcing, per figure", () => {
  it("keeps the counts and the figures labelled Source and Moe's assumption, with why (the switch aside)", () => {
    const p = inputProvenanceOf(round())!;
    expect(p.counts).toEqual({ source: 2, analyst: 0, assumption: 8 });
    expect(p.sourced).toEqual([
      { cell: "Inputs!B3", label: "Market size 2024", source: WALK_SOURCES[0]!.title },
      { cell: "Inputs!C6", label: "Price per unit, base", source: WALK_SOURCES[1]!.title },
    ]);
    expect(p.assumptions).toHaveLength(8);
    expect(p.assumptions).toContainEqual({
      cell: "Inputs!B6",
      label: "Price per unit, low",
      why: "No source found",
    });
    expect(p.assumptions).toContainEqual({
      cell: "Inputs!C4",
      label: "Annual market growth, base",
      why: "",
    });
    expect(p.assumptions.some((a) => a.label === "Scenario")).toBe(false);
  });

  it("goes on the job's record, and Moe's briefing names each figure as the file labels it", () => {
    const p = inputProvenanceOf(round())!;
    const made: MakeFileResult = {
      outcome: "clean",
      file: { name: "model.xlsx", bytes: Buffer.from(""), mime: "x" },
      problemsLeft: [],
      untraced: [],
      details: {},
      summary: "",
      rounds: [],
      spentUsd: 0.2,
      trace: [],
      stopNote: null,
      inputs: p.counts,
      provenance: p,
    };
    const o = outcomeOf(made, { answers: [1], notes: [] });
    expect(o.provenance).toEqual(p);
    const line = briefingLine(o);
    expect(line).toContain(
      "The file labels its 10 inputs: 2 Source, 0 the analyst's, 8 Moe's assumption."
    );
    expect(line).toContain(
      `Source: Market size 2024 (Inputs!B3, ${WALK_SOURCES[0]!.title}); Price per unit, base (Inputs!C6, ${WALK_SOURCES[1]!.title}).`
    );
    expect(line).toContain("Price per unit, low (Inputs!B6): No source found");
    // An assumption the record gives no reason for: the Bench's default reason.
    expect(line).toContain("Annual market growth, base (Inputs!C4): no cited fact holds it");
    // The Bench's line on how to speak of it (prompt:simplesheet.SOURCING).
    expect(line).toContain("Say where these figures come from only as labelled here");
    // The counts are said once: not the older counts line as well.
    expect(line).not.toContain("Inputs: 2 from the sources");
  });

  it("names a few of a long list and counts the rest; says nothing for a file with no inputs", () => {
    const many = provenanceOf(
      Array.from({ length: 12 }, (_, i) => ({
        sheet: "Inputs",
        cell: `B${i + 2}`,
        label: `Input ${i + 1}`,
        basis: "assumption" as const,
      }))
    );
    expect(provenanceText(many)).toContain(
      "Input 8 (Inputs!B9): no cited fact holds it; and 4 more."
    );
    expect(provenanceText(many)).not.toContain("Input 9 ");
    expect(provenanceText(provenanceOf([]))).toBe("");
  });
});

describe("the chat briefing's FILES MADE line keeps the sourcing whole, at every level (review: the line's cut)", () => {
  const JOB = "00000000-0000-4000-8000-000000000030";
  const p = inputProvenanceOf(round())!;
  // A made file whose own line runs past every level's cut: what it leaves out, figures with no source, problems.
  const outcome = outcomeOf(
    {
      outcome: "problems-left",
      file: { name: "model.xlsx", bytes: Buffer.from(""), mime: "x" },
      problemsLeft: ["Model!F9 is far from the year before it. Check it."],
      untraced: Array.from({ length: 6 }, (_, i) => ({
        where: `Model!C${i + 2}`,
        label: `A long figure label for row ${i + 2} of the model`,
        value: 1000 + i,
      })),
      leftOut: Array.from({ length: 6 }, (_, i) => ({
        what: `An item the material does not give, number ${i + 1}`,
        why: "not in the sources",
      })),
      details: {},
      summary: "",
      rounds: [],
      spentUsd: 0.2,
      trace: [],
      stopNote: null,
      inputs: p.counts,
      provenance: p,
    },
    { answers: [1], notes: [] }
  );
  const job = fileJobLine({
    id: JOB,
    format: "xlsx",
    status: "done",
    detail: { title: "Heat pump model", result: outcome, answers: { sheet: "simplesheet" } },
    resultDocumentId: "00000000-0000-4000-8000-000000000041",
  });
  const input: BriefingInput = {
    files: [],
    report: null,
    lastAddedTo: null,
    lastFiledAt: null,
    attention: null,
    canvas: { open: false, blockCount: 0, titles: [] },
    thread: { exploring: false, answers: 2, nudges: [], questionPending: null },
    filesMade: [job],
  };
  const [l1, l2, l3] = briefingAtLevels(input).map(
    (t) => t.split("\n").find((x) => x.includes(`job://${JOB}`))!
  );
  const COUNTS = "The file labels its 10 inputs: 2 Source, 0 the analyst's, 8 Moe's assumption.";
  const RULE =
    "Say where these figures come from only as labelled here: Moe's assumption is yours, never sourced or cited above.";

  it("the job's own line runs past every level's cut, and the sourcing is said apart from it", () => {
    expect(job.line.length).toBeGreaterThan(700);
    expect(job.line).not.toContain("The file labels");
    expect(job.line).not.toContain("Inputs: 2 from the sources");
    expect(job.sourcing).toEqual(p);
  });

  it("level 1: the counts and how to speak of them whole, then 6 figures of each list", () => {
    expect(l1).toContain(`${COUNTS} ${RULE}`);
    expect(l1).toContain(
      `Source: Market size 2024 (Inputs!B3, ${WALK_SOURCES[0]!.title}); Price per unit, base (Inputs!C6, ${WALK_SOURCES[1]!.title}).`
    );
    expect(l1).toContain("Our share, high (Inputs!D5): no cited fact holds it; and 2 more.");
    expect(l1).not.toContain("Inputs!B6");
    expect(l1).toContain(`Each figure's label: read job://${JOB}.`);
  });

  it("level 2: the same whole, 3 figures of each list", () => {
    expect(l2).toContain(`${COUNTS} ${RULE}`);
    expect(l2).toContain("Source: Market size 2024 (Inputs!B3");
    expect(l2).toContain("Price per unit, base (Inputs!C6");
    expect(l2).toContain("; and 5 more.");
    expect(l2).toContain(`Each figure's label: read job://${JOB}.`);
  });

  it("level 3: the counts and how to speak of them whole, and where to read each figure's label; short", () => {
    expect(l3).toContain(`${COUNTS} ${RULE} Each figure's label: read job://${JOB}.`);
    expect(l3).not.toContain("Market size 2024");
    expect(l3.slice(l3.indexOf(COUNTS)).length).toBeLessThan(300);
  });

  it("read job://… still gives the whole record, the sourcing with it", () => {
    expect(briefingLine(outcome)).toContain(COUNTS);
  });
});
