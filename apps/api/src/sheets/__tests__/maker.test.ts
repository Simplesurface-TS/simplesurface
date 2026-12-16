/**
 * "Build a working model" as a simplesheet, through the maker loop with no paid call: the walk's model goes into the
 * first round, the checks send its defects back as a fix round, the fixed model passes, the model reads its computed
 * values beside its inputs once, and the file handed over carries the Sources sheet with a live link per input. With the
 * switch off (no `sheet` on the input) the loop is today's: no rules, no checks, the formulas-only review.
 * The engine runs for real (IronCalc), standing in for the box's run of it.
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { computeValues, readCells } from "@simplesurface/sheets-engine";
import type { CallOpts, CallResult, Msg } from "../../moe-next/llm.js";
import { makeFile } from "../../file-maker/loop.js";
import type { BoxDriver, BoxRun, MakerSource } from "../../file-maker/types.js";
import { FIXED_INPUTS, WALK_ASK, WALK_INPUTS, WALK_SOURCES, walkFixture } from "./fixtures/walk.js";
import { citedFacts } from "../provenance.js";

const wire = (name: string, bytes: Uint8Array | Buffer) => ({
  name,
  base64: Buffer.from(bytes).toString("base64"),
});
const json = (name: string, v: unknown) => wire(name, Buffer.from(JSON.stringify(v)));

const SOURCES: MakerSource[] = WALK_SOURCES.map((s, i) => ({
  n: i + 1,
  title: s.title,
  url: `https://example.com/${i}`,
  text: s.text,
}));

/** A box that hands back the walk's model on the first round and the fixed one after, as the real drivers do. */
function boxOf(rounds: { book: string; inputs: unknown }[], seen: Msg[][] = []) {
  let i = 0;
  const box: BoxDriver = {
    kind: "fake",
    async open() {
      return {
        describeInputs: async () => ({}),
        async run(round) {
          const r = rounds[Math.min(i++, rounds.length - 1)]!;
          const files = [
            wire("Model.xlsx", walkFixture(r.book)),
            json("stated_totals.json", []),
            json("inputs.json", r.inputs),
          ];
          const finished = round.finish ? round.finish(files) : { files, problems: [] };
          const checked = Buffer.from(finished.files[0]!.base64, "base64");
          const c = await computeValues(checked);
          if (!c.ok) throw new Error(c.why);
          const run: BoxRun = {
            exit: 0,
            timedOut: false,
            seconds: 1,
            stdout: "Built the model.",
            stderr: "",
            files: finished.files.map((f) => ({
              name: f.name,
              bytes: Buffer.from(f.base64, "base64"),
            })),
            checks: {
              type: "xlsx",
              file: "Model.xlsx",
              problems: finished.problems,
              details: {
                engine: {
                  ok: true,
                  values: c.values,
                  formulas: c.formulas,
                  mismatches: { cells: [], more: false },
                },
                formula_map: [
                  { sheet: "Model", cell: "B6", label: "2029", formula: "=B5*(1+C6)" },
                  { sheet: "Model", cell: "F6", label: "2029", formula: "=B6*D6*E6" },
                ],
              },
            },
          };
          return run;
        },
        async close() {},
      };
    },
  };
  const chat = async (o: CallOpts): Promise<CallResult> => {
    seen.push([...o.messages]);
    const last = String(o.messages.at(-1)?.content ?? "");
    return {
      message: {
        role: "assistant",
        content: last.startsWith("The checks pass")
          ? "CONFIRMED"
          : "```python\nprint('model')\n```",
      },
      finish: "stop",
      host: "together",
      model: o.model,
      ms: 1,
      inTok: 100,
      cachedTok: 0,
      outTok: 100,
      thinkTok: 0,
      usd: 0.001,
    };
  };
  return { box, chat };
}

const sheetNames = (bytes: Uint8Array) =>
  [...strFromU8(unzipSync(bytes)["xl/workbook.xml"]!).matchAll(/<sheet\b[^>]*name="([^"]+)"/g)].map(
    (m) => m[1]
  );

