/**
 * Filing (LEAD-CONTRACT.md Appendix F): every top-level block an op inserts carries `moeFiling=<filing id>`; undo removes
 * exactly those blocks and puts a filled placeholder back.
 */
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { applyMarkdownEdit, deriveSnapshot, emptyStateUpdate } from "../yjs.js";
import { applySectionOps, filingBlocksJSON, removeFilingBlocks } from "../sections.js";
import { documentMap, type JNode } from "../map.js";
import { FILING_ATTR } from "../ids.js";

const BASE = [
  "# Report",
  "",
  "## 1 · Market size",
  "",
  "Old paragraph.",
  "",
  "## 2 · Prices",
  "",
  "To come",
  "",
  "## Sources",
  "",
  "1. [Src one](https://one.com/a) — https://one.com/a",
  "",
].join("\n");

function docOf(md: string): Y.Doc {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, applyMarkdownEdit(emptyStateUpdate(), "replace", md));
  return ydoc;
}
const jsonOf = (ydoc: Y.Doc) => deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json;
const blocksOf = (ydoc: Y.Doc) => (jsonOf(ydoc).content ?? []) as JNode[];
const section = (ydoc: Y.Doc, title: string) =>
  documentMap(jsonOf(ydoc)).sections.find((s) => s.title === title)!;
const marks = (ydoc: Y.Doc) => blocksOf(ydoc).map((b) => b.attrs?.[FILING_ATTR] ?? null);

describe("section ops with a filing mark", () => {
  it("marks every block an append or insert adds, and nothing else", () => {
    const ydoc = docOf(BASE);
    const market = section(ydoc, "1 · Market size");
    const r = applySectionOps(ydoc, [
      {
        kind: "append_to_section",
        sid: market.sid,
        expectHash: market.hash,
        markdown: "New paragraph.\n\n- a list",
        mark: "fil-1",
      },
      { kind: "insert_end", markdown: "## 3 · Suppliers\n\nSupplier text.", mark: "fil-1" },
    ]);
    expect(r.every((x) => x.ok)).toBe(true);
    expect(marks(ydoc)).toEqual([
      null, // title
      null, // ## 1
      null, // old paragraph
      "fil-1",
      "fil-1",
      null, // ## 2
      null, // To come
      "fil-1", // ## 3
      "fil-1",
      null, // ## Sources
      null,
    ]);
    expect(filingBlocksJSON(jsonOf(ydoc), "fil-1")).toEqual([3, 4, 7, 8]);
  });

  it("a placeholder fill (replace) marks the new body; the heading and a kept block are not marked", () => {
    const ydoc = docOf(BASE);
    const prices = section(ydoc, "2 · Prices");
    applySectionOps(ydoc, [
      {
        kind: "replace_section",
        sid: prices.sid,
        expectHash: prices.hash,
        markdown: "Price text.",
        mark: "fil-2",
      },
    ]);
    const blocks = blocksOf(ydoc);
    // 0 title, 1 ## 1, 2 old paragraph, 3 ## 2 Prices, 4 its new body.
    expect(blocks[3]!.type).toBe("heading");
    expect(blocks[3]!.attrs?.[FILING_ATTR] ?? null).toBeNull();
    expect(blocks[4]!.attrs?.[FILING_ATTR]).toBe("fil-2");
    // A replace that keeps a block and adds one marks only the added one.
    const market = section(ydoc, "1 · Market size");
    applySectionOps(ydoc, [
      {
        kind: "replace_section",
        sid: market.sid,
        expectHash: market.hash,
        markdown: "Old paragraph.\n\nAdded paragraph.",
        mark: "fil-3",
      },
    ]);
    expect(marks(ydoc).slice(1, 4)).toEqual([null, null, "fil-3"]);
  });

  it("the mark survives a hash: a marked block hashes like an unmarked one", () => {
    const a = docOf(BASE);
    const b = docOf(BASE);
    const m = section(a, "1 · Market size");
    applySectionOps(a, [
      { kind: "append_to_section", sid: m.sid, expectHash: m.hash, markdown: "X.", mark: "f" },
    ]);
    // Each doc has its own random ids: address b's section by its own sid.
    const mb = documentMap(jsonOf(b)).sections[1]!;
    applySectionOps(b, [
      { kind: "append_to_section", sid: mb.sid, expectHash: mb.hash, markdown: "X." },
    ]);
    expect(section(a, "1 · Market size").hash).toBe(section(b, "1 · Market size").hash);
  });
});

