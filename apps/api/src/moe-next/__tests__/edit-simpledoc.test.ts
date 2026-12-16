import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  applyBlockOps,
  applyInverseOps,
  applyMarkdownEdit,
  blockIdOf,
  deriveSnapshot,
  docToMarkdown,
  emptyStateUpdate,
  ensureYIds,
  resolveDocCitations,
  type BlockOp,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import { addPassage, newEvidence, webSource } from "../evidence.js";
import {
  docFigures,
  editAsk,
  editSummary,
  idIn,
  lookView,
  partOf,
  prepareEditMarkdown,
  selectionView,
  splitMixedGroups,
  whatOf,
} from "../edit-simpledoc.js";

const DOC = [
  "# EV Report",
  "",
  "Opening line.",
  "",
  "## Market size",
  "",
  "The market reached $16.1B in 2024 [1].",
  "",
  "Growth was steady.",
  "",
  "## Pricing",
  "",
  "Prices fell 12% [1].",
  "",
  "## Sources",
  "",
  "1. [Tracker](https://tracker.example.com/ev) — https://tracker.example.com/ev",
  "",
].join("\n");

function docOf(md = DOC): { ydoc: Y.Doc; json: SimpleDocJSON } {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, applyMarkdownEdit(emptyStateUpdate(), "replace", md));
  ensureYIds(ydoc);
  return { ydoc, json: deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json };
}

type B = { type: string; attrs?: Record<string, unknown>; content?: B[]; text?: string };
const plain = (b: B): string => (b.text ?? "") + (b.content ?? []).map(plain).join("");
const idOf = (json: SimpleDocJSON, start: string) =>
  blockIdOf(((json.content ?? []) as B[]).find((b) => plain(b).startsWith(start))!)!;

describe("edit_simpledoc: the arguments", () => {
  it("reads look or ops, and says what is wrong otherwise", () => {
    expect(editAsk({ look: "2" })).toEqual({ kind: "look", look: "2" });
    expect(editAsk({ ops: [{ op: "delete", id: "abc" }] })).toMatchObject({ kind: "ops" });
    expect(editAsk({})).toMatchObject({ kind: "wrong" });
    expect(editAsk({ look: "2", ops: [{ op: "delete", id: "a" }] })).toMatchObject({
      kind: "wrong",
    });
    expect(editAsk({ ops: [{ op: "replace", id: "a" }] })).toMatchObject({ kind: "wrong" });
    expect(editAsk({ ops: [{ op: "move", id: "a" }] })).toMatchObject({ kind: "wrong" });
    expect(editAsk({ ops: [{ op: "rename", id: "a" }] })).toMatchObject({ kind: "wrong" });
  });

  it("takes a code from a whole handle", () => {
    const known = new Set(["ab12cd34ef"]);
    expect(idIn("ab12cd34ef", known)).toBe("ab12cd34ef");
    expect(idIn("[p·ab12cd34ef]", known)).toBe("ab12cd34ef");
    expect(idIn("[part 2 · h2·ab12cd34ef]", known)).toBe("ab12cd34ef");
    expect(idIn("top", known)).toBe("top");
  });
});

