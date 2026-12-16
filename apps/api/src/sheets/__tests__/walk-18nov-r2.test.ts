/**
 * The 18 Nov re-walk of simplesheets (after #1168 and #1165), with no paid call. The engine runs for real (IronCalc).
 *
 *   1. The revenue model came out without revenue: the maker found no source for the price (€7,374) and dropped it with
 *      every revenue row, and the job was "clean" with 7 items left out. Now an input no source holds is kept as Moe's
 *      assumption ("No source found") with the formulas on it; what is still left out is asked about, the job is never
 *      clean, and the card's line names it.
 *   3. Moe's own earlier workbook was read as a source: its €7,374 came back "sourced", and the card's list of Moe's
 *      assumptions lost €7,000 and €8,000. A file Moe made is never a source.
 */
import { describe, expect, it } from "vitest";
import { computeValues, readCells } from "@simplesurface/sheets-engine";
import type { CallOpts, CallResult, Msg } from "../../moe-next/llm.js";
import { makeFile } from "../../file-maker/loop.js";
import { leftOutLine, outcomeOf, resultLine } from "../../file-maker/outcome.js";
import { distinctName, documentIdOf, isMoeMade } from "../../file-maker/moe-made.js";
import type { BoxDriver, BoxRun, MakerSource } from "../../file-maker/types.js";
import { moesAssumptionNote, offerArgs } from "../../moe-next/asks.js";
import { citedFacts, reconcileInputs } from "../provenance.js";
import { FIXED_INPUTS, WALK_ASK, WALK_SOURCES, walkFixture } from "./fixtures/walk.js";

const wire = (name: string, bytes: Uint8Array | Buffer) => ({
  name,
  base64: Buffer.from(bytes).toString("base64"),
});
const json = (name: string, v: unknown) => wire(name, Buffer.from(JSON.stringify(v)));

/** EHPA only: no source the chat read holds the €7,374 price (the re-walk's case). */
const EHPA: MakerSource = {
  n: 1,
  title: WALK_SOURCES[0]!.title,
  url: "https://www.ehpa.org/press",
  text: WALK_SOURCES[0]!.text,
};
const MOE_FILE_ID = "5588a48e-23cd-4823-a069-10f75875d1fe";
/** Moe's earlier workbook of the same name, read by the chat (17 Nov): it holds the price inputs. */
const EARLIER: MakerSource = {
  n: 4,
  title: "European heat pump manufacturer revenue model 2025-2029.xlsx",
  url: `document://${MOE_FILE_ID}`,
  text: "Inputs\nPrice per unit | Low 7,000 | Base 7,374 | High 8,000 | EUR",
  moeMade: true,
};

