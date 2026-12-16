/**
 * D23 (second pass) — where a citation chip goes when the text it cites
 * ends in a block element.
 *
 * A Moe answer is a sequence of text segments and cite segments, and the
 * chat renders each text segment through its own ReactMarkdown. When a
 * text segment's markdown ends in a list (or a paragraph, a quote…), the
 * chips that follow it were rendered as SIBLINGS after that block — so
 * they began the next line, reading as a prefix of the next sentence:
 *
 *   • Diluted EPS … (non-GAAP).
 *   [1] [3] The result beat analyst estimates…
 *
 * A word joiner cannot help across a block boundary; the chips have to
 * be INSIDE the block. This plugin puts an anchor node at the end of the
 * markdown's last inline position — the last list item, the last
 * paragraph, the last quoted paragraph — and the renderer maps that
 * anchor's element to the chips. Where there is no inline position to
 * end in (a table, a fenced code block, a rule), the anchor becomes a
 * paragraph of its own after the block, which keeps the block intact and
 * still never glues the chips to the sentence that follows.
 *
 * The tag is a custom element name, which `mdast-util-to-hast` produces
 * from `data.hName` and `react-markdown` maps through its `components`
 * prop like any other tag.
 */

/** The element name the anchor becomes; the renderer maps it to chips. */
export const TRAILING_CITE_TAG = "trailing-cite-anchor";

/** The little of mdast this plugin needs — no @types/mdast dependency. */
interface MdNode {
  type: string;
  children?: MdNode[];
  data?: Record<string, unknown>;
}

/** Node types whose children are inline content a chip can sit among. */
const INLINE_HOSTS = new Set(["paragraph", "heading"]);
/** Node types to descend into, looking for an inline host at the end. */
const CONTAINERS = new Set(["list", "listItem", "blockquote", "footnoteDefinition"]);

/**
 * The last node in the tree whose children are inline content, or null
 * when the markdown ends in something that has none (table, code, rule).
 */
export function lastInlineHost(tree: MdNode): MdNode | null {
  const last = tree.children?.[tree.children.length - 1];
  if (!last) return null;
  if (INLINE_HOSTS.has(last.type)) return last;
  if (CONTAINERS.has(last.type)) return lastInlineHost(last);
  return null;
}

/**
 * Appends the anchor to the end of the markdown's last inline position,
 * falling back to a paragraph of its own. Returns a remark plugin.
 */
export function remarkTrailingCiteAnchor() {
  return (tree: MdNode): void => {
    const anchor: MdNode = {
      type: "trailingCiteAnchor",
      data: { hName: TRAILING_CITE_TAG },
    };
    const host = lastInlineHost(tree);
    if (host) {
      (host.children ??= []).push(anchor);
      return;
    }
    (tree.children ??= []).push({ type: "paragraph", children: [anchor] });
  };
}
