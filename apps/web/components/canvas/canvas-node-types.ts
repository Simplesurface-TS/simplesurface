/**
 * The canvas's renderers, one per block type the screen draws. The list of types is shared (packages/shared
 * CANVAS_BLOCK_TYPES): this map must name exactly its renderers, which the `satisfies` below holds at compile time.
 * A block of a type with no renderer (a retired one) is dropped when the canvas loads (canvas-store).
 */
import type { ComponentType } from "react";
import type { NodeProps } from "@xyflow/react";
import type { BlockNodeType } from "@simplesurface/shared";
import { TextBlockNode } from "./nodes/text-block-node";
// AI table results route here via `type: "table" + aiProvenance`; the node wraps them in <AIProvenanceShell>.
import { TableBlockNode } from "./nodes/table-block-node";
import { NoteBlockNode } from "./nodes/note-block-node";
import { GroupBlockNode } from "./nodes/group-block-node";
// Sprint 15 — extracted PDF region (and Moe's pictures) rendered as a raster image.
import { ImageBlockNode } from "./nodes/image-block-node";
// Sprint 37B — first-class chart primitive.
import { ChartBlockNode } from "./nodes/chart-block-node";
// First-class code primitive (analyst-spawned or Moe spawn_canvas_block).
import { CodeBlockNode } from "./nodes/code-block-node";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- React Flow node components take varied data props
type NodeComponent = ComponentType<NodeProps<any>>;

export const BLOCK_NODE_COMPONENTS = {
  textBlock: TextBlockNode,
  tableBlock: TableBlockNode,
  noteBlock: NoteBlockNode,
  groupBlock: GroupBlockNode,
  imageBlock: ImageBlockNode,
  chartBlock: ChartBlockNode,
  codeBlock: CodeBlockNode,
} satisfies Record<BlockNodeType, NodeComponent>;