/** A box that hands back the fixed model with these declarations (and left_out.json, when given) every round. */
function boxOf(inputs: unknown, leftOut: unknown[] | null, seen: Msg[][]) {
  const box: BoxDriver = {
    kind: "fake",
    async open() {
      return {
        describeInputs: async () => ({}),
        async run(round) {
          const files = [
            wire("Model.xlsx", walkFixture("fixed-model.xlsx")),
            json("stated_totals.json", []),
            json("inputs.json", inputs),
            ...(leftOut ? [json("left_out.json", leftOut)] : []),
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
                formula_map: [{ sheet: "Model", cell: "F6", label: "2029", formula: "=B6*D6*E6" }],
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

const sourceRow = (bytes: Uint8Array, cell: string) => {
  const src = readCells(bytes).sheets.find((s) => s.name === "Sources")!;
  const at = [...src.cells].find(([, c]) => c.f === `'Inputs'!${cell}`)![0].replace(/^D/, "");
  return {
    kind: src.cells.get(`B${at}`)?.v,
    where: src.cells.get(`F${at}`)?.v,
    quote: src.cells.get(`G${at}`)?.v,
  };
};

describe("defect 1: an unsourced price is kept as Moe's assumption, and revenue is built on it", () => {
  it("a price declared from a source no source holds stays an input, marked, with revenue on it", async () => {
    const seen: Msg[][] = [];
    // The model declares the base price a source (as the request said), but nothing the chat read holds €7,374.
    const { box, chat } = boxOf(FIXED_INPUTS, null, seen);
    const asked = ["Price per unit: low €7,000, base €7,374, high €8,000"];
    const result = await makeFile(
      {
        format: "xlsx",
        request: WALK_ASK,
        sources: [EHPA],
        sheet: { said: WALK_ASK, request: WALK_ASK, sources: [EHPA], asked },
      },
      { box, chat }
    );
    expect(result.file).not.toBeNull();
    const bytes = result.file!.bytes;
    // Kept and marked: Moe's assumption, no source found; never dropped.
    expect(sourceRow(bytes, "C6")).toMatchObject({
      kind: "Moe's assumption",
      where: "No source found",
    });
    expect(sourceRow(bytes, "C6").quote).toBeUndefined();
    const book = readCells(bytes);
    expect(book.sheets.find((s) => s.name === "Inputs")!.cells.get("C6")?.v).toBe(7374);
    // Revenue is still built on it: 2.31m × 1.05^5 (base growth) × 1% × €7,374.
    const f6 = book.sheets.find((s) => s.name === "Model")!.cells.get("F6");
    expect(f6?.f).toBeTruthy();
    expect(Number(f6?.v)).toBeGreaterThan(0);
    // No round was asked to fix a quote: code marked it.
    expect(
      seen.flat().some((m) => /is declared from a source, but its quote/.test(String(m.content)))
    ).toBe(false);
    // The counts on the card follow: the market from EHPA, the rest Moe's.
    expect(result.inputs).toMatchObject({ source: 1, assumption: 9 });
    expect(result.outcome).toBe("clean");
  });

  it("asks once about a request figure no cell holds, and about anything left out", async () => {
    const seen: Msg[][] = [];
    const { box, chat } = boxOf(
      FIXED_INPUTS,
      [{ what: "Price per unit, premium €9,950", why: "not found in the sources" }],
      seen
    );
    const result = await makeFile(
      {
        format: "xlsx",
        request: WALK_ASK,
        sources: [EHPA],
        sheet: {
          said: WALK_ASK,
          request: WALK_ASK,
          sources: [EHPA],
          asked: ["Premium price per unit €9,950"],
        },
      },
      { box, chat }
    );
    const fix = String(seen[1]!.at(-1)!.content);
    expect(fix).toContain('The request gives €9,950 ("Premium price per unit €9,950")');
    expect(fix).toContain("left_out.json lists Price per unit, premium €9,950");
    expect(fix).toContain("rule S8");
    // The model kept leaving it out: the file is handed over, never "clean", and the line says what is left out.
    expect(result.outcome).toBe("problems-left");
    expect(result.leftOut).toEqual([
      { what: "Price per unit, premium €9,950", why: "not found in the sources" },
    ]);
    const outcome = outcomeOf(result, { answers: [1], notes: [] });
    expect(resultLine(outcome)).toContain(
      "Left out: Price per unit, premium €9,950, which nothing in the material gives."
    );
  });

  it("the left-out line counts and names every item, and is absent when nothing was left out", () => {
    const leftOut = [
      "Italy prime cost €7,374 (2019)",
      "Sweden €13,000 (2023)",
      "Price per unit Low €7,000",
      "Price per unit Base €7,374",
      "Price per unit High €8,000",
      "EU sales 2023 2.8m",
      "Revenue forecasts, 2025–2029",
    ].map((what) => ({ what, why: "" }));
    expect(leftOutLine({ leftOut })).toBe(
      "Left out, 7 items nothing in the material gives: Italy prime cost €7,374 (2019); Sweden €13,000 (2023); " +
        "Price per unit Low €7,000; Price per unit Base €7,374; Price per unit High €8,000; and 2 more."
    );
    expect(leftOutLine({ leftOut: [] })).toBeNull();
  });
});

describe("defect 3: a file Moe made earlier is never a source", () => {
  it("its figures are no cited fact, and a declaration naming it is Moe's assumption, carried over", () => {
    const answer = "The base price is €7,374 per unit [4].";
    expect(citedFacts({ answer, sources: [EHPA, EARLIER] })).toEqual([]);
    const book = readCells(walkFixture("fixed-model.xlsx"));
    const rec = reconcileInputs({
      book,
      inputs: [
        {
          sheet: "Inputs",
          cell: "C6",
          label: "Price per unit, base",
          basis: "source",
          source: EARLIER.title,
          where: "",
          quote: "Base 7,374",
          url: "",
          switch: false,
        },
      ],
      facts: [],
      said: WALK_ASK,
      sources: [EHPA, EARLIER],
      page: (n) => `page ${n}`,
    });
    expect(rec.inputs.find((d) => d.cell === "C6")).toMatchObject({
      basis: "assumption",
      source: "",
      quote: "",
      where: `Carried over from Moe's earlier file ${EARLIER.title}`,
    });
  });

  it("on the offer: a price only Moe's earlier file holds is Moe's, carried over, and listed with €7,000 and €8,000", () => {
    const stored = [
      { sourceId: "s-ehpa", title: EHPA.title, url: EHPA.url, text: EHPA.text },
      { sourceId: "s-old", title: EARLIER.title, url: EARLIER.url, text: EARLIER.text },
    ];
    const args = {
      format: "xlsx",
      what: WALK_ASK,
      assumptions: "Price per unit: low €7,000, base €7,374, high €8,000",
    };
    // Before: the earlier workbook counted as a source, and the price left the card.
    const before = offerArgs(args, WALK_ASK, null, stored, []);
    expect(before.moes).toEqual([]);
    // Now: Moe's, carried over from the earlier file, and on the card with its three figures.
    const out = offerArgs(args, WALK_ASK, null, stored, [], (url) =>
      isMoeMade(new Set([MOE_FILE_ID]), url)
    );
    expect(out.sourced).toEqual([]);
    const carried = ` (carried over from Moe's earlier file ${EARLIER.title})`;
    expect(out.moes).toEqual([
      `Price per unit: low €7,000${carried}`,
      `Price per unit: base €7,374${carried}`,
      `Price per unit: high €8,000${carried}`,
    ]);
    const note = moesAssumptionNote({ extra: { moesAssumptions: out.moes } });
    expect(note).toContain("€7,000");
    expect(note).toContain("€8,000");
  });

  it("reads a workspace address, and gives a new workbook a name no file has", () => {
    expect(documentIdOf(`document://${MOE_FILE_ID.toUpperCase()}`)).toBe(MOE_FILE_ID);
    expect(documentIdOf("https://www.ehpa.org/press")).toBeNull();
    const name = "European heat pump manufacturer revenue model 2025-2029.xlsx";
    expect(distinctName(name, ["Other.xlsx"])).toBe(name);
    expect(distinctName(name, [name.toUpperCase()])).toBe(
      "European heat pump manufacturer revenue model 2025-2029 (2).xlsx"
    );
    expect(
      distinctName(name, [name, "European heat pump manufacturer revenue model 2025-2029 (2).xlsx"])
    ).toBe("European heat pump manufacturer revenue model 2025-2029 (3).xlsx");
  });
});
