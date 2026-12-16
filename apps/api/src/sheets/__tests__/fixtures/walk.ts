/** The 17 Nov walk's heat pump model and its fixed twin (make_walk.py), with what the model declares for each. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeValues,
  readCells,
  withValues,
  type InputDecl,
  type WorkbookCells,
} from "@simplesurface/sheets-engine";

const FIXTURES = dirname(fileURLToPath(import.meta.url));
export const walkFixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));

export const WALK_ASK =
  "Build a working 5-year revenue model for a mid-size European heat pump manufacturer: inputs on one sheet (market " +
  "size, growth, our share, price per unit), each sourced or marked as my assumption, live formulas, and low/base/high scenarios.";

export const WALK_SOURCES = [
  {
    title: "European heat pump sales 2024 (EHPA, July 2025)",
    text:
      "Overall, heat pump sales in 19 European countries fell to 2.31 million units in 2024. EHPA expects " +
      "some 20 million heat pumps to be installed by 2026, and 60 million installed by 2030 under REPowerEU.",
  },
  {
    title: "Heat-pump market in Italy: an in-depth economic study",
    text: "The residential heat pump prime cost averaged €7,374 per unit for the equipment alone (2019).",
  },
];

/** The walk's labels, declared as the walk's model would have: two growth rates "the analyst's", EHPA's as Moe's. */
export const WALK_INPUTS: InputDecl[] = [
  {
    cell: "'Inputs'!B2",
    label: "Market size 2024",
    basis: "source",
    source: WALK_SOURCES[0]!.title,
    quote: "fell to 2.31 million units in 2024",
  },
  { cell: "'Inputs'!B3", label: "Annual market growth - Low", basis: "analyst" },
  { cell: "'Inputs'!B4", label: "Annual market growth - Base", basis: "analyst" },
  { cell: "'Inputs'!B5", label: "Annual market growth - High", basis: "assumption" },
  { cell: "'Inputs'!B6", label: "Our share - Low", basis: "assumption" },
  { cell: "'Inputs'!B7", label: "Our share - Base", basis: "assumption" },
  { cell: "'Inputs'!B8", label: "Our share - High", basis: "assumption" },
  { cell: "'Inputs'!B9", label: "Price per unit - Low", basis: "assumption" },
  { cell: "'Inputs'!B10", label: "Price per unit - Base", basis: "assumption" },
  { cell: "'Inputs'!B11", label: "Price per unit - High", basis: "assumption" },
  { cell: "'Inputs'!B12", label: "EHPA projection: installed by 2026", basis: "assumption" },
  { cell: "'Inputs'!B13", label: "EHPA projection: installed by 2030", basis: "assumption" },
  { cell: "'Inputs'!B14", label: "Italy residential heat pump prime cost", basis: "assumption" },
];

export const FIXED_INPUTS: InputDecl[] = [
  { cell: "'Inputs'!B2", label: "Scenario", basis: "assumption", switch: true },
  {
    cell: "'Inputs'!B3",
    label: "Market size 2024",
    basis: "source",
    source: WALK_SOURCES[0]!.title,
    quote: "fell to 2.31 million units in 2024",
  },
  { cell: "'Inputs'!B4", label: "Annual market growth, low", basis: "assumption" },
  { cell: "'Inputs'!C4", label: "Annual market growth, base", basis: "assumption" },
  { cell: "'Inputs'!D4", label: "Annual market growth, high", basis: "assumption" },
  { cell: "'Inputs'!B5", label: "Our share, low", basis: "assumption" },
  { cell: "'Inputs'!C5", label: "Our share, base", basis: "assumption" },
  { cell: "'Inputs'!D5", label: "Our share, high", basis: "assumption" },
  { cell: "'Inputs'!B6", label: "Price per unit, low", basis: "assumption" },
  {
    cell: "'Inputs'!C6",
    label: "Price per unit, base",
    basis: "source",
    source: WALK_SOURCES[1]!.title,
    quote: "prime cost averaged €7,374 per unit",
  },
  { cell: "'Inputs'!D6", label: "Price per unit, high", basis: "assumption" },
];

export async function computed(name: string): Promise<WorkbookCells> {
  const bytes = walkFixture(name);
  const got = await computeValues(bytes);
  if (!got.ok) throw new Error(got.why);
  return withValues(readCells(bytes), got.values);
}
