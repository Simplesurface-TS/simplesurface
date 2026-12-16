import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { EditorState } from "@tiptap/pm/state";
import { applyMarkdownEdit, deriveSnapshot, emptyStateUpdate, FRAGMENT_KEY } from "../yjs.js";
import { ensureYIds, sectionHashesOfYDoc } from "../sections.js";
import {
  applyBlockOps,
  applyInverseOps,
  blockHashes,
  caretBlockIds,
  type BlockOp,
} from "../blocks.js";
import { blockIdOf, ensureIdsJSON } from "../ids.js";
import { documentMap, type JNode } from "../map.js";
import { docToMarkdown, markdownToDoc } from "../serialize.js";
import { blockIdsPlugin } from "../nodes.js";
import { schema } from "../schema.js";
import { docCitationsToD, linkCitationNumbers, resolveDocCitations } from "../sources.js";

const BASE = [
  "# Title",
  "",
  "Intro.",
  "",
  "## Alpha",
  "",
  "Alpha one.",
  "",
  "Alpha two.",
  "",
  "### Alpha child",
  "",
  "Child body.",
  "",
  "## Beta",
  "",
  "Beta body [1].",
  "",
  "| Year | Revenue |",
  "| --- | --- |",
  "| 2024 | 10 |",
  "",
  "## Conclusion",
  "",
  "The end.",
  "",
  "## Sources",
  "",
  "1. [Src one](https://one.com/a) — https://one.com/a",
  "",
].join("\n");

function docOf(md: string = BASE): Y.Doc {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, applyMarkdownEdit(emptyStateUpdate(), "replace", md));
  ensureYIds(ydoc);
  return ydoc;
}

const blocksOf = (ydoc: Y.Doc) =>
  (deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json.content ?? []) as JNode[];
const textOfBlock = (b: JNode): string =>
  b.type === "text" ? (b.text ?? "") : (b.content ?? []).map(textOfBlock).join("");
const texts = (ydoc: Y.Doc) => blocksOf(ydoc).map(textOfBlock);
/** The id of the first top-level block whose text starts with `start`. */
const idOf = (ydoc: Y.Doc, start: string) =>
  blockIdOf(blocksOf(ydoc).find((b) => textOfBlock(b).startsWith(start))!)!;
const hashes = (ydoc: Y.Doc) => blockHashes(blocksOf(ydoc));
const blockHash = (ydoc: Y.Doc, id: string) => hashes(ydoc).get(id)!.block;
const wholeHash = (ydoc: Y.Doc, id: string) => hashes(ydoc).get(id)!.whole;

describe("bid: one id on every top-level block", () => {
  it("top-level paragraphs, lists and quotes get a bid; nested paragraphs do not", () => {
    const content = markdownToDoc("Para.\n\n- one\n- two\n\n> quoted\n\n| a |\n| --- |\n| 1 |\n")
      .content as JNode[];
    ensureIdsJSON(content);
    expect(content.map((b) => b.type)).toEqual(["paragraph", "bulletList", "blockquote", "table"]);
    expect(content[0]!.attrs!.bid).toMatch(/^[a-z0-9]{10}$/);
    expect(content[1]!.attrs!.bid).toMatch(/^[a-z0-9]{10}$/);
    expect(content[2]!.attrs!.bid).toMatch(/^[a-z0-9]{10}$/);
    expect(content[3]!.attrs!.tid).toMatch(/^[a-z0-9]{10}$/);
    const nested = JSON.stringify([content[1]!.content, content[2]!.content, content[3]!.content]);
    expect(nested).not.toContain('"bid":"');
  });

  it("ensureYIds gives legacy blocks a bid at the top level only, and hashes do not change", () => {
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, applyMarkdownEdit(emptyStateUpdate(), "replace", BASE));
    const before = sectionHashesOfYDoc(ydoc);
    ensureYIds(ydoc);
    const blocks = blocksOf(ydoc);
    for (const b of blocks) expect(blockIdOf(b)).toBeTruthy();
    expect(sectionHashesOfYDoc(ydoc)).toEqual(before);
    expect(documentMap({ type: "doc", content: blocks }).sections.length).toBeGreaterThan(3);
  });

  describe("editor plugin", () => {
    const state0 = () =>
      EditorState.create({
        schema,
        plugins: [blockIdsPlugin()],
        doc: schema.nodeFromJSON(markdownToDoc("First para.\n\nSecond para.\n")),
      });
    const bids = (s: EditorState) => {
      const out: unknown[] = [];
      s.doc.forEach((n) => out.push(n.attrs.bid));
      return out;
    };

    it("a local change gives every top-level block a bid; a paste of a copy gets a fresh one", () => {
      let s = state0();
      s = s.applyTransaction(s.tr.insertText("x", 1)).state;
      const first = bids(s);
      expect(first.every((b) => typeof b === "string")).toBe(true);
      s = s.applyTransaction(s.tr.insert(0, s.doc.child(0))).state;
      const after = bids(s);
      expect(after).toHaveLength(3);
      expect(new Set(after).size).toBe(3);
      // The original (now second) kept its id.
      expect(after[1]).toBe(first[0]);
    });

    it("a split paragraph keeps its id on the first half; the second half gets its own", () => {
      let s = state0();
      s = s.applyTransaction(s.tr.insertText("x", 1)).state;
      const id = bids(s)[0];
      s = s.applyTransaction(s.tr.split(4)).state;
      const after = bids(s);
      expect(after[0]).toBe(id);
      expect(new Set(after).size).toBe(after.length);
    });

    it("a paragraph wrapped into a quote loses its bid inside it; the quote gets one", () => {
      let s = state0();
      s = s.applyTransaction(s.tr.insertText("x", 1)).state;
      const range = s.doc.resolve(1).blockRange()!;
      s = s.applyTransaction(s.tr.wrap(range, [{ type: schema.nodes.blockquote! }])).state;
      const quote = s.doc.child(0);
      expect(quote.type.name).toBe("blockquote");
      expect(quote.attrs.bid).toMatch(/^[a-z0-9]{10}$/);
      expect(quote.child(0).attrs.bid).toBeNull();
    });
  });
});

