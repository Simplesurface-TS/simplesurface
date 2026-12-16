/**
 * simple.docs — smart-update schema additions.
 *
 *   - `BlockIds`: heading attrs `sid` (stable section id) + `headline`
 *     (one-line card headline, string|null); table attr `tid`. Rendered
 *     to / parsed from `data-*` attributes so they survive copy/paste in
 *     the editor and the Yjs sync (y-prosemirror stores node attrs as
 *     XML attributes). Missing on old docs = null, which every reader
 *     treats as "not assigned yet".
 *   - The editor plugin assigns a missing id on any LOCAL change and
 *     re-assigns a duplicated one (paste of a copied heading/table/chart),
 *     keeping the id on the block that already had it.
 *   - `Chart`: block atom `chart` {cid, tableId, kind, title, labelCol,
 *     valueCols}. The DOM render is a minimal placeholder; the chart
 *     builder replaces the node view in the editor.
 *
 * DOM-free (imported by the API through `./schema`): only `@tiptap/core`
 * and `@tiptap/pm/state` / `@tiptap/pm/transform`, never `@tiptap/pm/view`.
 */
import { Extension, Node, mergeAttributes } from "@tiptap/core";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  BID_TYPES,
  BLOCK_ID_ATTR,
  FILING_ATTR,
  FILING_BLOCK_TYPES,
  ID_ATTR,
  newId,
  topIdKey,
} from "./ids.js";

export const CHART_KINDS = ["bar", "line", "pie"] as const;
export type ChartKind = (typeof CHART_KINDS)[number];

/** `chart` node attributes. */
export interface ChartAttrs {
  cid: string | null;
  /** `tid` of the table (in the same doc) the chart is built from. */
  tableId: string | null;
  kind: ChartKind;
  title: string;
  /** Column index of the category labels. */
  labelCol: number;
  /** Column indexes of the plotted series. */
  valueCols: number[];
}

/** The part of a DOM element `parseHTML` reads (kept structural so this module type-checks without the DOM lib). */
type AttrSource = { getAttribute(name: string): string | null };

const stringAttr = (name: string) => ({
  default: null,
  parseHTML: (el: AttrSource) => el.getAttribute(`data-${name}`) || null,
  renderHTML: (attrs: Record<string, unknown>) =>
    typeof attrs[name] === "string" && attrs[name] ? { [`data-${name}`]: attrs[name] } : {},
});

/** y-prosemirror tags transactions it makes from remote Yjs updates with this meta key. */
const Y_SYNC_META = "y-sync$";

const blockIdsKey = new PluginKey("simpledocBlockIds");

/**
 * Positions of every id-carrying block in `doc`, by id (headings, tables and charts top-level and nested, never
 * inside a textblock; `bid` on top-level blocks only). `stray` lists the nested blocks that still carry a `bid` (a
 * paragraph pasted or wrapped into a list item, a quote or a cell): the plugin clears it.
 */
function scanIds(doc: PMNode): {
  entries: { pos: number; node: PMNode; key: string; id: unknown }[];
  stray: number[];
} {
  const entries: { pos: number; node: PMNode; key: string; id: unknown }[] = [];
  const stray: number[] = [];
  doc.descendants((node, pos, parent) => {
    const top = parent === doc;
    const name = node.type.name;
    const key = top ? topIdKey(name) : ID_ATTR[name];
    if (!top && node.attrs[BLOCK_ID_ATTR]) stray.push(pos);
    if (key) {
      entries.push({ pos, node, key, id: node.attrs[key] });
      if (name === "heading" || name === "chart" || name === "paragraph") return false;
    }
    return !node.isTextblock;
  });
  return { entries, stray };
}

function isRemote(tr: Transaction): boolean {
  const meta = tr.getMeta(Y_SYNC_META) as { isChangeOrigin?: boolean } | undefined;
  return !!meta?.isChangeOrigin;
}

