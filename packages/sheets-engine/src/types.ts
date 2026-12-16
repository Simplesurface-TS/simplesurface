/** A formula cell's computed value: a number, text, a logical value, or an error ("#N/A", "#DIV/0!"). */
export type CellValue = number | string | boolean | { error: string };

/** The computed value of every formula cell, by sheet name and then by cell ("B9"). */
export type SheetValues = Record<string, Record<string, CellValue>>;

/** What the engine made of a workbook: every formula cell's value, or why it could not open the file. */
export type Computed =
  | { ok: true; values: SheetValues; formulas: number; ms: number; normalised: string[] }
  | { ok: false; why: string };