describe("edit_simpledoc: look", () => {
  it("shows a part's blocks with their codes and its own sources as [D n]", () => {
    const { json } = docOf();
    const view = lookView({ json, title: "EV Report", look: "1" });
    expect(view.text).toContain('The simpledoc "EV Report", part 1 · Market size.');
    const market = idOf(json, "The market");
    expect(view.text).toContain(`[p·${market}] The market reached $16.1B in 2024 [D1].`);
    expect(view.text).toMatch(/\[part 1 · h2·[a-z0-9]{10}\] ## Market size/);
    expect(view.text).not.toContain("Prices fell");
    expect(view.text).toContain("Its sources: [D1] Tracker (tracker.example.com).");
    expect([...view.shown.keys()]).toContain(market);
    expect(view.shown.has(idOf(json, "Prices"))).toBe(false);
  });

  it("finds a part by its title; all of it; and names the parts when none matches", () => {
    const { json } = docOf();
    expect(lookView({ json, title: "T", look: "pricing" }).text).toContain("Prices fell 12% [D1].");
    const all = lookView({ json, title: "T", look: "all" });
    expect(all.text).toContain("Opening line.");
    expect(all.text).not.toContain("## Sources");
    const none = lookView({ json, title: "T", look: "Churn" });
    expect(none.text).toBe(
      'There is no part "Churn". The parts are: 1 · Market size; 2 · Pricing.'
    );
    expect(none.shown.size).toBe(0);
  });

  it("the selection shows only the selected blocks, with their codes", () => {
    const { json } = docOf();
    const view = selectionView({ json, title: "EV Report", blockIds: [idOf(json, "Growth")] })!;
    expect(view.text).toContain("The analyst selected text");
    expect(view.text).toContain("Growth was steady.");
    expect(view.text).not.toContain("The market reached");
    expect(view.shown.size).toBe(1);
  });

  it("says where a block is, by the part's title as the simpledoc shows it (never the map's number)", () => {
    const { json } = docOf();
    // Staging 12 Nov, thread 8fbc4efa: "Rewrote a paragraph in part 2.2 · Growth drivers" named a number the page never shows.
    expect(partOf(json, idOf(json, "Prices")).where).toBe("“Pricing”");
    expect(partOf(json, idOf(json, "Prices")).number).toBe("2");
    expect(partOf(json, idOf(json, "Opening")).where).toBe("the title");
  });
});

describe("edit_simpledoc: [D n] and new figures", () => {
  const evidence = () => {
    const ev = newEvidence();
    const s1 = webSource(ev, { url: "https://new.example.com/ev", title: "EV 2025" });
    addPassage(ev, s1, "The market reached $18.2B in 2025.");
    return ev;
  };

  it("a figure the simpledoc held with that citation is kept; a new figure behind a [D n] is left out", () => {
    const { json } = docOf();
    const prep = (markdown: string) =>
      prepareEditMarkdown({
        markdown,
        ev: newEvidence(),
        question: null,
        doc: docFigures(json),
        known: new Set([1]),
      });
    const kept = prep("The market hit $16.1B in 2024 [D1], a record.");
    expect(kept.markdown).toBe("The market hit $16.1B in 2024 [D1], a record.");
    expect(kept.leftOut).toEqual([]);
    const misuse = prep("The market hit $20.4B in 2024 [D1]. Growth was steady.");
    expect(misuse.markdown).not.toContain("$20.4B");
    expect(misuse.markdown).toContain("Growth was steady.");
    expect(misuse.leftOut.length).toBe(1);
    // A bare [1] Moe copied is read as the simpledoc's own source.
    expect(prep("It reached $16.1B in 2024 [1].").markdown).toBe("It reached $16.1B in 2024 [D1].");
  });

  it("a new figure with a source id Moe read goes in, numbered for the write", () => {
    const { json } = docOf();
    const out = prepareEditMarkdown({
      markdown: "The market reached $18.2B in 2025 [S1.1], up from $16.1B [D1, S1].",
      ev: evidence(),
      question: null,
      doc: docFigures(json),
      known: new Set([1]),
    });
    expect(out.markdown).toContain("$18.2B in 2025 [1]");
    expect(out.markdown).toContain("[D1][1]");
    expect(out.sources).toEqual([
      { localN: 1, title: "EV 2025", url: "https://new.example.com/ev" },
    ]);
    // After the write numbers the new source (2), [D1] goes back to [1] and the groups join.
    expect(resolveDocCitations(out.markdown.replace(/\[1\]/g, "[2]"), new Set([1]))).toContain(
      "$16.1B [1, 2]"
    );
  });

  it("splits a group that mixes the simpledoc's sources with new ones", () => {
    expect(splitMixedGroups("x [D3, S2] y [S1, S2] z [D1, D2]")).toBe(
      "x [D3][S2] y [S1, S2] z [D1, D2]"
    );
  });
});

describe("edit_simpledoc: the line", () => {
  it("counts what changed, by part", () => {
    expect(whatOf(["paragraph", "paragraph", "table"])).toBe("2 paragraphs and a table");
    const { line, entries } = editSummary([
      { kind: "rewrote", types: ["paragraph"], where: "part 2 · Pricing", sid: "s2", part: null },
      { kind: "rewrote", types: ["paragraph"], where: "part 2 · Pricing", sid: "s2", part: null },
      {
        kind: "removed",
        types: ["heading", "paragraph"],
        where: "part 3 · Outlook",
        sid: null,
        part: "part 3 · Outlook",
      },
      {
        kind: "moved",
        types: ["heading", "paragraph"],
        where: "part 1 · Market size",
        sid: "s4",
        part: "part 4 · Conclusion",
      },
    ]);
    expect(line).toBe(
      "Rewrote 2 paragraphs in part 2 · Pricing; Removed part 3 · Outlook; Moved part 4 · Conclusion to after part 1 · Market size"
    );
    expect(entries.map((e) => e.kind)).toEqual(["rewrote", "removed", "moved"]);
  });
});

describe("edit_simpledoc: tighten, then undo after the analyst typed", () => {
  it("the undo refuses once the analyst has changed Moe's words", () => {
    const { ydoc, json } = docOf();
    const id = idOf(json, "Growth");
    const hash = lookView({ json, title: "T", look: "all" }).shown.get(id)!.block;
    const op: BlockOp = {
      kind: "block_replace",
      id,
      markdown: "Steady growth.",
      expectHash: hash,
      mark: "edit-x",
    };
    const r = applyBlockOps(ydoc, [op]);
    if (!r.ok) throw new Error(r.reason);
    expect(docToMarkdown(deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json)).toContain(
      "Steady growth."
    );
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc));
    expect(applyInverseOps(copy, r.inverse, "edit-x")).toEqual({ ok: true, changed: true });
    // The analyst types into the block first: the undo writes nothing.
    const el = ydoc
      .getXmlFragment("default")
      .toArray()
      .find((e) => e instanceof Y.XmlElement && e.getAttribute("bid") === id) as Y.XmlElement;
    (el.get(0) as Y.XmlText).insert(0, "Very ");
    expect(applyInverseOps(ydoc, r.inverse, "edit-x")).toEqual({ ok: false, reason: "changed" });
  });
});

describe("edit_simpledoc: the selection rides on the quote's place", () => {
  it("reads the simpledoc and its blocks from the turn's quotes, and names the simpledoc in the passage", async () => {
    const { simpledocSelection } = await import("../../routes/moe/edit-simpledoc.js");
    const { questionWithQuotes } = await import("../../routes/moe/harness-turn.js");
    const place = {
      documentId: "11111111-1111-4111-8111-111111111111",
      kind: "simpledoc" as const,
      name: "EV Report",
      paragraphs: [],
      blockIds: ["bidpara001"],
    };
    expect(simpledocSelection([{}, { place }])).toEqual({
      documentId: place.documentId,
      blockIds: ["bidpara001"],
    });
    expect(simpledocSelection([{}])).toBeNull();
    const q = questionWithQuotes("Rewrite this", [{ text: "Growth was steady.", place }]);
    expect(q).toContain(
      'from="the simpledoc “EV Report” (document://11111111-1111-4111-8111-111111111111)"'
    );
    expect(q).toContain("Growth was steady.");
  });
});