/** The plugin that keeps ids present and unique in the editor. */
export function blockIdsPlugin(): Plugin {
  return new Plugin({
    key: blockIdsKey,
    appendTransaction(transactions, oldState, newState) {
      const local = transactions.filter((tr) => tr.docChanged && !isRemote(tr));
      if (!local.length) return null;

      // Where each id lived before this change, mapped through it: the
      // block found at that position keeps the id; any other block with
      // the same id is a copy and gets a fresh one.
      const mapping = new Mapping();
      for (const tr of transactions) mapping.appendMapping(tr.mapping);
      const keeper = new Map<string, number>();
      for (const e of scanIds(oldState.doc).entries) {
        if (typeof e.id === "string" && e.id && !keeper.has(e.id)) {
          keeper.set(e.id, mapping.map(e.pos, 1));
        }
      }

      const { entries, stray } = scanIds(newState.doc);
      const byId = new Map<string, number[]>();
      for (const e of entries) {
        if (typeof e.id === "string" && e.id) {
          const list = byId.get(e.id);
          if (list) list.push(e.pos);
          else byId.set(e.id, [e.pos]);
        }
      }
      const tr = newState.tr;
      let changed = false;
      for (const e of entries) {
        const id = e.id;
        let reassign = typeof id !== "string" || !id;
        if (!reassign) {
          const positions = byId.get(id as string)!;
          if (positions.length > 1) {
            const keep = keeper.get(id as string);
            const winner = keep !== undefined && positions.includes(keep) ? keep : positions[0];
            reassign = e.pos !== winner;
          }
        }
        if (reassign) {
          tr.setNodeAttribute(e.pos, e.key, newId());
          changed = true;
        }
      }
      // A paragraph, list or quote that went inside another block keeps no `bid` there.
      for (const pos of stray) {
        tr.setNodeAttribute(pos, BLOCK_ID_ATTR, null);
        changed = true;
      }
      if (!changed) return null;
      tr.setMeta("addToHistory", false);
      return tr;
    },
  });
}

/** Heading `sid` + `headline`, table `tid`, paragraph / list / quote `bid` (top level), and the id plugin. */
export const BlockIds = Extension.create({
  name: "simpledocBlockIds",
  addGlobalAttributes() {
    return [
      {
        types: ["heading"],
        attributes: { sid: stringAttr("sid"), headline: stringAttr("headline") },
      },
      { types: ["table"], attributes: { tid: stringAttr("tid") } },
      { types: [...BID_TYPES], attributes: { [BLOCK_ID_ATTR]: stringAttr(BLOCK_ID_ATTR) } },
      // Smart update (filing): which Moe filing added this block, until the analyst has looked. Not content.
      { types: [...FILING_BLOCK_TYPES], attributes: { [FILING_ATTR]: stringAttr(FILING_ATTR) } },
    ];
  },
  addProseMirrorPlugins() {
    return [blockIdsPlugin()];
  },
});

/** The `chart` block (a chart built from a table in the same doc). */
export const Chart = Node.create({
  name: "chart",
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      cid: stringAttr("cid"),
      tableId: {
        default: null,
        parseHTML: (el: AttrSource) => el.getAttribute("data-table-id") || null,
        renderHTML: (a: Record<string, unknown>) =>
          a.tableId ? { "data-table-id": String(a.tableId) } : {},
      },
      kind: {
        default: "bar",
        parseHTML: (el: AttrSource) => {
          const k = el.getAttribute("data-kind");
          return (CHART_KINDS as readonly string[]).includes(k ?? "") ? k : "bar";
        },
        renderHTML: (a: Record<string, unknown>) => ({ "data-kind": String(a.kind ?? "bar") }),
      },
      title: {
        default: "",
        parseHTML: (el: AttrSource) => el.getAttribute("data-title") ?? "",
        renderHTML: (a: Record<string, unknown>) => ({ "data-title": String(a.title ?? "") }),
      },
      labelCol: {
        default: 0,
        parseHTML: (el: AttrSource) => Number(el.getAttribute("data-label-col")) || 0,
        renderHTML: (a: Record<string, unknown>) => ({ "data-label-col": String(a.labelCol ?? 0) }),
      },
      valueCols: {
        default: [],
        parseHTML: (el: AttrSource) => {
          try {
            const v = JSON.parse(el.getAttribute("data-value-cols") ?? "[]") as unknown;
            return Array.isArray(v) ? v.filter((n) => Number.isInteger(n)) : [];
          } catch {
            return [];
          }
        },
        renderHTML: (a: Record<string, unknown>) => ({
          "data-value-cols": JSON.stringify(Array.isArray(a.valueCols) ? a.valueCols : []),
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="simpledoc-chart"]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-type": "simpledoc-chart", class: "simpledoc-chart" }),
      `Chart: ${String(node.attrs.title ?? "")}`,
    ];
  },
});
