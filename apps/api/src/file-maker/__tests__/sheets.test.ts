/**
 * Simplesheets phase 0 (m3a, "Build a working model") end to end, with no paid call: the Ties sheet written by code
 * from the model's declared totals, the engine's values stamped into the workbook handed over, and Moe's reader reading
 * real values from it. The engine runs for real (packages/sheets-engine, IronCalc), standing in for the box's run of it.
 * The fixtures are built the way Moe's xlsx skill builds a model (packages/sheets-engine/src/__tests__/fixtures).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { computeValues, polishedSame, readCells } from "@simplesurface/sheets-engine";
import { EMPTY_SNAPSHOT, setSnapshot } from "../../moe-content/store.js";
import { readData } from "../../moe-next/readers/data.js";
import type { CallOpts, CallResult } from "../../moe-next/llm.js";
import { makeFile } from "../loop.js";
import {
  engineErrorProblems,
  finishSources,
  finishWorkbook,
  polishDelivered,
  stampDelivered,
} from "../sheets.js";
import type { BoxDriver, BoxRun } from "../types.js";

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../packages/sheets-engine/src/__tests__/fixtures"
);
const fixture = (name: string) => readFileSync(join(FIXTURES, name));
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** What the model declares for the fixture model (rule 10a0), with the cell where it computed the total. */
const DECLARED = [
  {
    what: "Base revenue FY2025",
    value: 1250000,
    unit: "USD",
    period: "FY2025",
    quote: "Revenue 1,250,000",
    input: "source-1.txt",
    cell: "'Model'!B11",
  },
];
const wire = (name: string, bytes: Buffer | Uint8Array) => ({
  name,
  base64: Buffer.from(bytes).toString("base64"),
});
const totals = (entries: unknown) =>
  wire("stated_totals.json", Buffer.from(JSON.stringify(entries)));

/** The box's check of one workbook, as engine.py reports it: the engine's values, no disagreement with LibreOffice. */
async function boxDetails(bytes: Uint8Array): Promise<Record<string, unknown>> {
  const c = await computeValues(bytes);
  if (!c.ok) throw new Error(c.why);
  return {
    ties: { rows: 1 },
    engine: {
      ok: true,
      values: c.values,
      formulas: c.formulas,
      ms: c.ms,
      normalised: c.normalised,
      mismatches: { cells: [], more: false },
    },
  };
}

const sheetXml = (bytes: Uint8Array, name: string) => {
  const parts = unzipSync(bytes);
  const wb = strFromU8(parts["xl/workbook.xml"]);
  const rels = strFromU8(parts["xl/_rels/workbook.xml.rels"]);
  const rid = new RegExp(`<sheet\\b[^>]*name="${name}"[^>]*r:id="([^"]+)"`).exec(wb)![1];
  const target =
    new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"`).exec(rels)?.[1] ??
    new RegExp(`Target="([^"]+)"[^>]*Id="${rid}"`).exec(rels)![1];
  return strFromU8(parts[`xl/${target.replace(/^\/?xl\//, "")}`]);
};

const read = async (bytes: Uint8Array) => {
  const r = await readData({ name: "model.xlsx", mimeType: XLSX, bytes });
  if (!r.ok) throw new Error(r.reason);
  return r;
};

afterEach(() => setSnapshot(EMPTY_SNAPSHOT));

describe("finishWorkbook: the Ties sheet written by code before the checks", () => {
  it("writes the Ties rows into the workbook the checks will read, from stated_totals.json", () => {
    const files = [wire("Model.xlsx", fixture("model-openpyxl.xlsx")), totals(DECLARED)];
    const out = finishWorkbook(files);
    expect(out.problems).toEqual([]);
    expect(out.files[1]).toBe(files[1]);
    const ties = sheetXml(Buffer.from(out.files[0].base64, "base64"), "Ties");
    expect(ties).toContain("<f>'Model'!B11</f>");
    expect(ties).toContain("Base revenue FY2025");
  });

  it("tells the model, in the Bench's words, about a total with no usable cell", () => {
    const out = finishWorkbook([
      wire("Model.xlsx", fixture("model-openpyxl.xlsx")),
      totals([
        { what: "Opex", value: 387500 },
        { what: "EBIT", value: 1, cell: "Nowhere!B2" },
      ]),
    ]);
    expect(out.problems.map((p) => p.check)).toEqual(["ties", "ties"]);
    expect(out.problems[0].message).toMatch(/^"Opex" in stated_totals.json has no "cell"/);
    expect(out.problems[1].message).toMatch(
      /"EBIT" .* names the cell "Nowhere!B2".*its sheets: Inputs, Scenarios/
    );
  });

  it("leaves the files alone with no stated_totals.json, or no workbook", () => {
    const files = [wire("Model.xlsx", fixture("model-openpyxl.xlsx"))];
    expect(finishWorkbook(files).files).toBe(files);
    const notes = [wire("notes.txt", Buffer.from("hi")), totals(DECLARED)];
    expect(finishWorkbook(notes).files).toBe(notes);
  });
});

