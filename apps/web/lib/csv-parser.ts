/**
 * Lightweight CSV parser for importing CSV files as table blocks.
 *
 * Handles: quoted fields, commas in quotes, escaped quotes (""),
 * CRLF/LF line endings. Does NOT handle: multi-line quoted fields
 * (rare in market research data), BOM (stripped before parsing).
 */

import type { TableColumn, TableRow } from "@simplesurface/shared";

interface CsvParseResult {
  columns: TableColumn[];
  rows: TableRow[];
}

/** Parse a single CSV line respecting quoted fields. */
function parseLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++; // skip escaped quote
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        fields.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
  }
  fields.push(current.trim());
  return fields;
}

/** Guess column type from a sample of values. */
function guessColumnType(values: string[]): TableColumn["type"] {
  const nonEmpty = values.filter((v) => v.length > 0).slice(0, 20);
  if (nonEmpty.length === 0) return "text";

  const allNumeric = nonEmpty.every((v) => /^-?[\d,]+\.?\d*$/.test(v.replace(/[$€£¥]/g, "")));
  if (!allNumeric) return "text";

  const hasCurrency = nonEmpty.some((v) => /[$€£¥]/.test(v));
  if (hasCurrency) return "currency";

  const hasPercent = nonEmpty.some((v) => v.includes("%"));
  if (hasPercent) return "percentage";

  return "number";
}

/**
 * Parse CSV text into columns and rows suitable for a canvas TableBlockData.
 * First row is treated as the header.
 */
export function parseCsv(text: string): CsvParseResult {
  // Strip BOM
  const clean = text.replace(/^\uFEFF/, "");
  const lines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);

  if (lines.length === 0) return { columns: [], rows: [] };

  const headerFields = parseLine(lines[0]);
  const columns: TableColumn[] = headerFields.map((name, i) => ({
    id: `col_${i}`,
    name: name || `Column ${i + 1}`,
    type: "text" as const,
  }));

  const dataLines = lines.slice(1);
  const rows: TableRow[] = dataLines.map((line, ri) => {
    const fields = parseLine(line);
    const cells: Record<string, string> = {};
    columns.forEach((col, ci) => {
      cells[col.id] = fields[ci] || "";
    });
    return { id: `row_${ri}`, cells };
  });

  // Guess column types from data
  for (let ci = 0; ci < columns.length; ci++) {
    const colValues = rows.map((r) => r.cells[columns[ci].id] || "");
    columns[ci].type = guessColumnType(colValues);
  }

  return { columns, rows };
}
