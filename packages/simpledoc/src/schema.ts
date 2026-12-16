/**
 * simple.docs — the shared ProseMirror schema.
 *
 * This module is DOM-free. It is imported by the Fastify API (to
 * generate Yjs state, derive snapshots, and render share HTML) and by
 * the browser editor (which layers view-plugin extensions on top —
 * see `./client`). Nothing here may transitively pull `@tiptap/pm/view`
 * or a browser global, or the API import breaks. The view extensions
 * (Placeholder, Dropcursor, Gapcursor, CollaborationCaret, …) live in
 * `./client` for exactly that reason.
 *
 * `coreExtensions` is the single source of truth for the schema. The
 * editor's extension list is `coreExtensions` plus view plugins plus
 * the Collaboration binding — it never re-declares a node or mark, so
 * the schema the server writes and the schema the browser renders are
 * byte-identical.
 */
import { getSchema } from "@tiptap/core";
import { Blockquote } from "@tiptap/extension-blockquote";
import { Bold } from "@tiptap/extension-bold";
import { Code } from "@tiptap/extension-code";
import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { Document } from "@tiptap/extension-document";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Heading } from "@tiptap/extension-heading";
import { Highlight } from "@tiptap/extension-highlight";
import { HorizontalRule } from "@tiptap/extension-horizontal-rule";
import { Image } from "@tiptap/extension-image";
import { Italic } from "@tiptap/extension-italic";
import { Link } from "@tiptap/extension-link";
import { BulletList, ListItem, OrderedList, TaskItem, TaskList } from "@tiptap/extension-list";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Strike } from "@tiptap/extension-strike";
import { Subscript } from "@tiptap/extension-subscript";
import { Superscript } from "@tiptap/extension-superscript";
import { Table, TableCell, TableHeader, TableRow, TableView } from "@tiptap/extension-table";
import { Text } from "@tiptap/extension-text";
import { TextAlign } from "@tiptap/extension-text-align";
import { Underline } from "@tiptap/extension-underline";
import type { Extensions } from "@tiptap/core";
import { BlockIds, Chart } from "./nodes.js";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";

/**
 * Tiptap's table view only redoes the columns when its node updates, so a changed block attribute (Keep or Mark as
 * seen clearing `moeFiling`, an id being assigned) never reached the <table> element and the amber mark stayed on
 * screen. An update that changes an attribute redraws the table instead.
 */
class AttributeSyncingTableView extends TableView {
  update(node: PMNode): boolean {
    const a = this.node.attrs;
    const b = node.attrs;
    const same = Object.keys({ ...a, ...b }).every((k) => a[k] === b[k]);
    return same ? super.update(node) : false;
  }
}

/** Heading levels simple.docs supports. Anything deeper is clamped on paste. */
export const HEADING_LEVELS = [1, 2, 3, 4] as const;

/** Node types that carry a `textAlign` attribute. */
export const TEXT_ALIGN_TYPES = ["heading", "paragraph"] as const;

/**
 * The schema-contributing extension set. Order matters only for
 * input-rule precedence in the editor; the generated schema is
 * order-independent for the node/mark set below.
 *
 * `CodeBlockLowlight` is listed unconfigured — the `lowlight`
 * instance only drives the editor's syntax highlighting (a view
 * concern) and does not affect the schema. `./client`'s
 * `editorExtensions()` swaps in a configured copy.
 */
export const coreExtensions: Extensions = [
  Document,
  Paragraph,
  Text,

  // Marks
  Bold,
  Italic,
  Strike,
  Code,
  Underline,
  Highlight,
  Subscript,
  Superscript,
  Link.configure({
    openOnClick: false,
    autolink: true,
    // A workspace file a Sources entry cites (document://<id>) keeps its address: without it the link renders with an
    // empty href and opens the workspace page instead of the file (staging 12 Nov, thread a44793f8).
    protocols: ["document"],
    HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" },
  }),

  // Block nodes
  Heading.configure({ levels: [...HEADING_LEVELS] }),
  BulletList,
  OrderedList,
  ListItem,
  TaskList,
  TaskItem.configure({ nested: true }),
  Blockquote,
  CodeBlockLowlight,
  HorizontalRule,
  HardBreak,
  Image.configure({ inline: false, allowBase64: false }),

  // Tables
  Table.configure({ resizable: false, View: AttributeSyncingTableView }),
  TableRow,
  TableHeader,
  TableCell,

  // Paragraph/heading alignment
  TextAlign.configure({ types: [...TEXT_ALIGN_TYPES] }),

  // Smart update (see apps/api/src/moe-next/LEAD-CONTRACT.md):
  // heading sid/headline + table tid (and the id-keeping plugin), and
  // the chart block.
  BlockIds,
  Chart,
];

/** The compiled ProseMirror schema. Stable across API and browser. */
export const schema: Schema = getSchema(coreExtensions);
