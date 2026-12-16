import { Editor, type Content } from "@tiptap/react";
import { editorExtensions } from "@simplesurface/simpledoc/client";
import { common, createLowlight } from "lowlight";

/** ProseMirror JSON builders for the cards tests — the shape `editor.getJSON()` returns. */
export type N = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: N[];
  text?: string;
};

export const text = (t: string): N => ({ type: "text", text: t });
export const p = (t: string): N => ({ type: "paragraph", content: t ? [text(t)] : [] });
export const h = (level: number, t: string, attrs: Record<string, unknown> = {}): N => ({
  type: "heading",
  attrs: { level, ...attrs },
  content: [text(t)],
});
export const ul = (...items: string[]): N => ({
  type: "bulletList",
  content: items.map((i) => ({ type: "listItem", content: [p(i)] })),
});
export const chart = (title: string, cid = "c1"): N => ({
  type: "chart",
  attrs: { cid, tableId: "t1", kind: "bar", title, labelCol: 0, valueCols: [1] },
});
export const doc = (...content: N[]): { type: "doc"; content: N[] } => ({ type: "doc", content });

export const sources = (...entries: string[]): N[] => [
  h(2, "Sources"),
  {
    type: "orderedList",
    content: entries.map((e) => ({ type: "listItem", content: [p(e)] })),
  },
];

/** A small report: a title, three sections (one with a subsection), a chart and a Sources list. */
export function sampleReport() {
  return doc(
    h(1, "Nvidia in 2026", { sid: "title" }),
    p("Preamble words."),
    h(2, "Market size", { sid: "s-market", headline: "The market is $16.1B and growing" }),
    p(
      "The data-centre market reached $16.1B in 2025 [1]. Growth was 38% year on year [2]. A third sentence follows."
    ),
    chart("Revenue by segment"),
    h(3, "By region", { sid: "s-region" }),
    p("North America led with $9.2B of sales [1]."),
    h(2, "Risks", { sid: "s-risks" }),
    ul(
      "Export limits could cut China sales",
      "Supply is tight at the advanced nodes",
      "Customers are building their own chips",
      "A fourth bullet that is not shown"
    ),
    h(2, "Outlook", { sid: "s-outlook" }),
    p("Analysts expect demand to hold through 2027. Margins stay above 70%."),
    ...sources("Nvidia 10-K — https://example.com/10k", "Reuters — https://example.com/reuters")
  );
}

/** A real (detached) editor with the app's extensions, holding `content`. */
export const makeEditor = (content: Content): Editor =>
  new Editor({ extensions: editorExtensions({ lowlight: createLowlight(common) }), content });

/** `editor.getJSON()` in the plain shape these tests read. */
export const jsonOf = (editor: Editor): { content: N[] } =>
  editor.getJSON() as unknown as { content: N[] };