describe("removeFilingBlocks (undo)", () => {
  it("removes exactly the marked blocks, keeps later filings and analyst text, restores the placeholder", () => {
    const ydoc = docOf(BASE);
    const market = section(ydoc, "1 · Market size");
    const prices = section(ydoc, "2 · Prices");
    applySectionOps(ydoc, [
      {
        kind: "append_to_section",
        sid: market.sid,
        expectHash: market.hash,
        markdown: "Filed one.",
        mark: "fil-1",
      },
      {
        kind: "replace_section",
        sid: prices.sid,
        expectHash: prices.hash,
        markdown: "Filled prices.",
        mark: "fil-1",
      },
    ]);
    // A later filing and an analyst edit in the same sections.
    const m2 = section(ydoc, "1 · Market size");
    applySectionOps(ydoc, [
      {
        kind: "append_to_section",
        sid: m2.sid,
        expectHash: m2.hash,
        markdown: "Filed two.",
        mark: "fil-2",
      },
    ]);
    const before = ydoc.getXmlFragment("default").toArray();

    const r = removeFilingBlocks(ydoc, "fil-1", [{ sid: prices.sid, markdown: "To come" }]);
    expect(r).toEqual({ removed: 2, restored: [prices.sid] });
    const texts = blocksOf(ydoc).map((b) =>
      (b.content ?? []).map((c) => (c as { text?: string }).text ?? "").join("")
    );
    expect(texts).toEqual([
      "Report",
      "1 · Market size",
      "Old paragraph.",
      "Filed two.",
      "2 · Prices",
      "To come",
      "Sources",
      "",
    ]);
    // Untouched elements are the same Y objects (CRDT-friendly: no whole-document rewrite).
    const after = ydoc.getXmlFragment("default").toArray();
    expect(after[0]).toBe(before[0]);
    expect(after[3]).toBe(before[4]); // "Filed two."
    expect(marks(ydoc)).toEqual([null, null, null, "fil-2", null, null, null, null]);
  });

  it("a filed append sets a headline only where there is none; undo takes off the ones still as Moe wrote them", () => {
    const ydoc = docOf(BASE);
    const market = section(ydoc, "1 · Market size");
    const prices = section(ydoc, "2 · Prices");
    applySectionOps(ydoc, [
      {
        kind: "append_to_section",
        sid: market.sid,
        expectHash: market.hash,
        markdown: "Filed.",
        mark: "fil-1",
        headline: "The market grew",
      },
    ]);
    expect(section(ydoc, "1 · Market size").headline).toBe("The market grew");
    // The hash ignores headlines: the section did not read as "changed" for the next op.
    applySectionOps(ydoc, [
      {
        kind: "replace_section",
        sid: prices.sid,
        expectHash: prices.hash,
        markdown: "Prices rose.",
        mark: "fil-1",
        headline: "Prices rose",
      },
    ]);
    expect(section(ydoc, "2 · Prices").headline).toBe("Prices rose");
    // A second filing never replaces a headline that is there.
    const m2 = section(ydoc, "1 · Market size");
    applySectionOps(ydoc, [
      {
        kind: "append_to_section",
        sid: m2.sid,
        expectHash: m2.hash,
        markdown: "More.",
        headline: "Other",
      },
    ]);
    expect(section(ydoc, "1 · Market size").headline).toBe("The market grew");
    removeFilingBlocks(
      ydoc,
      "fil-1",
      [],
      [
        { sid: market.sid, headline: "The market grew" },
        { sid: prices.sid, headline: "Not what it says now" },
      ]
    );
    expect(section(ydoc, "1 · Market size").headline).toBeNull();
    expect(section(ydoc, "2 · Prices").headline).toBe("Prices rose");
  });

  it("does not put a placeholder back when the section still has a body, and is a no-op for an unknown id", () => {
    const ydoc = docOf(BASE);
    const market = section(ydoc, "1 · Market size");
    expect(removeFilingBlocks(ydoc, "nope", [{ sid: market.sid, markdown: "To come" }])).toEqual({
      removed: 0,
      restored: [],
    });
    expect(blocksOf(ydoc)).toHaveLength(7);
  });
});