describe("a simplesheet through the maker loop", () => {
  it("sends the walk's defects back, keeps the fixed model, reviews its values and hands it over with Sources", async () => {
    const seen: Msg[][] = [];
    const { box, chat } = boxOf(
      [
        { book: "walk-model.xlsx", inputs: WALK_INPUTS },
        { book: "fixed-model.xlsx", inputs: FIXED_INPUTS },
      ],
      seen
    );
    const result = await makeFile(
      {
        format: "xlsx",
        request: WALK_ASK,
        answer: "Sales fell to 2.31 million units in 2024 [1].",
        sources: SOURCES,
        sheet: { said: WALK_ASK, request: WALK_ASK, sources: SOURCES },
      },
      { box, chat }
    );
    // The rules are in the system prompt.
    expect(String(seen[0]![0]!.content)).toContain("This workbook is a simplesheet");
    // Round 2 is asked with the walk's defects, in the Bench's words.
    const fix = String(seen[1]!.at(-1)!.content);
    expect(fix).toContain(
      "'Revenue Model'!F3 (=B3*C3*D3) multiplies or divides by B3, which holds the year 2025"
    );
    expect(fix).toContain(
      "Inputs!B3 (Annual market growth - Low, -0.05) is declared the analyst's"
    );
    expect(fix).toContain("Inputs!B10 and Inputs!B14 are the same input");
    expect(fix).toContain('Facts!E3 holds "####"');
    expect(fix).toContain("The ask names scenarios, but no input cell picks the scenario");
    // The out-of-scale warning is a question, asked once.
    expect(fix).toContain("Questions, not errors");
    expect(fix).toContain("we ask about any change of more than 10 times");
    // The values review: the inputs and the computed lines with their values.
    const review = String(seen[2]!.at(-1)!.content);
    // The base price is one scenario's value the chat never cites: Moe's assumption, whatever the maker quoted (walk 18
    // Nov r3, rule 3). Cited, it is a source (the next describe).
    expect(review).toContain("Inputs!C6 | Price per unit, base | 7,374 | Moe's assumption");
    expect(review).toContain("Inputs!B4 | Annual market growth, low | -0.05 | Moe's assumption");
    expect(review).toMatch(/Model!F6 \| 2029 \| =B6\*D6\*E6 \| 217\.4/);
    expect(seen).toHaveLength(3);
    // Handed over: the fixed model, its Sources sheet with a live link per input, its values stamped.
    expect(result.outcome).toBe("clean");
    const bytes = result.file!.bytes;
    expect(sheetNames(bytes)).toEqual(["Facts", "Inputs", "Model", "Ties", "Sources"]);
    const sources = readCells(bytes).sheets.find((s) => s.name === "Sources")!;
    expect(sources.cells.get("D11")).toMatchObject({ f: "'Inputs'!C6", v: 7374 });
    expect(sources.cells.get("B11")?.v).toBe("Moe's assumption");
    // The scenario switch is the analyst's to set: neither a source nor Moe's assumption (18 Nov re-walk).
    expect(sources.cells.get("B2")?.v).toBe("Your scenario switch");
    expect(sources.cells.get("B3")?.v).toBe("Source");
    expect(sources.cells.get("B4")?.v).toBe("Moe's assumption");
    expect(sources.cells.get("F11")?.v).toBe("No source found");
  });

  it("asks for inputs.json when the model wrote none", async () => {
    const seen: Msg[][] = [];
    const { box, chat } = boxOf(
      [
        { book: "fixed-model.xlsx", inputs: null },
        { book: "fixed-model.xlsx", inputs: FIXED_INPUTS },
      ],
      seen
    );
    await makeFile(
      {
        format: "xlsx",
        request: WALK_ASK,
        sources: SOURCES,
        sheet: { said: WALK_ASK, request: WALK_ASK, sources: SOURCES },
      },
      { box, chat }
    );
    expect(String(seen[1]!.at(-1)!.content)).toContain("There is no /work/out/inputs.json");
  });
});

