import type { BlockData, BlockType, TableRow } from "@simplesurface/shared";

export type CreatableCanvasBlockType = Extract<BlockType, "text" | "table" | "note" | "code">;

export const DEFAULT_CANVAS_BLOCK_SIZE: Record<
  CreatableCanvasBlockType,
  { width: number; height: number }
> = {
  text: { width: 480, height: 240 },
  table: { width: 640, height: 280 },
  note: { width: 320, height: 160 },
  code: { width: 560, height: 320 },
};

export function isCreatableCanvasBlockType(value: string): value is CreatableCanvasBlockType {
  return value === "text" || value === "table" || value === "note" || value === "code";
}

export function defaultCanvasBlockSize(type: string): { width: number; height: number } {
  if (isCreatableCanvasBlockType(type)) return DEFAULT_CANVAS_BLOCK_SIZE[type];
  return { width: 300, height: 150 };
}

export function friendlyCanvasBlockLabel(type: string): string {
  if (type === "text") return "Text";
  if (type === "table") return "Table";
  if (type === "note") return "Note";
  if (type === "code") return "Code";
  return type;
}

export function buildDefaultCanvasBlockData(
  type: CreatableCanvasBlockType,
  slug: string
): Extract<BlockData, { type: CreatableCanvasBlockType }> {
  if (type === "text") {
    return { type: "text", content: `<p><em>${slug}</em></p>` };
  }

  if (type === "table") {
    const rows: TableRow[] = [
      { id: crypto.randomUUID(), cells: { c1: "", c2: "", c3: "" } },
      { id: crypto.randomUUID(), cells: { c1: "", c2: "", c3: "" } },
    ];
    return {
      type: "table",
      title: slug,
      columns: [
        { id: "c1", name: "Column 1", type: "text" },
        { id: "c2", name: "Column 2", type: "text" },
        { id: "c3", name: "Column 3", type: "text" },
      ],
      rows,
    };
  }

  if (type === "note") {
    return { type: "note", category: "insight", collapsed: false, content: "", title: slug };
  }

  return { type: "code", content: "", language: "plaintext", title: slug };
}
