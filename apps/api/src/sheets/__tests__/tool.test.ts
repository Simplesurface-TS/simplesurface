/**
 * edit_simplesheet (sheets/tool.ts) on a delivered simplesheet, with no paid call and no box: the engine runs the box's
 * own script (apps/file-box/box/sheet_ops.mjs) here, through node, as the box would. Reads come from the stored file;
 * changes are saved as a version first and filed with Undo; rows inserted move the defined names (IronCalc does not);
 * what the engine would drop, a check-out held by someone else and a file that is not a simplesheet are refused.
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { beforeAll, describe, expect, it } from "vitest";
import {
  computeValues,
  declaredInputs,
  readCells,
  readParts,
  sheetsOf,
  stampValues,
  writeSources,
  writeTies,
} from "@simplesurface/sheets-engine";
import { readOpsAnswer, type SheetOp, type SheetRunner } from "../engine-ops.js";
import { simplesheetTool, type SheetToolDeps } from "../tool.js";
import { sourcesWords } from "../words.js";
import { FIXED_INPUTS, walkFixture } from "./fixtures/walk.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../../../../..");
const SCRIPT = join(ROOT, "apps/file-box/box/sheet_ops.mjs");
const ENGINE_MODULES = join(ROOT, "packages/sheets-engine/node_modules");

/** The box's script, run here: the same engine and version, a workbook in a temp file, the ops on stdin. */
const localRunner: SheetRunner = async (bytes, ops: SheetOp[]) => {
  const dir = await mkdtemp(join(tmpdir(), "sheet-ops-test-"));
  try {
    const book = join(dir, "book.xlsx");
    await writeFile(book, bytes);
    const out = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        process.execPath,
        [SCRIPT],
        { env: { ...process.env, NODE_PATH: ENGINE_MODULES }, maxBuffer: 64 * 1024 * 1024 },
        (err, stdout) => (err ? reject(err) : resolve(stdout))
      );
      child.stdin!.end(JSON.stringify({ book, ops }));
    });
    return readOpsAnswer(JSON.parse(out));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** The fixed walk model as a simplesheet is delivered: Sources and Ties written by code, the engine's values stamped. */
async function delivered(): Promise<Buffer> {
  const raw = walkFixture("fixed-model.xlsx");
  const names = sheetsOf(readParts(raw)).map((s) => s.name);
  const withSources = writeSources(
    raw,
    declaredInputs(FIXED_INPUTS, names).inputs,
    sourcesWords()
  ).bytes;
  const withTies = writeTies(
    withSources,
    [{ what: "Revenue 2025, base", value: 178.86, cell: "'Model'!F2" }],
    {
      what: "What",
      ours: "Ours",
      source: "Source",
      difference: "Difference",
      unit: "Unit",
      period: "Period",
      quote: "Quote",
      none: "-",
    }
  ).bytes;
  const c = await computeValues(withTies);
  if (!c.ok) throw new Error(c.why);
  return Buffer.from(stampValues(withTies, c.values).bytes);
}

type Saved = { documentId: string; bytes: Buffer; note: string };

function depsFor(bytes: Buffer, over: Partial<SheetToolDeps> = {}) {
  const saved: Saved[] = [];
  const filed: { line: string; before: unknown; after: unknown }[] = [];
  const deps: SheetToolDeps = {
    find: async () => ({ documentId: "doc-1", name: "Heat pump model.xlsx", simplesheet: true }),
    load: async () => ({
      bytes,
      version: 3,
      storagePath: "ws/doc-1/v3.xlsx",
      sizeBytes: bytes.length,
      uploadedBy: "u1",
    }),
    lease: async () => null,
    canWrite: async () => true,
    run: localRunner,
    save: async (documentId, _before, b, note) => {
      saved.push({ documentId, bytes: b, note });
      return { version: 4, n: 7, storagePath: "ws/doc-1/v4.xlsx" };
    },
    file: async (f) => {
      filed.push(f);
      return {
        id: "edit-1",
        threadId: "t",
        documentId: f.documentId,
        documentTitle: f.name,
        createdReport: false,
        versionId: null,
        entries: [],
        question: null,
        offPlan: null,
        notAdded: null,
        next: [],
        nudge: null,
        notFiled: null,
        undone: false,
        line: f.line,
        costUsd: 0,
        createdAt: "2026-11-17T00:00:00Z",
      };
    },
    ...over,
  };
  return { tool: simplesheetTool(deps), saved, filed };
}

