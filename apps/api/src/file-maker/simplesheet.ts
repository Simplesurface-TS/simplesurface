/**
 * "Build a working model" as a simplesheet (phase 1, behind setting:sheets.simplesheets): the maker loop as before,
 * with four things on top, all code:
 *
 *   1. The rules (prompt:sheets.RULES) after the Excel skill: inputs declared in inputs.json, one scenario switch.
 *   2. Finishing: inputs.json reconciled with the chat's cited facts (sheets/provenance.ts: a value the chat cites
 *      from a source is a source, with its link, never Moe's assumption), then the Sources sheet written from it, a live
 *      link per input, the sources the chat read below, and a provenance column on the Inputs sheet.
 *   3. The pre-delivery checks (sheets/checks.ts) on every round's file, with the engine's values the check box
 *      computed: each finding goes back for a fix round like the box's own problems (a warning is asked once).
 *   4. The values review: once the checks pass, the model reads the computed lines beside the inputs, in one round.
 *
 * Off, none of this runs and the maker is exactly today's (phase 0 included).
 */
import {
  declaredInputs,
  readCells,
  readParts,
  sheetsOf,
  withValues,
  writeSources,
  type Declared,
  type InputDecl,
  type SheetValues,
} from "@simplesurface/sheets-engine";
import { fill } from "../moe-content/store.js";
import { checkSimplesheet } from "../sheets/checks.js";
import {
  declOf,
  moesOwnInput,
  reconcileInputs,
  valueAt,
  type CitedFact,
} from "../sheets/provenance.js";
import {
  analystWords,
  findingWords,
  inputsProblems,
  JUNK,
  jumpRatio,
  reviewWords,
  scenarioAsk,
  sourcesWords,
} from "../sheets/words.js";
import { NAME } from "./box.js";
import { leftOutOf } from "./workbook-lint.js";
import type { BoxProblem, BoxRun, InputCounts, MakerSource } from "./types.js";
import { provenanceOf, type InputProvenance } from "../sheets/sourcing.js";

const INPUTS = "inputs.json";
type WireFile = { name: string; base64: string };

/** What a simplesheet build knows besides the files: the analyst's own words, the sources, the ask. */
export type SheetContext = {
  /** The analyst's own messages in the chat, joined. */
  said: string;
  request: string;
  sources: MakerSource[];
  /** The figures this chat cites, each with its source (sheets/provenance.ts citedFacts). */
  facts?: CitedFact[];
  /**
   * The request's figures and assumptions, one clause each ("Price per unit: low €7,000, base €7,374"): a figure the
   * model holds in no cell is asked about (sheets/checks.ts asked_missing).
   */
  asked?: string[];
  /**
   * Moe's own words in this chat: the offer's "Moe's assumption:" clauses and the answers' sentences calling a figure
   * Moe's (sheets/provenance.ts moesOwnWords). An input holding one is Moe's assumption unless a cited fact holds it.
   */
  moes?: string[];
};

/** The workbook the checks read: the largest .xlsx, as the box's check.py picks it. */
function mainOf<T extends { name: string }>(files: T[], size: (f: T) => number): T | null {
  const xs = files.filter((f) => NAME.test(f.name) && /\.xlsx$/i.test(f.name));
  return xs.length ? xs.reduce((a, b) => (size(b) > size(a) ? b : a)) : null;
}

function declarations(files: { name: string; text: () => string }[]): InputDecl[] | null {
  const f = files.find((x) => x.name === INPUTS);
  if (!f) return null;
  try {
    const v: unknown = JSON.parse(f.text());
    return Array.isArray(v) ? (v as InputDecl[]) : null;
  } catch {
    return null;
  }
}

/**
 * The Sources sheet written into the workbook the checks will read, from inputs.json reconciled with the chat's cited
 * facts (sheets/provenance.ts); inputs.json is written back as code holds it, so the checks, the values review and the
 * card's counts read one record. What is wrong with the declarations comes back as problems of the round. Any failure
 * leaves the files as they were.
 */
