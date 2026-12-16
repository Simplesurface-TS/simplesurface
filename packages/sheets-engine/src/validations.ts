/**
 * A workbook's data validation rules (a dropdown, "whole number 1 to 3") kept through a re-write by the engine
 * (walk 18 Nov: the maker put one on the scenario cell, and Moe could then change nothing in the file). IronCalc does
 * not write a sheet's `<dataValidations>` back; code puts each sheet's block, as the file had it, into the engine's
 * output, by sheet name, its cells moved down with any rows the change inserted above them.
 *
 * Only the main block is kept this way. A rule Excel stores in the sheet's extension list (`x14:dataValidation`, a list
 * over another sheet) is not: it stays something the engine would drop (cells.ts names its cells).
 */
import { insertRowsIn } from "./formula.js";
import { readParts, sheetsOf, setText, text, writeParts } from "./xlsx-package.js";

/** Rows inserted by a change: `count` rows above row `before` of `sheet`. */
export type RowsInserted = { sheet: string; before: number; count: number };

const BLOCK = /<dataValidations\b[^>]*?(?:\/>|>[\s\S]*?<\/dataValidations>)/;

/** The children a worksheet may hold after `dataValidations` (ECMA-376 CT_Worksheet order). */
const AFTER =
  /<(?:hyperlinks|printOptions|pageMargins|pageSetup|headerFooter|rowBreaks|colBreaks|customProperties|cellWatches|ignoredErrors|smartTags|drawing|legacyDrawing|legacyDrawingHF|drawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/;

/** A row moved down when rows were inserted at or above it. */
const moved = (row: number, ins: RowsInserted[]) =>
  ins.reduce((r, i) => (r >= i.before ? r + i.count : r), row);

/** "B2 C4:C6" with the rows moved. */
function moveSqref(sqref: string, ins: RowsInserted[]): string {
  return sqref.replace(
    /(\$?[A-Za-z]{1,3}\$?)(\d{1,7})/g,
    (_m, col: string, row: string) => `${col}${moved(Number(row), ins)}`
  );
}

/** A rule's formula with references to the sheet moved: those naming a sheet by name, and the sheet's own bare ones. */
function moveFormula(f: string, sheet: string, all: RowsInserted[]): string {
  let out = f;
  for (const i of all) out = insertRowsIn(out, i.sheet, i.before, i.count);
  const own = all.filter((i) => i.sheet.toLowerCase() === sheet.toLowerCase());
  if (!own.length) return out;
  // Bare references (no "!" before, no "(" after: not a function name like LOG10).
  return out
    .split(/("(?:[^"]|"")*")/)
    .map((p, k) =>
      k % 2
        ? p
        : p.replace(
            /(?<![A-Za-z0-9_!.'$])(\$?[A-Za-z]{1,3}\$?)(\d{1,7})(?![\d(A-Za-z_!])/g,
            (_m, col: string, row: string) => `${col}${moved(Number(row), own)}`
          )
    )
    .join("");
}

/** A sheet's block with its cells and formulas moved by the rows inserted. */
function moveBlock(block: string, sheet: string, all: RowsInserted[]): string {
  const own = all.filter((i) => i.sheet.toLowerCase() === sheet.toLowerCase());
  return block
    .replace(/(\ssqref=")([^"]*)(")/g, (_m, a: string, v: string, b: string) =>
      own.length ? `${a}${moveSqref(v, own)}${b}` : `${a}${v}${b}`
    )
    .replace(
      /(<formula[12]\b[^>]*>)([\s\S]*?)(<\/formula[12]>)/g,
      (_m, a: string, v: string, b: string) => `${a}${moveFormula(v, sheet, all)}${b}`
    );
}

/** `xml` with `block` in its place: replacing one the sheet has, else before the first child that follows it. */
function putBlock(xml: string, block: string): string {
  if (BLOCK.test(xml)) return xml.replace(BLOCK, () => block);
  const after = AFTER.exec(xml);
  if (after) return `${xml.slice(0, after.index)}${block}${xml.slice(after.index)}`;
  const end = xml.lastIndexOf("</worksheet>");
  return end < 0 ? xml : `${xml.slice(0, end)}${block}${xml.slice(end)}`;
}

/**
 * The engine's output (`after`) with each sheet's data validation block as `before` had it, its rows moved by `inserted`.
 * A sheet `before` had no rules on is left as the engine wrote it; `after` comes back unchanged when nothing is kept.
 */
export function keepValidations(
  before: Uint8Array,
  after: Uint8Array,
  inserted: RowsInserted[] = []
): Uint8Array {
  const old = readParts(before);
  const blocks = new Map<string, string>();
  for (const s of sheetsOf(old)) {
    const b = BLOCK.exec(text(old, s.part) ?? "")?.[0];
    if (b) blocks.set(s.name.toLowerCase(), moveBlock(b, s.name, inserted));
  }
  if (!blocks.size) return after;
  const parts = readParts(after);
  let changed = false;
  for (const s of sheetsOf(parts)) {
    const block = blocks.get(s.name.toLowerCase());
    const xml = text(parts, s.part);
    if (!block || !xml) continue;
    const next = putBlock(xml, block);
    if (next !== xml) {
      setText(parts, s.part, next);
      changed = true;
    }
  }
  return changed ? writeParts(parts) : after;
}