describe("edit_simplesheet: look", () => {
  let book: Buffer;
  beforeAll(async () => {
    book = await delivered();
  });

  it("reads a range with the engine's values, and the inputs in it with their sources", async () => {
    const { tool } = depsFor(book);
    const r = await tool({ file: "document://doc-1", look: { range: "'Inputs'!A6:D6" } });
    expect(r.looked).toBe(true);
    expect(r.text).toContain("C6 | =Facts!C4 | 7374");
    expect(r.text).toContain(
      "Inputs!C6 | Source | Heat-pump market in Italy: an in-depth economic study | prime cost averaged €7,374 per unit"
    );
    expect(r.text).toContain("Inputs!B6 | Moe's assumption | - | -");
  });

  it("explains a cell: its formula, its value, what it rests on and the source of each input", async () => {
    const { tool } = depsFor(book);
    const r = await tool({ file: "document://doc-1", look: { cell: "'Model'!B2" } });
    expect(r.text).toContain("Model!B2: =Inputs!$B$3*(1+C2) = 2.4255");
    expect(r.text).toContain("Inputs!B3 | =Facts!C2 | 2.31");
    expect(r.text).toContain(
      "Inputs!B3 | Source | European heat pump sales 2024 (EHPA, July 2025) | fell to 2.31 million units in 2024"
    );
  });

  it("checks the Ties and lists the Sources", async () => {
    const { tool } = depsFor(book);
    const t = await tool({ file: "document://doc-1", look: { ties: true } });
    expect(t.text).toContain("Revenue 2025, base | 178.85637 | 178.86 | -0.00363 | yes");
    const s = await tool({ file: "document://doc-1", look: { sources: true } });
    expect(s.text).toContain("S2 | Source | Price per unit, base | Inputs!C6 | 7374");
  });
});