describe("stampDelivered: the engine's values in the workbook handed over", () => {
  it.each(["model-openpyxl.xlsx", "model-xlsxwriter.xlsx"])(
    "%s: Moe's reader reads true values from the delivered file, Ties included, with no blank or 0",
    async (name) => {
      const finished = finishWorkbook([wire("Model.xlsx", fixture(name)), totals(DECLARED)]);
      const made = Buffer.from(finished.files[0].base64, "base64");
      // Before: the faults the study reproduced (blank cells for openpyxl, a confident 0 for xlsxwriter).
      const before = await (async () => {
        setSnapshot({
          version: 1,
          values: new Map([["setting:sheets.engine_values", 0]]),
          hashes: new Map([["setting:sheets.engine_values", "0"]]),
        });
        const r = await read(made);
        setSnapshot(EMPTY_SNAPSHOT);
        return r.passages.join("\n");
      })();
      expect(before).not.toContain("269578.125");

      const { bytes, details } = stampDelivered(made, await boxDetails(made));
      // 28 model formulas and the two the Ties row adds (Ours, Difference).
      expect(details.engine).toMatchObject({ stamped: 30, left: 0, errors: 0, mismatches: 0 });
      expect(JSON.stringify(details)).not.toContain("269578.125"); // the values map is not kept on the job
      const r = await read(bytes);
      const all = r.passages.join("\n");
      expect(r.note).toBeUndefined();
      expect(all).toContain("| Net income | 269578.125 | 287100.703125 | 305762.24882812495 |");
      expect(all).toContain(
        "| Base revenue FY2025 | 1250000 | 1250000 | 0 | USD | FY2025 | Revenue 1,250,000 |"
      );
    }
  );

  it("hands the file over as it was, and says why, when the box sent no engine values or the engine failed", () => {
    const made = fixture("model-openpyxl.xlsx");
    const a = stampDelivered(made, { ties: {} });
    expect(a.bytes).toBe(made);
    expect(a.details.engine).toMatchObject({
      stamped: 0,
      why: expect.stringMatching(/no engine values/),
    });
    const b = stampDelivered(made, {
      engine: { ok: false, why: "the engine could not open the workbook: x" },
    });
    expect(b.bytes).toBe(made);
    expect(b.details.engine).toMatchObject({ why: "the engine could not open the workbook: x" });
  });

  it("leaves a cell the engine and LibreOffice disagree on with no stored result; too many and nothing is stamped", async () => {
    const made = fixture("model-xlsxwriter.xlsx");
    const details = await boxDetails(made);
    const engine = details.engine as Record<string, unknown>;
    const one = stampDelivered(made, {
      ...details,
      engine: { ...engine, mismatches: { cells: [{ cell: "Model!B9" }], more: false } },
    });
    expect(one.details.engine).toMatchObject({ left: 1, mismatches: 1 });
    expect(sheetXml(one.bytes, "Model")).toMatch(/<c r="B9"[^>]*><f>B7-B8<\/f><\/c>/);
    const many = stampDelivered(made, {
      ...details,
      engine: { ...engine, mismatches: { cells: [], more: true } },
    });
    expect(many.bytes).toBe(made);
  });

  it("is off with setting:sheets.engine_values = 0: the file goes out as the script wrote it", async () => {
    const made = fixture("model-openpyxl.xlsx");
    const details = await boxDetails(made);
    setSnapshot({
      version: 1,
      values: new Map([["setting:sheets.engine_values", 0]]),
      hashes: new Map([["setting:sheets.engine_values", "0"]]),
    });
    const out = stampDelivered(made, details);
    expect(out.bytes).toBe(made);
    expect(out.details.engine).toMatchObject({ why: expect.stringMatching(/^off/) });
  });
});

