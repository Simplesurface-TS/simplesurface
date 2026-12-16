import { describe, expect, it } from "vitest";
import { EditorState } from "@tiptap/pm/state";
import { schema } from "../schema.js";
import { blockIdsPlugin } from "../nodes.js";
import {
  docToHTML,
  docToMarkdown,
  docToPlainText,
  markdownToDoc,
  wordCount,
} from "../serialize.js";
import { ensureIdsJSON, newId } from "../ids.js";

type J = { type: string; attrs?: Record<string, unknown>; content?: J[]; text?: string };

const blocks = (md: string): J[] => (markdownToDoc(md).content ?? []) as J[];

describe("block ids in Markdown", () => {
  const md = [
    '# Report <!-- ss {"sid":"titleid001"} -->',
    "",
    '## Market size <!-- ss {"sid":"sec0000001","headline":"Market is <$16B> -- up"} -->',
    "",
    "Body.",
    "",
    '<!-- ss {"tid":"tbl0000001"} -->',
    "",
    "| Year | Revenue |",
    "| --- | --- |",
    "| 2024 | 10 |",
    "",
    "```chart",
    '{"cid":"cht0000001","tableId":"tbl0000001","kind":"line","title":"Revenue","labelCol":0,"valueCols":[1]}',
    "```",
    "",
  ].join("\n");

  it("reads sid / headline / tid / chart attrs and leaves no visible text", () => {
    const b = blocks(md);
    expect(b[0]).toMatchObject({ type: "heading", attrs: { sid: "titleid001", level: 1 } });
    expect(b[1]).toMatchObject({
      type: "heading",
      attrs: { sid: "sec0000001", headline: "Market is <$16B> -- up" },
    });
    expect(b[1]!.content![0]!.text).toBe("Market size");
    expect(b[3]).toMatchObject({ type: "table", attrs: { tid: "tbl0000001" } });
    expect(b[4]).toMatchObject({
      type: "chart",
      attrs: {
        cid: "cht0000001",
        tableId: "tbl0000001",
        kind: "line",
        title: "Revenue",
        labelCol: 0,
        valueCols: [1],
      },
    });
    const text = docToPlainText(markdownToDoc(md));
    expect(text).not.toContain("ss");
    expect(text).not.toContain("<!--");
    expect(text).not.toContain('Revenue",');
  });

  it("round-trips with { ids: true } and writes no comments by default", () => {
    const json = markdownToDoc(md);
    const withIds = docToMarkdown(json, { ids: true });
    expect(markdownToDoc(withIds)).toEqual(json);
    const plain = docToMarkdown(json);
    expect(plain).not.toContain("<!--");
    expect(plain).not.toContain("cht0000001");
    expect(plain).toContain("```chart");
    // The headline's "<", ">" and "--" are escaped inside the comment.
    expect(withIds).not.toMatch(/<\$16B>/);
  });

  it("charts are excluded from text and word count; HTML shows a labelled placeholder", () => {
    const json = markdownToDoc('Two words\n\n```chart\n{"title":"Big chart title here"}\n```\n');
    expect(wordCount(json)).toBe(2);
    expect(docToHTML(json)).toContain("Chart: Big chart title here");
  });

  it("malformed chart JSON gives a default chart, never a crash", () => {
    const b = blocks("```chart\nnot json\n```\n");
    expect(b[0]).toMatchObject({ type: "chart", attrs: { kind: "bar", valueCols: [], title: "" } });
  });

  it("old documents without the new attrs load with null defaults", () => {
    const node = schema.nodeFromJSON({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Old" }] },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [{ type: "tableCell", content: [{ type: "paragraph" }] }],
            },
          ],
        },
      ],
    });
    expect(node.child(0).attrs.sid).toBeNull();
    expect(node.child(0).attrs.headline).toBeNull();
    expect(node.child(1).attrs.tid).toBeNull();
  });
});

describe("ensureIdsJSON", () => {
  it("assigns missing ids and re-assigns duplicates, keeping the first", () => {
    const b = blocks("## A\n\n## B\n\n| x |\n| --- |\n| 1 |\n");
    b[1]!.attrs!.sid = "dup";
    b[0]!.attrs!.sid = "dup";
    ensureIdsJSON(b);
    expect(b[0]!.attrs!.sid).toBe("dup");
    expect(b[1]!.attrs!.sid).not.toBe("dup");
    expect(typeof b[2]!.attrs!.tid).toBe("string");
  });

  it("newId is 10 lowercase alphanumerics and unique", () => {
    const ids = new Set(Array.from({ length: 500 }, newId));
    expect(ids.size).toBe(500);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]{10}$/);
  });
});

describe("editor id plugin", () => {
  const state0 = () =>
    EditorState.create({
      schema,
      plugins: [blockIdsPlugin()],
      doc: schema.nodeFromJSON(
        markdownToDoc(
          '## One <!-- ss {"sid":"one0000001"} -->\n\nText\n\n## Two <!-- ss {"sid":"two0000001"} -->\n'
        )
      ),
    });

  const sidsOf = (s: EditorState): string[] => {
    const out: string[] = [];
    s.doc.forEach((n) => {
      if (n.type.name === "heading") out.push(n.attrs.sid as string);
    });
    return out;
  };

  it("a pasted copy of a heading gets a new sid; the original keeps its own", () => {
    let s = state0();
    const copy = s.doc.child(0); // heading "One" with sid one0000001
    // Paste the copy at the very top (before the original).
    const { state } = s.applyTransaction(s.tr.insert(0, copy));
    s = state;
    const sids = sidsOf(s);
    expect(sids).toHaveLength(3);
    expect(new Set(sids).size).toBe(3);
    // The original (now second heading) kept its sid.
    expect(sids[1]).toBe("one0000001");
    expect(sids[2]).toBe("two0000001");
  });

  it("a heading created without a sid gets one", () => {
    const s = state0();
    const h = schema.nodes.heading!.create({ level: 3 }, schema.text("New"));
    const { state } = s.applyTransaction(s.tr.insert(s.doc.content.size, h));
    const sids = sidsOf(state);
    expect(sids[2]).toMatch(/^[a-z0-9]{10}$/);
  });

  it("remote (y-sync) transactions are not touched", () => {
    const s = state0();
    const h = schema.nodes.heading!.create({ level: 3 }, schema.text("Remote"));
    const tr = s.tr.insert(s.doc.content.size, h).setMeta("y-sync$", { isChangeOrigin: true });
    const { state } = s.applyTransaction(tr);
    expect(sidsOf(state)[2]).toBeNull();
  });
});