export function finishSimplesheet(
  files: WireFile[],
  ctx?: SheetContext,
  log: (msg: string, data?: Record<string, unknown>) => void = () => {}
): { files: WireFile[]; problems: BoxProblem[] } {
  try {
    const main = mainOf(files, (f) => Buffer.byteLength(f.base64, "base64"));
    if (!main) return { files, problems: [] };
    const words = inputsProblems();
    const decls = declarations(
      files.map((f) => ({
        name: f.name,
        text: () => Buffer.from(f.base64, "base64").toString("utf8"),
      }))
    );
    if (decls === null) return { files, problems: [{ check: "inputs", message: words.none }] };
    const bytes = Buffer.from(main.base64, "base64");
    const book = readCells(bytes);
    const declared = declaredInputs(
      decls,
      book.sheets.map((s) => s.name)
    );
    const w = sourcesWords();
    const rec = reconcileInputs({
      book,
      inputs: declared.inputs,
      facts: ctx?.facts ?? [],
      said: ctx?.said ?? "",
      sources: ctx?.sources ?? [],
      page: (n) => fill(w.page, { n: String(n) }),
      unsourced: { none: w.no_source, moeFile: (name) => fill(w.moe_file, { name }) },
      moes: ctx?.moes ?? [],
    });
    const read = (ctx?.sources ?? []).map((x) => ({
      n: x.n,
      title: x.title,
      url: x.url,
      ...(x.moeMade ? { moeMade: true } : {}),
    }));
    const res = writeSources(bytes, rec.inputs, w, "Sources", read);
    log("file-maker: sources written", {
      rows: res.rows,
      problems: declared.problems.length,
      reconciled: rec.changes.slice(0, 20),
      choices: rec.choices.length,
    });
    const record = Buffer.from(JSON.stringify(rec.inputs.map(declOf), null, 2), "utf8").toString(
      "base64"
    );
    const findings = findingWords();
    return {
      files: files.map((f) =>
        f === main
          ? { name: f.name, base64: Buffer.from(res.bytes).toString("base64") }
          : f.name === INPUTS
            ? { name: f.name, base64: record }
            : f
      ),
      problems: [
        ...declared.problems.map((p) => ({
          check: "inputs",
          message:
            p.kind === "bad_cell"
              ? fill(words.bad_cell, { cell: p.cell, label: p.label, sheets: p.sheets.join(", ") })
              : fill(words.bad_basis, { cell: p.cell, label: p.label }),
        })),
        ...rec.choices.map((c) => ({
          check: "sheet.fact_choice",
          message: fill(findings.fact_choice, c),
        })),
      ],
    };
  } catch (e) {
    log("file-maker: sources not written", {
      error: String((e as Error)?.message ?? e).slice(0, 300),
    });
    return { files, problems: [] };
  }
}

/** A simplesheet's inputs by whose each is, as inputs.json holds them on a round's files (the scenario switch aside). */
export function inputCountsOf(run: BoxRun): InputCounts | null {
  try {
    const main = mainOf(run.files, (f) => f.bytes.length);
    const decls = declarations(
      run.files.map((f) => ({ name: f.name, text: () => f.bytes.toString("utf8") }))
    );
    if (!main || !decls) return null;
    const { inputs } = declaredInputs(
      decls,
      sheetsOf(readParts(main.bytes)).map((s) => s.name)
    );
    const out: InputCounts = { source: 0, analyst: 0, assumption: 0 };
    for (const d of inputs) if (!d.switch) out[d.basis]++;
    return out;
  } catch {
    return null;
  }
}

/**
 * A simplesheet's inputs as inputs.json holds them on the file handed over (code's reconciled record): per figure, which
 * the file labels Source (with its source) and Moe's assumption (with why), for Moe's briefing (sheets/sourcing.ts).
 */
export function inputProvenanceOf(run: BoxRun): InputProvenance | null {
  try {
    const main = mainOf(run.files, (f) => f.bytes.length);
    const decls = declarations(
      run.files.map((f) => ({ name: f.name, text: () => f.bytes.toString("utf8") }))
    );
    if (!main || !decls) return null;
    const { inputs } = declaredInputs(
      decls,
      sheetsOf(readParts(main.bytes)).map((s) => s.name)
    );
    return provenanceOf(inputs);
  } catch {
    return null;
  }
}

/** A round's workbook, its declared inputs and the engine's values, read once for the checks and the review. */
function readRound(run: BoxRun): { book: ReturnType<typeof readCells>; inputs: Declared[] } | null {
  const main = mainOf(run.files, (f) => f.bytes.length);
  const values = (run.checks.details?.engine as { ok?: boolean; values?: SheetValues } | undefined)
    ?.values;
  if (!main || !values) return null;
  const book = withValues(readCells(main.bytes), values);
  const decls =
    declarations(run.files.map((f) => ({ name: f.name, text: () => f.bytes.toString("utf8") }))) ??
    [];
  return {
    book,
    inputs: declaredInputs(
      decls,
      book.sheets.map((s) => s.name)
    ).inputs,
  };
}

/**
 * The pre-delivery findings on a round's file, as problems of the round (a warning is a question asked once). None when
 * the engine had no values for it (the box's checks still ran; the round is judged by them alone, and the log says so).
 */