describe("makeFile: a model built through the loop comes out with Ties and values", () => {
  it("runs the Ties writer between the script's box and the checks, and stamps the checked file", async () => {
    const seenByChecks: Buffer[] = [];
    const box: BoxDriver = {
      kind: "fake",
      async open() {
        return {
          describeInputs: async () => ({}),
          // As the real drivers do: the script's files, code's finish, then the check box on the finished files.
          async run(round) {
            const files = [wire("Model.xlsx", fixture("model-openpyxl.xlsx")), totals(DECLARED)];
            const finished = round.finish ? round.finish(files) : { files, problems: [] };
            const checked = Buffer.from(finished.files[0].base64, "base64");
            seenByChecks.push(checked);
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
                details: await boxDetails(checked),
              },
            };
            return run;
          },
          async close() {},
        };
      },
    };
    const chat = async (o: CallOpts): Promise<CallResult> => ({
      message: { role: "assistant", content: "```python\nprint('model')\n```" },
      finish: "stop",
      host: "together",
      model: o.model,
      ms: 1,
      inTok: 100,
      cachedTok: 0,
      outTok: 100,
      thinkTok: 0,
      usd: 0.001,
    });
    const result = await makeFile(
      { format: "xlsx", request: "Build a working model.", answer: "Revenue was 1,250,000 [1]." },
      { box, chat }
    );
    expect(result.file).not.toBeNull();
    expect(sheetXml(seenByChecks[0], "Ties")).toContain("'Model'!B11");
    const r = await read(result.file!.bytes);
    expect(r.passages.join("\n")).toContain("| Base revenue FY2025 | 1250000 | 1250000 | 0 |");
    expect(result.details.engine).toMatchObject({ stamped: 30 });
    // And the delivery pass after the stamp: the file sent is ready to send, its figures the stamped ones.
    const model = sheetXml(result.file!.bytes, "Model");
    expect(model).toContain('state="frozen"');
    expect(model).toMatch(/<pageSetup\b[^>]*fitToWidth="1"/);
    expect(strFromU8(unzipSync(result.file!.bytes)["xl/workbook.xml"])).toContain(
      "_xlnm.Print_Titles"
    );
  });

  it("sends a formula error back for a fix, and never calls a file that still shows one clean", async () => {
    const prompts: string[] = [];
    const box: BoxDriver = {
      kind: "fake",
      async open() {
        return {
          describeInputs: async () => ({}),
          async run(round) {
            const files = [wire("Model.xlsx", fixture("model-openpyxl.xlsx")), totals(DECLARED)];
            const finished = round.finish ? round.finish(files) : { files, problems: [] };
            const checked = Buffer.from(finished.files[0].base64, "base64");
            const details = await boxDetails(checked);
            const engine = details.engine as { values: Record<string, Record<string, unknown>> };
            // The engine computes Model!B9 to #DIV/0! every round (the script never fixes it); LibreOffice saw nothing.
            engine.values.Model!.B9 = { error: "#DIV/0!" };
            return {
              exit: 0,
              timedOut: false,
              seconds: 1,
              stdout: "Built the model.",
              stderr: "",
              files: finished.files.map((f) => ({
                name: f.name,
                bytes: Buffer.from(f.base64, "base64"),
              })),
              checks: { type: "xlsx", file: "Model.xlsx", problems: finished.problems, details },
            } satisfies BoxRun;
          },
          async close() {},
        };
      },
    };
    const chat = async (o: CallOpts): Promise<CallResult> => {
      prompts.push(String(o.messages.at(-1)?.content ?? ""));
      return {
        message: { role: "assistant", content: "```python\nprint('model')\n```" },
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
    const result = await makeFile(
      { format: "xlsx", request: "Build a working model.", answer: "Revenue was 1,250,000 [1]." },
      { box, chat }
    );
    expect(prompts.some((p) => p.includes("Model!B9 shows #DIV/0!"))).toBe(true);
    expect(result.outcome).not.toBe("clean");
    expect(result.problemsLeft.join("\n")).toMatch(/#DIV\/0!/);
  });
});

describe("engineErrorProblems: the engine's error values, back to the model", () => {
  const run = (values: Record<string, Record<string, unknown>>, named: string[] = []): BoxRun => ({
    exit: 0,
    timedOut: false,
    seconds: 1,
    stdout: "",
    stderr: "",
    files: [],
    checks: {
      type: "xlsx",
      file: "Model.xlsx",
      problems: named.map((message) => ({ check: "errors", message })),
      details: { engine: { ok: true, values } },
    },
  });

  it("names each cell and its error, quoting a sheet name with a space", () => {
    const p = engineErrorProblems(
      run({ "P&L": { D12: { error: "#REF!" } }, Model: { B2: 5, C3: { error: "#NAME?" } } })
    );
    expect(p).toHaveLength(1);
    expect(p[0]!.check).toBe("errors");
    expect(p[0]!.message).toContain("'P&L'!D12 shows #REF!");
    expect(p[0]!.message).toContain("Model!C3 shows #NAME?");
    expect(p[0]!.message).not.toContain("B2");
  });

  it("says nothing the box already said, nothing with no values, nothing for a clean file", () => {
    expect(
      engineErrorProblems(
        run({ Model: { B9: { error: "#DIV/0!" } } }, ["Model!B9 shows #DIV/0! after recalculation"])
      )
    ).toEqual([]);
    expect(engineErrorProblems(run({ Model: { B9: 3 } }))).toEqual([]);
    const none = run({});
    none.checks.details = {};
    expect(engineErrorProblems(none)).toEqual([]);
  });

  it("names no cell where the engine and LibreOffice disagree: it is never stamped, so never received (review, 21 Nov)", () => {
    const disputed = run({ Model: { B9: { error: "#NAME?" }, C9: { error: "#REF!" } } });
    disputed.checks.details = {
      engine: {
        ok: true,
        values: { Model: { B9: { error: "#NAME?" }, C9: { error: "#REF!" } } },
        mismatches: { cells: [{ cell: "Model!B9" }], more: false },
      },
    };
    const p = engineErrorProblems(disputed);
    expect(p).toHaveLength(1);
    expect(p[0]!.message).toContain("Model!C9 shows #REF!");
    expect(p[0]!.message).not.toContain("B9");
    // Engines that disagree on too many cells: neither is trusted, nothing is stamped, nothing is named.
    (disputed.checks.details.engine as { mismatches: { more: boolean } }).mismatches.more = true;
    expect(engineErrorProblems(disputed)).toEqual([]);
  });
});

describe("finishSources: a plain workbook lists the sources the chat read", () => {
  const SRC = [
    { n: 1, title: "Company annual report 2025", url: "https://example.com/ar.pdf", text: "" },
    { n: 2, title: "Moe's earlier model", url: "", text: "", moeMade: true as const },
  ];

  it("adds a Sources sheet to the checked workbook when its build wrote none", () => {
    const files = [wire("Model.xlsx", fixture("model-xlsxwriter.xlsx")), totals(DECLARED)];
    const noSources = finishWorkbook(files).files;
    // The fixture has its own Sources sheet: kept as the build wrote it.
    expect(finishSources(noSources, SRC)).toBe(noSources);
    const parts = unzipSync(fixture("model-xlsxwriter.xlsx"));
    const wb = strFromU8(parts["xl/workbook.xml"]).replace(/<sheet name="Sources"[^>]*\/>/, "");
    parts["xl/workbook.xml"] = new TextEncoder().encode(wb);
    const bare = [wire("Model.xlsx", zipSync(parts))];
    const out = finishSources(bare, SRC);
    const sources = readCells(Buffer.from(out[0]!.base64, "base64")).sheets.find(
      (x) => x.name === "Sources"
    )!;
    expect(sources.cells.get("B2")?.v).toBe("Company annual report 2025");
    // A file Moe made earlier is a source like any other.
    expect(sources.cells.get("B3")?.v).toBe("Moe's earlier model");
    expect(sources.cells.size).toBe(8); // header (3), the report's number, title and link, the model's number and title
  });

  it("adds nothing with no sources", () => {
    const files = [wire("Model.xlsx", fixture("model-openpyxl.xlsx"))];
    expect(finishSources(files, [])).toBe(files);
  });
});

describe("polishDelivered: the delivery pass on the file sent", () => {
  it("formats the stamped file and keeps every figure and formula", async () => {
    const made = fixture("model-openpyxl.xlsx");
    const { bytes } = stampDelivered(made, await boxDetails(made));
    const out = polishDelivered(bytes);
    expect(out).not.toBe(bytes);
    expect(polishedSame(bytes, out)).toBe(true);
    expect(sheetXml(out, "Model")).toContain('state="frozen"');
  });

  it("is off with setting:sheets.polish = 0, and hands over the file as it was when the pass cannot run", () => {
    const made = fixture("model-openpyxl.xlsx");
    setSnapshot({
      version: 1,
      values: new Map([["setting:sheets.polish", 0]]),
      hashes: new Map([["setting:sheets.polish", "0"]]),
    });
    expect(polishDelivered(made)).toBe(made);
    setSnapshot(EMPTY_SNAPSHOT);
    const junk = Buffer.from("not a workbook");
    const logs: string[] = [];
    expect(polishDelivered(junk, [], (m) => logs.push(m))).toBe(junk);
    expect(logs).toEqual(["file-maker: delivery pass failed"]);
  });
});
