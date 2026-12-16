/**
 * XLSX custom XML part — Sprint 16 §3.11.
 *
 * When a skill writes an XLSX artifact, each cell whose value derives
 * from a workspace source must carry the source id(s) so the citation
 * pill (web UI) can resolve provenance after download/edit/re-upload.
 *
 * XLSX preserves "custom XML parts" — payloads in `customXml/itemN.xml`
 * referenced via `_rels/.rels`. Excel + OnlyOffice + Google Sheets
 * round-trip them unchanged when they don't recognize the schema.
 *
 * Schema (Blitz v1):
 *
 *   <?xml version="1.0" encoding="UTF-8"?>
 *   <blitzSources xmlns="http://simplesurface.io/blitz/v1/sources">
 *     <cell ref="Sheet1!B5">
 *       <source id="01234567-..."/>
 *       <source id="89abcdef-..."/>
 *     </cell>
 *     <cell ref="Forecast!D14">
 *       <source id="..."/>
 *     </cell>
 *   </blitzSources>
 *
 * `ref` shape: `<sheetName>!<cellRef>`. `<sheetName>` may contain
 * spaces (Excel quotes them inline as `'Sheet 2'!B5` — we accept both
 * forms; the parser strips outer single quotes).
 *
 * Phase 1 ships the build/parse helpers + tests. Phase 2's first
 * skill (Market Sizing) wires the helper into its XLSX writer
 * adapter at the cell-emit call site; this file does NOT do the zip
 * manipulation — it builds the XML payload only. Whatever XLSX
 * library the writer uses (likely `exceljs`) takes the string and
 * adds it as a custom-xml-part on save.
 *
 * The reader is the citation pill UI in apps/web — not implemented
 * here. The parser exists for round-trip tests + future server-side
 * provenance recovery from analyst-uploaded files (Sprint 18+).
 */

const NS = "http://simplesurface.io/blitz/v1/sources";

export interface SourceIdMapping {
  /**
   * `<sheetName>!<cellRef>` with raw sheet name. The build step quotes
   * sheet names containing spaces or punctuation per the XLSX
   * convention; the parser unquotes them.
   */
  cellRef: string;
  /**
   * UUIDs of workspace_sources rows. Order is preserved through the
   * round-trip; downstream UI may sort by `[N]` numbering separately.
   */
  sourceIds: string[];
}

// ────────────────────────────────────────────────────────────────
// Build
// ────────────────────────────────────────────────────────────────

/**
 * Produce the customXml/item.xml payload as a string. Empty mappings
 * still produce a valid (empty) document — the writer adapter can
 * always attach the part unconditionally.
 */
export function buildSourceIdXml(mappings: SourceIdMapping[]): string {
  const lines: string[] = [`<?xml version="1.0" encoding="UTF-8"?>`];
  lines.push(`<blitzSources xmlns="${NS}">`);
  for (const m of mappings) {
    if (m.sourceIds.length === 0) continue; // skip empty cells (no provenance to record)
    lines.push(`  <cell ref="${escapeAttr(quoteSheetIfNeeded(m.cellRef))}">`);
    for (const sid of m.sourceIds) {
      lines.push(`    <source id="${escapeAttr(sid)}"/>`);
    }
    lines.push(`  </cell>`);
  }
  lines.push(`</blitzSources>`);
  return lines.join("\n");
}

// ────────────────────────────────────────────────────────────────
// Parse
// ────────────────────────────────────────────────────────────────

/**
 * Inverse of `buildSourceIdXml`. Tolerant of whitespace differences
 * + attribute ordering. Returns mappings in document order.
 *
 * Throws on:
 *   - missing `<blitzSources>` root
 *   - wrong namespace
 *   - malformed `<cell>` (no `ref` attr) or `<source>` (no `id` attr)
 */
export function parseSourceIdXml(xml: string): SourceIdMapping[] {
  // Quick namespace + root sanity check
  const rootMatch = /<blitzSources\b[^>]*>/.exec(xml);
  if (!rootMatch) {
    throw new Error("source_id_xml_missing_root");
  }
  const nsMatch = /xmlns\s*=\s*"([^"]+)"/.exec(rootMatch[0]);
  if (!nsMatch || nsMatch[1] !== NS) {
    throw new Error("source_id_xml_wrong_namespace");
  }

  const mappings: SourceIdMapping[] = [];
  // Match each <cell ref="..."> ... </cell> block
  const cellRe = /<cell\b([^>]*)>([\s\S]*?)<\/cell>/g;
  let cellMatch: RegExpExecArray | null;
  while ((cellMatch = cellRe.exec(xml)) !== null) {
    const attrs = cellMatch[1];
    const inner = cellMatch[2];
    const refMatch = /ref\s*=\s*"([^"]*)"/.exec(attrs);
    if (!refMatch) {
      throw new Error("source_id_xml_cell_missing_ref");
    }
    const rawRef = unescapeAttr(refMatch[1]);
    const sourceIds: string[] = [];
    const sourceRe = /<source\b([^/>]*)\/?>/g;
    let sm: RegExpExecArray | null;
    while ((sm = sourceRe.exec(inner)) !== null) {
      const idMatch = /id\s*=\s*"([^"]*)"/.exec(sm[1]);
      if (!idMatch) {
        throw new Error("source_id_xml_source_missing_id");
      }
      sourceIds.push(unescapeAttr(idMatch[1]));
    }
    mappings.push({ cellRef: unquoteSheet(rawRef), sourceIds });
  }
  return mappings;
}

// ────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unescapeAttr(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

/**
 * Quote sheet name if it contains characters Excel would otherwise
 * misparse (space, punctuation, leading digit). The XLSX convention
 * is `'Sheet 2'!B5`. Bare alphanumerics need no quoting.
 */
function quoteSheetIfNeeded(cellRef: string): string {
  const bang = cellRef.indexOf("!");
  if (bang < 0) return cellRef;
  const sheet = cellRef.slice(0, bang);
  const rest = cellRef.slice(bang);
  // Already quoted — pass through
  if (sheet.startsWith("'") && sheet.endsWith("'")) return cellRef;
  // Pure alphanumeric + underscore + leading letter — safe unquoted
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet)) return cellRef;
  // Otherwise wrap in single quotes; embedded ' is doubled per XLSX
  return `'${sheet.replace(/'/g, "''")}'${rest}`;
}

/**
 * Inverse — strip outer single quotes from sheet name + un-double
 * embedded ones.
 */
function unquoteSheet(cellRef: string): string {
  const bang = cellRef.indexOf("!");
  if (bang < 0) return cellRef;
  const sheet = cellRef.slice(0, bang);
  const rest = cellRef.slice(bang);
  if (!sheet.startsWith("'") || !sheet.endsWith("'")) return cellRef;
  const inner = sheet.slice(1, -1).replace(/''/g, "'");
  return `${inner}${rest}`;
}

/**
 * Test-only — exposed for unit tests to verify quoting in isolation.
 */
export const _quoteSheetIfNeeded = quoteSheetIfNeeded;
export const _unquoteSheet = unquoteSheet;
