/**
 * XLSX source-id custom XML — Sprint 16 §3.11.
 *
 * Tests the build/parse round-trip + edge cases. The actual zip
 * manipulation that attaches the part to a .xlsx is out of scope for
 * Phase 1; this is just the XML payload helper that Phase 2's writer
 * adapter consumes.
 */

import { describe, expect, it } from "vitest";

import {
  _quoteSheetIfNeeded,
  _unquoteSheet,
  buildSourceIdXml,
  parseSourceIdXml,
  type SourceIdMapping,
} from "../source-id-xml.js";

describe("buildSourceIdXml", () => {
  it("emits a valid empty document when no mappings are given", () => {
    const xml = buildSourceIdXml([]);
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<blitzSources xmlns="http://simplesurface.io/blitz/v1/sources">');
    expect(xml).toContain("</blitzSources>");
    // Empty doc — no <cell> elements
    expect(xml).not.toContain("<cell");
  });

  it("skips cells with no source ids (no provenance to record)", () => {
    const xml = buildSourceIdXml([
      { cellRef: "Sheet1!A1", sourceIds: [] },
      { cellRef: "Sheet1!B2", sourceIds: ["src-1"] },
    ]);
    expect(xml).not.toContain("A1");
    expect(xml).toContain("B2");
  });

  it("emits one <cell> per mapping with one <source> per source id", () => {
    const xml = buildSourceIdXml([
      {
        cellRef: "Forecast!D14",
        sourceIds: ["uuid-a", "uuid-b", "uuid-c"],
      },
    ]);
    expect(xml).toContain('<cell ref="Forecast!D14">');
    expect(xml).toContain('<source id="uuid-a"/>');
    expect(xml).toContain('<source id="uuid-b"/>');
    expect(xml).toContain('<source id="uuid-c"/>');
  });
});

describe("parseSourceIdXml", () => {
  it("parses the round-trip of buildSourceIdXml", () => {
    const original: SourceIdMapping[] = [
      {
        cellRef: "MarketSizing!B7",
        sourceIds: ["s-uuid-1", "s-uuid-2"],
      },
      {
        cellRef: "MarketSizing!C7",
        sourceIds: ["s-uuid-3"],
      },
    ];
    const xml = buildSourceIdXml(original);
    const parsed = parseSourceIdXml(xml);
    expect(parsed).toEqual(original);
  });

  it("returns an empty array for an empty document", () => {
    const xml = buildSourceIdXml([]);
    expect(parseSourceIdXml(xml)).toEqual([]);
  });

  it("preserves source-id order within a cell", () => {
    const original: SourceIdMapping[] = [
      {
        cellRef: "Sheet1!A1",
        sourceIds: ["z", "a", "m"],
      },
    ];
    const parsed = parseSourceIdXml(buildSourceIdXml(original));
    expect(parsed[0].sourceIds).toEqual(["z", "a", "m"]);
  });

  it("preserves cell order across the document", () => {
    const original: SourceIdMapping[] = [
      { cellRef: "S!A1", sourceIds: ["1"] },
      { cellRef: "S!B1", sourceIds: ["2"] },
      { cellRef: "S!C1", sourceIds: ["3"] },
    ];
    const parsed = parseSourceIdXml(buildSourceIdXml(original));
    expect(parsed.map((m) => m.cellRef)).toEqual(["S!A1", "S!B1", "S!C1"]);
  });

  it("throws on missing root element", () => {
    expect(() => parseSourceIdXml("<wrongRoot/>")).toThrow(/missing_root/);
  });

  it("throws on wrong namespace", () => {
    const wrongNs = `<?xml version="1.0"?><blitzSources xmlns="http://other/ns"><cell ref="A!1"><source id="x"/></cell></blitzSources>`;
    expect(() => parseSourceIdXml(wrongNs)).toThrow(/wrong_namespace/);
  });

  it("throws on <cell> without ref attribute", () => {
    const bad = `<?xml version="1.0"?><blitzSources xmlns="http://simplesurface.io/blitz/v1/sources"><cell><source id="x"/></cell></blitzSources>`;
    expect(() => parseSourceIdXml(bad)).toThrow(/cell_missing_ref/);
  });

  it("throws on <source> without id attribute", () => {
    const bad = `<?xml version="1.0"?><blitzSources xmlns="http://simplesurface.io/blitz/v1/sources"><cell ref="A!1"><source/></cell></blitzSources>`;
    expect(() => parseSourceIdXml(bad)).toThrow(/source_missing_id/);
  });
});

describe("XML escaping", () => {
  it("escapes special characters in source ids on build", () => {
    const xml = buildSourceIdXml([{ cellRef: "S!A1", sourceIds: [`evil"id&<>`] }]);
    // The raw string must NOT appear unescaped — it would break the XML
    expect(xml).not.toContain(`evil"id&<>`);
    expect(xml).toContain(`evil&quot;id&amp;&lt;&gt;`);
  });

  it("round-trips special-character source ids cleanly", () => {
    const original: SourceIdMapping[] = [
      { cellRef: "S!A1", sourceIds: [`"quoted"`, `<tag>`, `&amp;`] },
    ];
    const parsed = parseSourceIdXml(buildSourceIdXml(original));
    expect(parsed).toEqual(original);
  });
});

describe("sheet-name quoting", () => {
  it("does not quote bare alphanumeric sheet names", () => {
    expect(_quoteSheetIfNeeded("Sheet1!A1")).toBe("Sheet1!A1");
    expect(_quoteSheetIfNeeded("MarketSizing!B7")).toBe("MarketSizing!B7");
    expect(_quoteSheetIfNeeded("data_v1!C3")).toBe("data_v1!C3");
  });

  it("quotes sheet names containing spaces", () => {
    expect(_quoteSheetIfNeeded("Sheet 2!A1")).toBe("'Sheet 2'!A1");
  });

  it("quotes sheet names containing punctuation", () => {
    expect(_quoteSheetIfNeeded("Q1-2026!A1")).toBe("'Q1-2026'!A1");
  });

  it("quotes sheet names with leading digits", () => {
    expect(_quoteSheetIfNeeded("2026Plan!A1")).toBe("'2026Plan'!A1");
  });

  it("doubles embedded single quotes per XLSX convention", () => {
    expect(_quoteSheetIfNeeded("It's mine!A1")).toBe("'It''s mine'!A1");
  });

  it("passes through already-quoted sheet names unchanged", () => {
    expect(_quoteSheetIfNeeded("'Sheet 2'!A1")).toBe("'Sheet 2'!A1");
  });

  it("handles refs with no sheet prefix (cell-only)", () => {
    expect(_quoteSheetIfNeeded("A1")).toBe("A1");
  });

  it("inverse: unquotes sheet name + un-doubles embedded singles", () => {
    expect(_unquoteSheet("'Sheet 2'!A1")).toBe("Sheet 2!A1");
    expect(_unquoteSheet("'It''s mine'!A1")).toBe("It's mine!A1");
    expect(_unquoteSheet("Sheet1!A1")).toBe("Sheet1!A1");
  });

  it("round-trips a sheet-name-with-space cellRef through build/parse", () => {
    const original: SourceIdMapping[] = [{ cellRef: "Sheet 2!B5", sourceIds: ["s-uuid-1"] }];
    const parsed = parseSourceIdXml(buildSourceIdXml(original));
    expect(parsed).toEqual(original);
  });
});
