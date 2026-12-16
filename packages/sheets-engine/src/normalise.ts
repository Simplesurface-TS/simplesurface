/**
 * The engine's private copy of a workbook, with the two load gaps the study found (IronCalc 0.9.1) closed. The copy is
 * only ever read by the engine; the file handed over is the original, stamped (stamp.ts).
 *
 *   - Notes: openpyxl links a sheet's notes by an absolute path (Target="/xl/comments/comment1.xml"), which IronCalc
 *     cannot open (upstream #1693). Notes carry no values, so the copy drops every sheet's link to its notes.
 *   - No styles part: a minimal file without xl/styles.xml does not load at all. The copy gets the smallest valid one.
 */
import { readParts, setText, text, writeParts, type Parts } from "./xlsx-package.js";

const COMMENTS_REL =
  /<Relationship\b[^>]*Type="[^"]*\/relationships\/comments"[^>]*\/>|<Relationship\b[^>]*Type="[^"]*\/relationships\/comments"[^>]*>\s*<\/Relationship>/g;

const MIN_STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const STYLES_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml";
const STYLES_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";

/** What was changed in the copy, for the log ("notes links dropped", "styles part added"). */
export function normaliseForEngine(bytes: Uint8Array): { bytes: Uint8Array; changes: string[] } {
  const parts: Parts = readParts(bytes);
  const changes: string[] = [];
  let notes = 0;
  for (const name of [...parts.keys()]) {
    if (!/^xl\/worksheets\/_rels\/[^/]+\.rels$/.test(name)) continue;
    const xml = text(parts, name)!;
    const next = xml.replace(COMMENTS_REL, () => {
      notes++;
      return "";
    });
    if (next !== xml) setText(parts, name, next);
  }
  if (notes) changes.push(`notes links dropped (${notes})`);
  const rels = text(parts, "xl/_rels/workbook.xml.rels");
  const hasStylesRel = !!rels && /relationships\/styles"/.test(rels);
  if (!hasStylesRel || !parts.has("xl/styles.xml")) {
    if (!parts.has("xl/styles.xml")) setText(parts, "xl/styles.xml", MIN_STYLES);
    if (rels && !hasStylesRel) {
      const ids = new Set([...rels.matchAll(/\sId="([^"]+)"/g)].map((m) => m[1]));
      let n = ids.size + 1;
      while (ids.has(`rId${n}`)) n++;
      setText(
        parts,
        "xl/_rels/workbook.xml.rels",
        rels.replace(
          /<\/Relationships>\s*$/,
          `<Relationship Id="rId${n}" Type="${STYLES_REL}" Target="styles.xml"/></Relationships>`
        )
      );
    }
    const ct = text(parts, "[Content_Types].xml");
    if (ct && !/PartName="\/xl\/styles\.xml"/.test(ct))
      setText(
        parts,
        "[Content_Types].xml",
        ct.replace(
          /<\/Types>\s*$/,
          `<Override PartName="/xl/styles.xml" ContentType="${STYLES_TYPE}"/></Types>`
        )
      );
    changes.push("styles part added");
  }
  return { bytes: changes.length ? writeParts(parts) : bytes, changes };
}
