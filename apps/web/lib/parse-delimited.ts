/**
 * Parse CSV / TSV text into rows of cells, for the read-only plain-file viewer.
 *
 * Cells come back as the exact text written in the file: nothing is turned into a number or a date, so "1,250.00" or
 * "007" shows as it was typed. Handles quoted cells (with the delimiter, line breaks or doubled quotes inside),
 * CRLF / LF / CR line endings, a leading byte-order mark, and blank lines (skipped).
 */
export function parseDelimited(text: string, delimiter: string = ","): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  // A cell that was opened with a quote, even if it ended up empty ("" on its own line is a real cell).
  let quoted = false;

  const endField = () => {
    row.push(field);
    field = "";
    quoted = false;
  };
  const endRow = () => {
    const wasQuoted = quoted;
    endField();
    const blankLine = row.length === 1 && row[0]!.trim() === "" && !wasQuoted;
    if (!blankLine) rows.push(row);
    row = [];
  };

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "" && !quoted) {
      inQuotes = true;
      quoted = true;
    } else if (ch === delimiter) {
      endField();
    } else if (ch === "\n") {
      endRow();
    } else if (ch === "\r") {
      if (src[i + 1] === "\n") i++;
      endRow();
    } else {
      field += ch;
    }
  }

  // The last line has no line ending.
  if (field !== "" || row.length > 0 || quoted) {
    const wasQuoted = quoted;
    row.push(field);
    const blankLine = row.length === 1 && row[0]!.trim() === "" && !wasQuoted;
    if (!blankLine) rows.push(row);
  }
  return rows;
}
