/**
 * simple.docs charts — find the tables of an open document and read a chart's data from its table.
 * Pure ProseMirror (no DOM): used by the chart view, the insert command and the table picker.
 */
import type { Editor } from "@tiptap/react";

type PMNode = Editor["state"]["doc"];
import {
  chartSpecFromTable,
  tableCaption,
  tableColumns,
  type ChartSpec,
  type ChartSpecError,
  type ChartTableAttrs,
} from "@simplesurface/simpledoc";

export interface DocTable {
  /** Position of the table node in the document. */
  pos: number;
  /** Position right after the table. */
  end: number;
  node: PMNode;
  /** The table's stable id (`tid`), null on an old table no edit has touched yet. */
  tid: string | null;
  /** The short paragraph right before the table, else null. */
  caption: string | null;
  columns: string[];
  rowCount: number;
}

/** Every table in the document, in order. */
export function listTables(doc: PMNode): DocTable[] {
  const out: DocTable[] = [];
  doc.descendants((node, pos, parent, index) => {
    if (node.type.name === "table") {
      const prev = parent && index > 0 ? parent.child(index - 1) : null;
      out.push({
        pos,
        end: pos + node.nodeSize,
        node,
        tid: typeof node.attrs.tid === "string" && node.attrs.tid ? node.attrs.tid : null,
        caption: prev ? tableCaption(prev.toJSON()) : null,
        columns: tableColumns(node.toJSON()),
        rowCount: Math.max(0, node.childCount - 1),
      });
      return false;
    }
    return !node.isTextblock;
  });
  return out;
}

/** The table whose `tid` is `tableId`, or null (the table was deleted, or the id is missing). */
export function findTable(doc: PMNode, tableId: unknown): DocTable | null {
  if (typeof tableId !== "string" || !tableId) return null;
  return listTables(doc).find((t) => t.tid === tableId) ?? null;
}

/** A chart block's data, read from the table it points at. */
export function specForChart(
  doc: PMNode,
  attrs: ChartTableAttrs & { tableId?: unknown }
): ChartSpec | ChartSpecError {
  const table = findTable(doc, attrs.tableId);
  if (!table) return { error: "The table this chart used was deleted.", code: "no-table" };
  return chartSpecFromTable(table.node.toJSON(), attrs, table.caption);
}