describe("walk 18 Nov: the chat's cited figures reach the workbook as sources", () => {
  it("an input the model called its assumption, whose value the chat cites, is a source with its link and words", async () => {
    const seen: Msg[][] = [];
    // The walk's mistake: the cited figures declared Moe's assumptions, with no source.
    const asAssumptions = FIXED_INPUTS.map((d) =>
      d.cell === "'Inputs'!B3" || d.cell === "'Inputs'!C6"
        ? { cell: d.cell, label: d.label, basis: "assumption" }
        : d
    );
    const { box, chat } = boxOf([{ book: "fixed-model.xlsx", inputs: asAssumptions }], seen);
    const answer =
      "Sales fell to 2.31 million units in 2024 [1]. The residential prime cost averaged €7,374 per unit [2].";
    const result = await makeFile(
      {
        format: "xlsx",
        request: WALK_ASK,
        answer,
        sources: SOURCES,
        sheet: {
          said: WALK_ASK,
          request: WALK_ASK,
          sources: SOURCES,
          facts: citedFacts({ answer, sources: SOURCES }),
        },
      },
      { box, chat }
    );
    expect(result.outcome).toBe("clean");
    const book = readCells(result.file!.bytes);
    const sources = book.sheets.find((s) => s.name === "Sources")!;
    const rowOf = (f: string) =>
      [...sources.cells].find(([, c]) => c.f === f)![0].replace(/^D/, "");
    const c6 = rowOf("'Inputs'!C6");
    expect(sources.cells.get(`B${c6}`)?.v).toBe("Source");
    expect(sources.cells.get(`E${c6}`)?.v).toBe(SOURCES[1]!.title);
    expect(sources.cells.get(`H${c6}`)?.v).toBe(SOURCES[1]!.url);
    expect(String(sources.cells.get(`G${c6}`)?.v)).toContain("€7,374 per unit");
    const b3 = rowOf("'Inputs'!B3");
    expect(sources.cells.get(`H${b3}`)?.v).toBe(SOURCES[0]!.url);
    // The values review reads them as sources; the card's counts are the reconciled ones.
    const review = String(seen.at(-1)!.at(-1)!.content);
    expect(review).toContain("Inputs!C6 | Price per unit, base | 7,374 | Source");
    expect(result.inputs).toEqual({ source: 2, analyst: 0, assumption: 8 });
    // The Inputs sheet says whose each figure is, live, after its last column.
    const inputs = book.sheets.find((s) => s.name === "Inputs")!;
    const said = [...inputs.cells.values()].map((c) => String(c.v ?? ""));
    expect(said).toContain(`Source: ${SOURCES[0]!.title}`);
  });
});

describe("the switch off: today's maker, exactly", () => {
  it("adds no rules, runs no simplesheet check, lists the sources plainly and reviews the formulas alone", async () => {
    const seen: Msg[][] = [];
    const { box, chat } = boxOf([{ book: "walk-model.xlsx", inputs: WALK_INPUTS }], seen);
    const result = await makeFile(
      { format: "xlsx", request: WALK_ASK, sources: SOURCES },
      { box, chat }
    );
    expect(String(seen[0]![0]!.content)).not.toContain("simplesheet");
    // The walk's model passes today's (fake) checks in one round: the review asks about formulas, not values.
    expect(seen).toHaveLength(2);
    expect(String(seen[1]!.at(-1)!.content)).toContain(
      "The formulas (sheet!cell | row label | formula)"
    );
    // No simplesheet Sources sheet (no input rows, no live links): the sources the chat read, listed by code (sheets.ts
    // finishSources), because the walk's build wrote none.
    const sources = readCells(result.file!.bytes).sheets.find((s) => s.name === "Sources")!;
    expect(sources.cells.get("A1")?.v).toBe("Id");
    expect(sources.cells.get("B1")?.v).toBe("Source");
    expect(sources.cells.get("B2")?.v).toBe(SOURCES[0]!.title);
    expect([...sources.cells.values()].some((c) => c.f)).toBe(false);
  });
});