describe("edit_simplesheet: changes", () => {
  let book: Buffer;
  beforeAll(async () => {
    book = await delivered();
  });

  it("writes a cell through the engine, saves it as a version first and files it with Undo", async () => {
    const { tool, saved, filed } = depsFor(book);
    const r = await tool({
      file: "document://doc-1",
      ops: [{ op: "write", cell: "'Inputs'!C4", value: "0.06" }],
    });
    expect(r.filingId).toBe("edit-1");
    expect(r.text).toContain("saved as version 7");
    expect(r.text).toContain("Inputs!C4 0.05 → 0.06");
    // The outputs moved with it, and the Ties line says the stated total no longer ties.
    expect(r.text).toContain("Model!F2 178.85637 → 180.559764");
    expect(r.text).toContain("1 of 1 no longer tie");
    expect(saved).toHaveLength(1);
    const after = readCells(saved[0]!.bytes);
    expect(after.sheets.find((s) => s.name === "Model")!.cells.get("F6")?.v).toBeCloseTo(
      2.31 * 1.06 ** 5 * 0.01 * 7374,
      6
    );
    expect(filed[0]).toMatchObject({
      line: "Changed 1 cell in Heat pump model.xlsx",
      before: { storagePath: "ws/doc-1/v3.xlsx" },
      after: { version: 4, storagePath: "ws/doc-1/v4.xlsx" },
    });
  });

  it("says, per figure, what the changed file labels Source and Moe's assumption (walk 18 Nov)", async () => {
    const { tool } = depsFor(book);
    const r = await tool({
      file: "document://doc-1",
      ops: [{ op: "write", cell: "'Inputs'!C4", value: "0.06" }],
    });
    // The fixture's Sources sheet: 2 Source, 8 Moe's assumption, the scenario switch aside.
    expect(r.text).toContain(
      "The file labels its 10 inputs: 2 Source, 0 the analyst's, 8 Moe's assumption."
    );
    expect(r.text).toContain("Market size 2024 (Inputs!B3, European heat pump sales 2024");
    expect(r.text).toContain("Annual market growth, base (Inputs!C4): no cited fact holds it");
    expect(r.text).not.toMatch(/ Source: [^.]*Annual market growth/);
    expect(r.text).toContain("Say where these figures come from only as labelled here");
  });

  it("sets an input's source in its Sources row, through the live link", async () => {
    const { tool, saved } = depsFor(book);
    await tool({
      file: "document://doc-1",
      ops: [
        {
          op: "set_source",
          cell: "'Inputs'!B6",
          basis: "analyst",
          quote: "use €7,000 for the low case",
        },
      ],
    });
    const src = readCells(saved[0]!.bytes).sheets.find((s) => s.name === "Sources")!;
    const row = [...src.cells]
      .find(([, c]) => c.f?.replace(/'/g, "") === "Inputs!B6")![0]
      .replace(/^D/, "");
    expect(src.cells.get(`B${row}`)?.v).toBe("Your assumption");
    expect(src.cells.get(`G${row}`)?.v).toBe("use €7,000 for the low case");
  });

  it("inserts rows and moves the defined names with them (IronCalc leaves them behind)", async () => {
    const names = Buffer.from(readFileSync(join(HERE, "fixtures/names-model.xlsx")));
    const { tool, saved } = depsFor(names);
    const r = await tool({
      file: "document://doc-1",
      ops: [{ op: "insert_rows", sheet: "Inputs", before: 2, count: 1 }],
    });
    expect(r.text).toContain("Growth Inputs!$B$2 → Inputs!$B$3");
    expect(r.text).toContain("Price Inputs!$B$3 → Inputs!$B$4");
    const after = readCells(saved[0]!.bytes);
    expect(after.names.find((n) => n.name === "Growth")?.formula).toBe("Inputs!$B$3");
    // The model still reads its inputs: 100 × 1.05, not #N/A.
    expect(after.sheets.find((s) => s.name === "Model")!.cells.get("B1")?.v).toBe(105);
    expect(after.sheets.find((s) => s.name === "Model")!.cells.get("B2")).toMatchObject({
      f: "Inputs!B4*2",
      v: 200,
    });
  });
});

describe("edit_simplesheet: refusals", () => {
  it("refuses a file that is not a simplesheet, a held check-out, and a file the engine would lose things from", async () => {
    const book = await delivered();
    const notSheet = depsFor(book, {
      find: async () => ({ documentId: "d", name: "Upload.xlsx", simplesheet: false }),
    });
    expect((await notSheet.tool({ file: "x", look: { sources: true } })).text).toContain(
      "is not a simplesheet"
    );
    const held = depsFor(book, { lease: async () => "Priya has it checked out." });
    const h = await held.tool({
      file: "x",
      ops: [{ op: "write", cell: "'Inputs'!C4", value: "1" }],
    });
    expect(h.text).toBe("Priya has it checked out.");
    expect(held.saved).toHaveLength(0);
    // The phase 0 fixture holds a dropdown, a note and a chart the analyst could have added.
    const rich = Buffer.from(
      readFileSync(join(ROOT, "packages/sheets-engine/src/__tests__/fixtures/model-openpyxl.xlsx"))
    );
    const lose = depsFor(rich);
    const l = await lose.tool({
      file: "x",
      ops: [{ op: "write", cell: "'Inputs'!B3", value: "1" }],
    });
    expect(l.text).toMatch(/it holds .*chart.*which the engine would drop/);
    expect(l.text).not.toMatch(/dropdown/);
    expect(lose.saved).toHaveLength(0);
    // The same refusal again in the turn is said short, with "do not call again" (walk 18 Nov: 5 min on a refusal).
    const again = await lose.tool({
      file: "x",
      ops: [{ op: "write", cell: "'Inputs'!B4", value: "2" }],
    });
    expect(again.text).toContain("for the same reason as before in this turn");
    expect(again.text).toContain("Do not call again");
  });

  it("says what is wrong with bad ops, and changes nothing", async () => {
    const { tool, saved } = depsFor(await delivered());
    const r = await tool({
      file: "x",
      ops: [{ op: "write", cell: "B3", value: "1" }, { op: "explode" }],
    });
    expect(r.text).toContain("change 1 names no cell on a sheet");
    expect(r.text).toContain("change 2 is not write, insert_rows or set_source");
    expect(saved).toHaveLength(0);
  });
});

describe("edit_simplesheet: which file (walk 18 Nov)", () => {
  const MADE = { documentId: "made-18nov", name: "Heat pump 5-year revenue model.xlsx" };
  const OLD = { documentId: "old-17nov", name: "Heat pump revenue model.xlsx", simplesheet: false };

  it("with no file named, works on the simplesheet this chat made most recently", async () => {
    const book = await delivered();
    const loaded: string[] = [];
    const { tool } = depsFor(book, {
      find: async () => {
        throw new Error("no file was named: nothing is looked up by name");
      },
      current: async () => MADE,
      load: async (id) => {
        loaded.push(id);
        return {
          bytes: book,
          version: 3,
          storagePath: "p",
          sizeBytes: book.length,
          uploadedBy: null,
        };
      },
    });
    const r = await tool({ look: { cell: "'Model'!F6" } });
    expect(r.looked).toBe(true);
    expect(r.text).toContain("Heat pump 5-year revenue model.xlsx, Model!F6");
    expect(loaded).toEqual(["made-18nov"]);
  });

  it("refuses an older workbook that is not a simplesheet, and points at the one this chat made", async () => {
    const { tool, saved } = depsFor(await delivered(), {
      find: async () => OLD,
      current: async () => MADE,
    });
    const r = await tool({
      file: "document://old-17nov",
      ops: [{ op: "write", cell: "'Inputs'!C5", value: "0.02" }],
    });
    expect(r.text).toContain("Heat pump revenue model.xlsx is not a simplesheet");
    expect(r.text).toContain(
      "The simplesheet this chat made is Heat pump 5-year revenue model.xlsx, at document://made-18nov"
    );
    expect(saved).toHaveLength(0);
  });

  it("asks which file when none is named, the chat made none and none is open", async () => {
    const { tool } = depsFor(await delivered(), { current: async () => null });
    const r = await tool({ look: { sources: true } });
    expect(r.text).toContain("Ask the analyst which file they mean");
    expect(r.looked).toBeUndefined();
  });
});

describe("edit_simplesheet: a file with data validation (walk 18 Nov, round 2)", () => {
  /** The delivered model with the maker's own rule on the scenario cell: whole number 1 to 3 on Inputs!B2. */
  async function withRule(): Promise<Buffer> {
    const bytes = await delivered();
    const parts = unzipSync(bytes);
    const sheet = sheetsOf(readParts(bytes)).find((s) => s.name === "Inputs")!;
    const xml = strFromU8(parts[sheet.part]!);
    const rule =
      '<dataValidations count="1"><dataValidation type="whole" allowBlank="1" showErrorMessage="1" sqref="B2">' +
      "<formula1>1</formula1><formula2>3</formula2></dataValidation></dataValidations>";
    const at =
      /<(?:hyperlinks|printOptions|pageMargins|pageSetup|drawing|legacyDrawing|tableParts|extLst)\b/.exec(
        xml
      );
    parts[sheet.part] = strToU8(
      at
        ? `${xml.slice(0, at.index)}${rule}${xml.slice(at.index)}`
        : xml.replace("</worksheet>", `${rule}</worksheet>`)
    );
    return Buffer.from(zipSync(parts));
  }
  const ruleOn = (bytes: Uint8Array) => {
    const sheet = sheetsOf(readParts(bytes)).find((s) => s.name === "Inputs")!;
    return /<dataValidation\b[^>]*sqref="([^"]*)"/.exec(
      strFromU8(unzipSync(bytes)[sheet.part]!)
    )?.[1];
  };

  it("changes the share and keeps the rule on the scenario cell", async () => {
    const book = await withRule();
    expect(readCells(book).wouldLose).toEqual([]);
    const { tool, saved } = depsFor(book);
    const r = await tool({
      file: "document://doc-1",
      ops: [{ op: "write", cell: "'Inputs'!C5", value: "0.015" }],
    });
    expect(r.text).toContain("Inputs!C5 0.01 → 0.015");
    expect(saved).toHaveLength(1);
    expect(ruleOn(saved[0]!.bytes)).toBe("B2");
  });

  it("moves the rule down with rows inserted above it", async () => {
    const { tool, saved } = depsFor(await withRule());
    await tool({
      file: "document://doc-1",
      ops: [{ op: "insert_rows", sheet: "Inputs", before: 2, count: 1 }],
    });
    expect(ruleOn(saved[0]!.bytes)).toBe("B3");
  });
});
