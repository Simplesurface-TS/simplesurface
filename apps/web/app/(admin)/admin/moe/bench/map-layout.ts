/**
 * The map's tidy layout ("Tidy", and where a node sits until the viewer drags it): computed from the registry alone.
 * Stages left to right, one column each; inside a stage the nodes top to bottom in registry (flow) order. Lane is a
 * chip on the node, not a band. The groups are not drawn (the canvas holds nodes and edges only); they place the
 * columns, and the Guides overlay labels the stages from them.
 *
 * Tiles are as tall as the node box needs (a model box carries its model pair; Watch and Build draw different
 * lines), so the caller passes `heightOf`; every tile of a column is as wide as the column.
 *
 * Pure: the registry (stages, node ids with their stage) goes in, positions and sizes come out. The canvas turns them
 * into React Flow nodes; nothing here knows about React Flow.
 */

export type LayoutStage = { id: number; name: string };
export type LayoutNode = { id: string; stage: number };

export type LayoutRegistry = {
  stages: readonly LayoutStage[];
  nodes: readonly LayoutNode[];
};

export type LayoutOptions = {
  tileW: number;
  /** A tile's height when `heightOf` is not given. */
  tileH: number;
  /** Space between two tiles of a column. */
  gapY: number;
  /** Space above the first tile (room for the Guides' stage labels). */
  top: number;
  /** Space between two stage columns. */
  groupGap: number;
};

/** Tokens §2: six columns of 156 px tiles (the 1,078 px map of the boards), stack gap 12. */
export const DEFAULT_LAYOUT: LayoutOptions = {
  tileW: 156,
  tileH: 70,
  gapY: 12,
  top: 30,
  groupGap: 16,
};

export type LaidGroup = {
  /** `stage-<n>`. */
  id: string;
  stage: number;
  /** "1 · The ask". */
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type LaidNode = {
  id: string;
  groupId: string;
  /** Relative to its group. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** On the whole canvas. */
  absX: number;
  absY: number;
};

export type MapLayout = {
  groups: LaidGroup[];
  nodes: LaidNode[];
  width: number;
  height: number;
};

export const stageGroupId = (stage: number): string => `stage-${stage}`;

export function layoutMap(
  registry: LayoutRegistry,
  options: Partial<LayoutOptions> = {},
  heightOf?: (id: string) => number
): MapLayout {
  const o = { ...DEFAULT_LAYOUT, ...options };
  const h = (id: string) => heightOf?.(id) ?? o.tileH;
  const groups: LaidGroup[] = [];
  const nodes: LaidNode[] = [];
  let maxH = o.top;
  registry.stages.forEach((stage, i) => {
    const id = stageGroupId(stage.id);
    const x = i * (o.tileW + o.groupGap);
    let y = o.top;
    for (const n of registry.nodes) {
      if (n.stage !== stage.id) continue;
      const height = h(n.id);
      nodes.push({ id: n.id, groupId: id, x: 0, y, width: o.tileW, height, absX: x, absY: y });
      y += height + o.gapY;
    }
    maxH = Math.max(maxH, y - o.gapY);
    groups.push({
      id,
      stage: stage.id,
      title: `${stage.id} · ${stage.name}`,
      x,
      y: 0,
      width: o.tileW,
      height: 0,
    });
  });
  for (const g of groups) g.height = maxH;
  const width = groups.length ? groups.length * o.tileW + (groups.length - 1) * o.groupGap : 0;
  return { groups, nodes, width, height: maxH };
}

/** The sides of a tile an edge can leave or enter by; each tile carries a source and a target handle on each. */
export type HandleSide = "t" | "b" | "l" | "r";
export const sourceHandleId = (side: HandleSide): string => `s-${side}`;
export const targetHandleId = (side: HandleSide): string => `t-${side}`;

/**
 * Which sides an edge between two laid tiles uses: across columns, out of the near side of the source into the near
 * side of the target (so a loop edge that goes back up the pipeline leaves by the left); inside one column, down or
 * up by the top and bottom.
 */
export function edgeSides(
  from: Pick<LaidNode, "absX" | "absY" | "width">,
  to: Pick<LaidNode, "absX" | "absY" | "width">
): { source: HandleSide; target: HandleSide } {
  const dx = to.absX - from.absX;
  if (Math.abs(dx) < from.width / 2) {
    return to.absY >= from.absY ? { source: "b", target: "t" } : { source: "t", target: "b" };
  }
  return dx > 0 ? { source: "r", target: "l" } : { source: "l", target: "r" };
}