describe("applyBlockOps", () => {
  describe("a report with a picture", () => {
    const PIC = "https://api.example.com/api/images/11111111-1111-4111-8111-111111111111";
    const withPic = () =>
      docOf(BASE.replace("Alpha one.\n", `Alpha one.\n\n![Shelf](${PIC})\n\nAfter the picture.\n`));
    const kinds = (ydoc: Y.Doc) =>
      blocksOf(ydoc).map((b) =>
        b.type === "image" ? `image:${String(b.attrs?.src)}` : textOfBlock(b)
      );

    it("keeps the picture as its own block between the paragraphs around it", () => {
      const k = kinds(withPic());
      expect(k.slice(k.indexOf("Alpha one."), k.indexOf("Alpha two."))).toEqual([
        "Alpha one.",
        `image:${PIC}`,
        "After the picture.",
      ]);
    });

    it("rewrites the paragraph after it, and an echoed picture line is left out, not refused or doubled", () => {
      const ydoc = withPic();

      for (const markdown of [
        "After the picture, tighter.",
        `![Shelf](${PIC})\n\nAfter the picture, tighter still.`,
        `See ![Shelf](${PIC}) after the picture, inline.`,
      ]) {
        const at = idOf(ydoc, "After the picture");
        const r = applyBlockOps(ydoc, [
          { kind: "block_replace", id: at, markdown, expectHash: blockHash(ydoc, at) },
        ]);
        expect(r.ok, markdown).toBe(true);
      }
      const k = kinds(ydoc);
      expect(k.filter((x) => x === `image:${PIC}`)).toHaveLength(1);
      expect(k[k.indexOf(`image:${PIC}`) - 1]).toBe("Alpha one.");
      expect(k.map((x) => x.trim())).toEqual(
        expect.arrayContaining(["See", "after the picture, inline."])
      );
    });

    it("an insert that only echoes the picture writes nothing; a new picture is still refused", () => {
      const ydoc = withPic();
      const after = idOf(ydoc, "Alpha one");
      const echo = applyBlockOps(ydoc, [
        { kind: "block_insert_after", after, markdown: `![Shelf](${PIC})` },
      ]);
      expect(echo).toMatchObject({ ok: false, reason: "empty" });
      const fresh = applyBlockOps(ydoc, [
        { kind: "block_insert_after", after, markdown: "![New](https://example.com/new.png)" },
      ]);
      expect(fresh).toMatchObject({ ok: false, reason: "invalid" });
      expect(kinds(ydoc).filter((x) => x.startsWith("image:"))).toEqual([`image:${PIC}`]);
    });

    it("undo of a rewrite next to the picture puts the old text back and leaves the picture", () => {
      const ydoc = withPic();
      const at = idOf(ydoc, "After the picture");
      const r = applyBlockOps(ydoc, [
        { kind: "block_replace", id: at, markdown: "Rewritten.", expectHash: blockHash(ydoc, at) },
      ]);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(applyInverseOps(ydoc, r.inverse, null).ok).toBe(true);
      const k = kinds(ydoc);
      expect(k.slice(k.indexOf("Alpha one."), k.indexOf("Alpha two."))).toEqual([
        "Alpha one.",
        `image:${PIC}`,
        "After the picture.",
      ]);
    });
  });

  it("replace: rewrites one paragraph in place, keeps its id, marks it, touches no other element", () => {
    const ydoc = docOf();
    const id = idOf(ydoc, "Alpha one");
    const els = ydoc.getXmlFragment(FRAGMENT_KEY).toArray();
    const r = applyBlockOps(ydoc, [
      {
        kind: "block_replace",
        id,
        markdown: "Alpha, tighter.",
        expectHash: blockHash(ydoc, id),
        mark: "edit-1",
      },
    ]);
    expect(r.ok).toBe(true);
    const blocks = blocksOf(ydoc);
    const i = blocks.findIndex((b) => blockIdOf(b) === id);
    expect(textOfBlock(blocks[i]!)).toBe("Alpha, tighter.");
    expect(blocks[i]!.attrs!.moeFiling).toBe("edit-1");
    const now = ydoc.getXmlFragment(FRAGMENT_KEY).toArray();
    expect(now.filter((e) => els.includes(e)).length).toBe(els.length - 1);
  });

  it("replace of a heading keeps its sid and level and changes only its words", () => {
    const ydoc = docOf();
    const sid = idOf(ydoc, "Beta");
    const r = applyBlockOps(ydoc, [
      {
        kind: "block_replace",
        id: sid,
        markdown: "## Beta, renamed",
        expectHash: blockHash(ydoc, sid),
      },
    ]);
    expect(r.ok).toBe(true);
    const head = blocksOf(ydoc).find((b) => blockIdOf(b) === sid)!;
    expect(textOfBlock(head)).toBe("Beta, renamed");
    expect(head.attrs!.level).toBe(2);
  });

  it("insert after a paragraph; after a heading text goes first in the part, a new heading after the whole part", () => {
    const ydoc = docOf();
    const alpha = idOf(ydoc, "Alpha");
    const r = applyBlockOps(ydoc, [
      { kind: "block_insert_after", after: idOf(ydoc, "Alpha one"), markdown: "Between." },
      { kind: "block_insert_after", after: alpha, markdown: "Opening line." },
      { kind: "block_insert_after", after: alpha, markdown: "## Alpha bis\n\nNew part." },
    ]);
    expect(r.ok).toBe(true);
    const t = texts(ydoc);
    expect(t.slice(t.indexOf("Alpha"), t.indexOf("Beta"))).toEqual([
      "Alpha",
      "Opening line.",
      "Alpha one.",
      "Between.",
      "Alpha two.",
      "Alpha child",
      "Child body.",
      "Alpha bis",
      "New part.",
    ]);
  });

  it("delete of a part takes its sub-parts with it", () => {
    const ydoc = docOf();
    const alpha = idOf(ydoc, "Alpha");
    const r = applyBlockOps(ydoc, [
      { kind: "block_delete", id: alpha, expectHash: wholeHash(ydoc, alpha) },
    ]);
    expect(r.ok).toBe(true);
    const t = texts(ydoc);
    expect(t).not.toContain("Alpha one.");
    expect(t).not.toContain("Child body.");
    expect(t[t.indexOf("Intro.") + 1]).toBe("Beta");
  });

  it("move of a part is one op; its content is byte-identical and a chart still finds its table", () => {
    const md = BASE.replace(
      "| 2024 | 10 |\n",
      '| 2024 | 10 |\n\n```chart\n{"tableId":"tbl0000001","kind":"bar","title":"Rev","labelCol":0,"valueCols":[1]}\n```\n'
    ).replace("| Year | Revenue |", '<!-- ss {"tid":"tbl0000001"} -->\n\n| Year | Revenue |');
    const ydoc = docOf(md);
    const conclusion = idOf(ydoc, "Conclusion");
    const beta = idOf(ydoc, "Beta");
    const before = JSON.stringify(
      blocksOf(ydoc).slice(texts(ydoc).indexOf("Beta"), texts(ydoc).indexOf("Conclusion"))
    );
    // Conclusion up, before Beta: after the whole of Alpha.
    const r = applyBlockOps(ydoc, [
      {
        kind: "block_move",
        id: conclusion,
        after: idOf(ydoc, "Alpha"),
        expectHash: wholeHash(ydoc, conclusion),
      },
      { kind: "block_move", id: beta, after: conclusion, expectHash: wholeHash(ydoc, beta) },
    ]);
    expect(r.ok).toBe(true);
    const t = texts(ydoc);
    expect(t.indexOf("Conclusion")).toBeLessThan(t.indexOf("Beta"));
    expect(t.indexOf("Child body.")).toBeLessThan(t.indexOf("Conclusion"));
    const blocks = blocksOf(ydoc);
    const moved = blocks.slice(t.indexOf("Beta"), t.indexOf("Sources"));
    const strip = (bs: JNode[]) => JSON.stringify(bs).replace(/,"moeFiling":(null|"[^"]*")/g, "");
    expect(strip(moved)).toBe(strip(JSON.parse(before) as JNode[]));
    const table = blocks.find((b) => b.type === "table")!;
    const chart = blocks.find((b) => b.type === "chart")!;
    expect(chart.attrs!.tableId).toBe(table.attrs!.tid);
  });

  it("changed, missing, sources, busy: nothing is written, and the failure names the op", () => {
    const ydoc = docOf();
    const id = idOf(ydoc, "Alpha one");
    const ok: BlockOp = {
      kind: "block_replace",
      id,
      markdown: "Changed.",
      expectHash: blockHash(ydoc, id),
    };
    const two = idOf(ydoc, "Alpha two");
    const md = docToMarkdown(deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json);
    const cases: [BlockOp, string][] = [
      [
        { kind: "block_replace", id: idOf(ydoc, "Beta body"), markdown: "x", expectHash: "stale" },
        "changed",
      ],
      [{ kind: "block_delete", id: "nosuchid00", expectHash: "x" }, "missing"],
      [
        {
          kind: "block_delete",
          id: idOf(ydoc, "Sources"),
          expectHash: wholeHash(ydoc, idOf(ydoc, "Sources")),
        },
        "sources",
      ],
      [
        { kind: "block_insert_after", after: idOf(ydoc, "Sources"), markdown: "Sneaky." },
        "sources",
      ],
      [
        { kind: "block_replace", id: two, markdown: "   ", expectHash: blockHash(ydoc, two) },
        "empty",
      ],
      [
        {
          kind: "block_replace",
          id: two,
          markdown: "```\ncode\n```",
          expectHash: blockHash(ydoc, two),
        },
        "invalid",
      ],
    ];
    for (const [bad, reason] of cases) {
      const r = applyBlockOps(ydoc, [ok, bad]);
      expect(r).toEqual({ ok: false, index: 1, reason });
      expect(docToMarkdown(deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json)).toBe(md);
    }
    const busy = applyBlockOps(ydoc, [ok], { busy: new Set([id]) });
    expect(busy).toEqual({ ok: false, index: 0, reason: "busy" });
  });
});

describe("applyInverseOps (undo)", () => {
  const snapshot = (ydoc: Y.Doc) =>
    JSON.stringify(blocksOf(ydoc)).replace(/,"moeFiling":(null|"[^"]*")/g, "");

  it("puts every op of a call back as it was", () => {
    const ydoc = docOf();
    const start = snapshot(ydoc);
    const one = idOf(ydoc, "Alpha one");
    const two = idOf(ydoc, "Alpha two");
    const conclusion = idOf(ydoc, "Conclusion");
    const beta = idOf(ydoc, "Beta");
    const r = applyBlockOps(ydoc, [
      {
        kind: "block_replace",
        id: one,
        markdown: "One.\n\nAnd a second paragraph.",
        expectHash: blockHash(ydoc, one),
        mark: "edit-9",
      },
      { kind: "block_delete", id: two, expectHash: blockHash(ydoc, two) },
      {
        kind: "block_insert_after",
        after: idOf(ydoc, "Intro"),
        markdown: "New intro line.",
        mark: "edit-9",
      },
      {
        kind: "block_move",
        id: conclusion,
        after: idOf(ydoc, "Alpha"),
        expectHash: wholeHash(ydoc, conclusion),
        mark: "edit-9",
      },
      {
        kind: "block_replace",
        id: beta,
        markdown: "## Beta again",
        expectHash: blockHash(ydoc, beta),
        mark: "edit-9",
      },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(snapshot(ydoc)).not.toBe(start);
    const u = applyInverseOps(ydoc, r.inverse, "edit-9");
    expect(u).toEqual({ ok: true, changed: true });
    expect(snapshot(ydoc)).toBe(start);
    expect(JSON.stringify(blocksOf(ydoc))).not.toContain("edit-9");
  });

  it("refuses, writing nothing, when the analyst changed what Moe wrote", () => {
    const ydoc = docOf();
    const one = idOf(ydoc, "Alpha one");
    const r = applyBlockOps(ydoc, [
      {
        kind: "block_replace",
        id: one,
        markdown: "Moe's words.",
        expectHash: blockHash(ydoc, one),
        mark: "edit-2",
      },
    ]);
    if (!r.ok) throw new Error("not applied");
    // The analyst types in the block Moe wrote.
    const el = ydoc
      .getXmlFragment(FRAGMENT_KEY)
      .toArray()
      .find((e) => e instanceof Y.XmlElement && e.getAttribute("bid") === one) as Y.XmlElement;
    (el.get(0) as Y.XmlText).insert(0, "Analyst: ");
    const before = snapshot(ydoc);
    expect(applyInverseOps(ydoc, r.inverse, "edit-2")).toEqual({ ok: false, reason: "changed" });
    expect(snapshot(ydoc)).toBe(before);
  });
});

describe("caretBlockIds", () => {
  it("resolves a caret's relative position to its top-level block", () => {
    const ydoc = docOf("Para one.\n\n- item one\n- item two\n");
    const frag = ydoc.getXmlFragment(FRAGMENT_KEY);
    const para = frag.get(0) as Y.XmlElement;
    const list = frag.get(1) as Y.XmlElement;
    const textIn = (el: Y.XmlElement): Y.XmlText => {
      for (const c of el.toArray()) {
        if (c instanceof Y.XmlText) return c;
        if (c instanceof Y.XmlElement) return textIn(c);
      }
      throw new Error("no text");
    };
    const rel = (t: Parameters<typeof Y.createRelativePositionFromTypeIndex>[0], i: number) =>
      Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(t, i));
    const ids = caretBlockIds(ydoc, [
      rel(textIn(para), 3),
      rel(textIn(list), 2),
      { junk: true },
      null,
    ]);
    expect(ids).toEqual(new Set([para.getAttribute("bid"), list.getAttribute("bid")]));
    expect(caretBlockIds(ydoc, [rel(frag, 1)])).toEqual(new Set([list.getAttribute("bid")]));
  });
});

describe("[D n]: the document's own sources", () => {
  it("shows known citation groups as [D n] and turns them back, dropping unknown ones", () => {
    const known = new Set([1, 3]);
    expect(docCitationsToD("Rose to $16.1B [3]; see [1, 3]. In [2024] too.", known)).toBe(
      "Rose to $16.1B [D3]; see [D1, D3]. In [2024] too."
    );
    expect(resolveDocCitations("Rose to $16.1B [D3]; see [D1, D9]. Gone [D7].", known)).toBe(
      "Rose to $16.1B [3]; see [1]. Gone."
    );
    expect(resolveDocCitations("A [D3][5] b [D1] [4].", known)).toBe("A [3, 5] b [1, 4].");
  });

  // 11 Nov walk: a filed paragraph cites as links ("[[9]](url)", given back as "[\[9\]](url)"). They stayed links in
  // Moe's view, so no figure counted as the simpledoc's own and the edit cut four of five cited points; "[[13]]"
  // copied without its address went in as plain text.
  it("reads a filed citation (a link) and one copied without its address as [D n]", () => {
    const known = new Set([9, 13]);
    expect(
      docCitationsToD(
        "Worth €2.1 billion [\\[9\\]](https://a.example/9). Moved on environmental grounds [[13]](https://e.example/13).",
        known
      )
    ).toBe("Worth €2.1 billion [D9]. Moved on environmental grounds [D13].");
    expect(docCitationsToD("Moved on environmental grounds [[13]].", known)).toBe(
      "Moved on environmental grounds [D13]."
    );
    expect(docCitationsToD("A link [[7]](https://x.example) stays.", known)).toBe(
      "A link [[7]](https://x.example) stays."
    );
    // A link whose address does not read as one (a title after it) is left whole, never half taken.
    expect(docCitationsToD('See [[9]](https://a.example/9 "Title").', known)).toBe(
      'See [[9]](https://a.example/9 "Title").'
    );
  });

  it("writes bare citations back as the links a filing writes", () => {
    const urls = new Map([
      [9, "https://a.example/9"],
      [13, "https://e.example/a (b)"],
      [4, ""],
    ]);
    expect(linkCitationNumbers("Worth [9]; grounds [9, 13]. Untitled [4]. In [2024].", urls)).toBe(
      "Worth [[9]](https://a.example/9); grounds [[9]](https://a.example/9), [[13]](https://e.example/a%20%28b%29). Untitled [4]. In [2024]."
    );
    // A citation that is a link already is left as it is.
    expect(linkCitationNumbers("Worth [[9]](https://a.example/9).", urls)).toBe(
      "Worth [[9]](https://a.example/9)."
    );
  });
});
