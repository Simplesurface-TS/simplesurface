/**
 * The lossless stamp (study §8, spiked in stamp_values.py): the engine's computed values are written into the formula
 * cells of the ORIGINAL package. Every other part goes back byte for byte, and a formula keeps its text, so charts, data
 * validation, notes and anything else the engine could not write survive. Only the sheets whose formula cells get a
 * value change, and workbook.xml when its "recalculate on open" flag is dropped (below).
 */
import {
  CELL,
  attr,
  escapeXml,
  readParts,
  setText,
  sheetsOf,
  text,
  writeParts,
} from "./xlsx-package.js";
import type { CellValue, SheetValues } from "./types.js";

export type Stamped = {
  bytes: Uint8Array;
  /** Formula cells that now carry their value. */
  stamped: number;
  /** Of them, cells whose value is an error (#N/A, #DIV/0!...). */
  errors: number;
  /** Formula cells left as they were: no value for them, or held back by `skip`. */
  left: number;
  /** The parts that changed. */
  changed: string[];
};

/** The XML of a value: its `t` attribute (none for a number) and the text of its `<v>`. */
function encode(v: CellValue): { t: string | null; v: string } | null {
  if (typeof v === "boolean") return { t: "b", v: v ? "1" : "0" };
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return { t: "e", v: "#NUM!" };
    return { t: null, v: String(v) };
  }
  if (typeof v === "string") return { t: "str", v: escapeXml(v) };
  if (v && typeof v === "object" && typeof v.error === "string")
    return { t: "e", v: escapeXml(v.error) };
  return null;
}

/**
 * Writes `values` into the formula cells of `bytes`. `skip` names cells ("Sheet!B9") whose engine value is not trusted
 * (the engine and a second calculation disagree): such a cell, like one with no value, keeps its formula with no
 * stored result. When every formula cell got its value, the workbook's `fullCalcOnLoad` flag is dropped: every value it
 * stores is now a true one (Excel still recalculates on open a file whose calcId is older than its own engine, which
 * every script-written file's is). With a cell left, the flag stays, so Excel and OnlyOffice compute that cell on open.
 */
export function stampValues(
  bytes: Uint8Array,
  values: SheetValues,
  skip: ReadonlySet<string> = new Set()
): Stamped {
  const parts = readParts(bytes);
  const original = new Map(parts);
  let stamped = 0;
  let errors = 0;
  let left = 0;
  for (const sheet of sheetsOf(parts)) {
    const xml = text(parts, sheet.part);
    if (xml === null) continue;
    const cells = values[sheet.name] ?? {};
    let touched = false;
    const next = xml.replace(CELL, (whole, attrs: string, inner: string | undefined) => {
      if (inner === undefined || !/<f\b/.test(inner)) return whole;
      const ref = attr(attrs, "r");
      const value = ref ? cells[ref] : undefined;
      const enc = value === undefined ? null : encode(value);
      // The formula stays; the old value (an empty <v></v>, a fake 0, or a stale one) goes.
      const body = inner.replace(/<v\b[^>]*\/>|<v\b[^>]*>[\s\S]*?<\/v>/g, "");
      const fEnd = /<f\b[^>]*\/>|<f\b[^>]*>[\s\S]*?<\/f>/.exec(body);
      if (!fEnd) return whole;
      if (!ref || !enc || skip.has(`${sheet.name}!${ref}`)) {
        // No true value for this cell: it keeps its formula and loses any value the script stored (xlsxwriter's 0),
        // so a reader sees a formula with no result, never a made-up one.
        left++;
        if (body === inner) return whole;
        touched = true;
        return `<c${attrs.replace(/\st="[^"]*"/, "")}>${body}</c>`;
      }
      // The new value follows the formula, where CT_Cell puts it (f, v, is, extLst).
      const at = fEnd.index + fEnd[0].length;
      const withV = `${body.slice(0, at)}<v>${enc.v}</v>${body.slice(at)}`;
      const a = attrs.replace(/\st="[^"]*"/, "") + (enc.t ? ` t="${enc.t}"` : "");
      stamped++;
      if (enc.t === "e") errors++;
      touched = true;
      return `<c${a}>${withV}</c>`;
    });
    if (touched) setText(parts, sheet.part, next);
  }
  // Nothing stamped: the file goes back exactly as it came (no half-cleaned values either).
  if (!stamped) return { bytes, stamped, errors, left, changed: [] };
  const wb = left ? null : text(parts, "xl/workbook.xml");
  if (wb && /\sfullCalcOnLoad="(1|true)"/.test(wb))
    setText(parts, "xl/workbook.xml", wb.replace(/\sfullCalcOnLoad="(1|true)"/, ""));
  const changed = [...parts.keys()].filter((n) => parts.get(n) !== original.get(n));
  if (!changed.length) return { bytes, stamped, errors, left, changed };
  return { bytes: writeParts(parts), stamped, errors, left, changed };
}
