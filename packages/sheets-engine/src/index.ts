/**
 * @simplesurface/sheets-engine: the spreadsheet engine simplesheets is built on (study 17 Nov 2026), and its first job,
 * phase 0: every .xlsx Moe delivers carries true computed values.
 *
 *   computeValues   IronCalc, headless, in a child process ({ ok: false } where no binary exists for the host)
 *   stampValues     computed values written into the ORIGINAL package's formula cells, nothing else touched
 *   writeTies       the Ties sheet, written by code from the model's declared totals
 *   normaliseForEngine  the engine's private copy (the two load gaps IronCalc 0.9.1 has)
 *
 * Phase 1 (simplesheets):
 *   readCells       every cell's formula, saved value, format; the defined names; what a re-write would lose
 *   refsOf …        references in a formula (explain a cell, move names on an insert, the pre-delivery checks)
 *   writeSources    the Sources sheet, written by code from the model's declared inputs, a live link per input
 *   keepValidations a sheet's data validation rules, kept through the engine's re-write of the file
 */
export { computeValues } from "./engine.js";
export { stampValues, type Stamped } from "./stamp.js";
export {
  parseCellRef,
  writeTies,
  type TieEntry,
  type TieProblem,
  type TiesResult,
  type TiesWords,
} from "./ties.js";
export { normaliseForEngine } from "./normalise.js";
export { readParts, sheetsOf } from "./xlsx-package.js";
export {
  readCells,
  sheetNamed,
  withValues,
  cellsIn,
  type Cell,
  type SheetCells,
  type WorkbookCells,
} from "./cells.js";
export { besideRef, cellName, cellOf, insertRowsIn, refsOf, type Ref } from "./formula.js";
export {
  declaredInputs,
  writeSourceList,
  webLink,
  writeSources,
  type Declared,
  type InputBasis,
  type InputDecl,
  type SourcesProblem,
  type SourcesWords,
} from "./sources.js";
export { keepValidations, type RowsInserted } from "./validations.js";
export type { CellValue, Computed, SheetValues } from "./types.js";
export {
  FORMATS,
  isDateFormat,
  polishWorkbook,
  polishedSame,
  type Polished,
  type PolishedSheet,
  type PolishOptions,
} from "./polish.js";