export function preDelivery(
  run: BoxRun,
  ctx: SheetContext,
  log: (msg: string, data?: Record<string, unknown>) => void = () => {}
): BoxProblem[] {
  try {
    const got = readRound(run);
    if (!got) {
      log("file-maker: no pre-delivery checks (no engine values)", {});
      return [];
    }
    // Moe's own figures and the scenarios' values (provenance.ts rules 1 and 3): never asked to be made a source.
    const own = moesOwnInput(got.book, got.inputs, ctx.moes ?? []);
    const findings = checkSimplesheet({
      book: got.book,
      inputs: got.inputs,
      said: ctx.said,
      // A file Moe made earlier is not a source: no check asks the model to declare a figure from it.
      sources: ctx.sources.filter((s) => !s.moeMade).map((s) => ({ title: s.title, text: s.text })),
      asked: ctx.asked ?? [],
      marked: (d) => {
        if (d.basis !== "assumption") return false;
        const v = valueAt(got.book, d.sheet, d.cell);
        if (v !== null && own(d, v)) return true;
        if (!d.where) return false;
        const w = sourcesWords();
        const carried = w.moe_file.split("{{name}}")[0]!.trim();
        return d.where === w.no_source || (!!carried && d.where.startsWith(carried));
      },
      scenariosAsked: scenarioAsk().test(`${ctx.request}\n${ctx.said}`),
      junk: JUNK,
      analystWords: analystWords(),
      jumpRatio: jumpRatio(),
    });
    const words = findingWords();
    log("file-maker: pre-delivery checks", {
      findings: findings.length,
      kinds: [...new Set(findings.map((f) => f.kind))],
    });
    // What the script left out: in a simplesheet an input the model needs never is (rule S8). Asked once.
    const left = leftOutOf(run.files);
    const leftOut: BoxProblem[] = left.length
      ? [
          {
            check: "sheet.left_out",
            message: fill(words.left_out, { items: left.map((l) => l.what).join("; ") }),
            level: "warning",
          },
        ]
      : [];
    return [
      ...findings.slice(0, 30).map((f) => ({
        check: `sheet.${f.kind}`,
        message: fill(words[f.kind], {
          ...f.vars,
          more: Number(f.vars.n) > 0 ? fill(words.more, { n: f.vars.n! }) : "",
        }),
        ...(f.level === "warning" ? { level: "warning" as const } : {}),
      })),
      ...leftOut,
    ];
  } catch (e) {
    log("file-maker: pre-delivery checks failed", {
      error: String((e as Error)?.message ?? e).slice(0, 300),
    });
    return [];
  }
}

type MapRow = { sheet: string; cell: string; label: string; formula: string };

const shown = (v: unknown): string =>
  typeof v === "number"
    ? Number.isInteger(v)
      ? v.toLocaleString("en-US")
      : Number(v.toPrecision(6)).toLocaleString("en-US", { maximumFractionDigits: 6 })
    : v && typeof v === "object" && "error" in v
      ? String((v as { error: string }).error)
      : v === undefined || v === null
        ? "(blank)"
        : String(v);

/**
 * The values review's prompt: the request, every declared input with its value and whose it is, and every computing
 * line of the formula map with its computed value. Null when the round has no values to show (the plain logic review
 * runs instead).
 */
export function valuesReviewPrompt(request: string, run: BoxRun, map: MapRow[]): string | null {
  const got = readRound(run);
  if (!got) return null;
  const w = sourcesWords();
  const kind = { source: w.kind_source, analyst: w.kind_analyst, assumption: w.kind_assumption };
  const valueAt = (sheet: string, cell: string) =>
    got.book.sheets.find((s) => s.name === sheet)?.cells.get(cell)?.v;
  const inputs = got.inputs
    .map(
      (d) =>
        `${d.sheet}!${d.cell} | ${d.label} | ${shown(valueAt(d.sheet, d.cell))} | ${kind[d.basis]}`
    )
    .join("\n");
  const outputs = map
    .slice(0, 200)
    .map(
      (r) =>
        `${r.sheet}!${r.cell} | ${r.label || "-"} | ${r.formula} | ${shown(valueAt(r.sheet, r.cell))}`
    )
    .join("\n");
  return fill(reviewWords(), {
    request: request.trim(),
    inputs: inputs || "-",
    outputs: outputs || "-",
  });
}

/** The cells a simplesheet declared as inputs (inputs.json on the round's files): the delivery pass colours them. */
export function declaredCellsOf(run: BoxRun): { sheet: string; cell: string }[] {
  try {
    const main = mainOf(run.files, (f) => f.bytes.length);
    const decls = declarations(
      run.files.map((f) => ({ name: f.name, text: () => f.bytes.toString("utf8") }))
    );
    if (!main || !decls) return [];
    return declaredInputs(
      decls,
      sheetsOf(readParts(main.bytes)).map((s) => s.name)
    ).inputs.map((d) => ({ sheet: d.sheet, cell: d.cell }));
  } catch {
    return [];
  }
}
