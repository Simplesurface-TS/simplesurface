"use client";

/**
 * The node box (Tokens §3): the type's stripe, fill, border and icon; the label; a stage chip and a lane chip; then
 * one status line. Watch draws the run variant (label, chips, how it ran); Build draws the full variant (a model box
 * also carries its model per tier and the last run's cost and tokens, and two buttons that open the inspector at its
 * Prompt or Evals tab). States: not run (grey body), active (amber ring, pulsing), done (green ring), selected (teal
 * outline), writes no rows (dashed), faded (the type filter or the workflow excludes it), and a lens colour.
 *
 * Which node is picked lives outside the node objects (SelectionStore in map-panel.tsx), so a pick redraws two tiles
 * and never hands React Flow a new node object.
 */

import { Fragment, createContext, memo, useContext, useSyncExternalStore } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import type { MoeNode } from "@simplesurface/shared";

import { Icon } from "./bench-ui";
import { LANE_WORD, type InspectorTab } from "./bench-views";
import { sourceHandleId, targetHandleId, type HandleSide } from "./map-layout";
import type { NodeLight, NodeState } from "./map-lighting";

export type TileVariant = "run" | "full";
export type LensAnswer = "yes" | "partly" | "no" | "na";

export type TileData = {
  node: MoeNode;
  light: NodeLight;
  /** Writes rows, or this run reached it through its jobs or filings: drawn solid, not dashed. */
  solid: boolean;
  /** "2 · Research". */
  stageChip: string;
  variant: TileVariant;
  /** A run is on screen: a node that did not run draws a grey body. */
  hasRun: boolean;
  faded: boolean;
  lens: LensAnswer | null;
  /** The finding's number pinned on this node (a lens is on). */
  pin: number | null;
  /** Moved by hand in Build: says so until Tidy. */
  moved: boolean;
  /** A model box's pick per tier ("casual · DeepSeek V4 Pro"), hosts in `pairTitle`. */
  pair: [string, string] | null;
  pairTitle: string;
  /** The status line: how it ran, or its caption. */
  status: string;
  onSelect: (id: string, tab?: InspectorTab) => void;
};
export type TileNode = Node<TileData, "moeTile">;

/**
 * Which node is picked, outside the node objects. React Flow drops what it has measured (a node's size and its handles,
 * so its edges) for any node handed over as a new object, so a pick must not change a node's identity: the tiles read
 * it from here instead, and only the two whose answer changed redraw.
 */
export type SelectionStore = {
  get: () => string | null;
  set: (id: string | null) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createSelectionStore(): SelectionStore {
  let current: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (id) => {
      if (id === current) return;
      current = id;
      for (const l of listeners) l();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export const SelectionContext = createContext<SelectionStore | null>(null);
const noSubscribe = () => () => undefined;

function useIsSelected(id: string): boolean {
  const store = useContext(SelectionContext);
  return useSyncExternalStore(
    store ? store.subscribe : noSubscribe,
    () => (store ? store.get() === id : false),
    () => false
  );
}

const SIDES: { side: HandleSide; position: Position }[] = [
  { side: "t", position: Position.Top },
  { side: "b", position: Position.Bottom },
  { side: "l", position: Position.Left },
  { side: "r", position: Position.Right },
];

const STATE_WORDS: Record<NodeState, string> = {
  dark: "not run",
  active: "running now",
  done: "done",
};

const LENS_GLYPH: Record<Exclude<LensAnswer, "na">, ["check" | "half" | "x", string]> = {
  yes: ["check", "#166534"],
  partly: ["half", "#92400E"],
  no: ["x", "#9B1C13"],
};

// ---------------------------------------------------------------------------
// Height: the layout needs it before the box is drawn
// ---------------------------------------------------------------------------

const TILE_W = 156;
const LABEL_CHARS = Math.floor((TILE_W - 16 - 19) / 7.2);
const CHIP_ROOM = TILE_W - 19;

function lines(text: string, perLine: number): number {
  let n = 1;
  let cur = 0;
  for (const w of text.split(" ")) {
    const add = (cur ? 1 : 0) + w.length;
    if (cur + add > perLine && cur > 0) {
      n += 1;
      cur = w.length;
    } else cur += add;
    while (cur > perLine) {
      n += 1;
      cur -= perLine;
    }
  }
  return n;
}

function chipRows(chips: string[]): number {
  let rows = 1;
  let cur = 0;
  for (const t of chips) {
    const w = Math.ceil(t.length * 6.6) + 12;
    if (cur && cur + 4 + w > CHIP_ROOM) {
      rows += 1;
      cur = w;
    } else cur += (cur ? 4 : 0) + w;
  }
  return rows;
}

export function tileChips(node: MoeNode, stageChip: string): string[] {
  return [stageChip, LANE_WORD[node.lane] ?? node.lane];
}

/** How tall a node box is: label lines, chip rows, then its status (and a model's pair and buttons in Build). */
export function tileHeight(node: MoeNode, stageChip: string, variant: TileVariant): number {
  const label = Math.min(
    2,
    lines(node.label, node.type === "tool" ? LABEL_CHARS - 2 : LABEL_CHARS)
  );
  const chips = chipRows(tileChips(node, stageChip)) * 16 + 3;
  const base = 4 + 10 + 3 + label * 16 + chips + 2 + 15;
  if (variant === "full" && node.type === "model") return base + 4 + 30 + 9;
  return base;
}

export const TILE_WIDTH = TILE_W;

// ---------------------------------------------------------------------------
// The box
// ---------------------------------------------------------------------------

export const MoeTile = memo(function MoeTile({ data }: NodeProps<TileNode>) {
  const { node, light, solid, variant, faded, lens, pin, moved, pair, status, onSelect } = data;
  const selected = useIsSelected(node.id);
  const glyph = lens && lens !== "na" ? LENS_GLYPH[lens] : null;
  const showButtons = variant === "full" && node.type === "model" && !faded;
  return (
    <div
      className="moe-tile"
      data-testid={`tile-${node.id}`}
      data-state={light.state}
      data-records={solid ? "yes" : "no"}
      data-type={node.type}
      data-stage={node.stage}
      data-lane={node.lane}
      data-run={data.hasRun ? "yes" : "no"}
      data-faded={faded ? "true" : "false"}
      data-lens={lens ?? undefined}
      data-mono={
        ["code", "skill", "other"].includes(node.type) && light.state === "dark" ? "yes" : "no"
      }
      data-selected={selected ? "true" : "false"}
    >
      {SIDES.map(({ side, position }) => (
        <Fragment key={side}>
          <Handle
            type="source"
            id={sourceHandleId(side)}
            position={position}
            isConnectable={false}
            className="moe-handle"
          />
          <Handle
            type="target"
            id={targetHandleId(side)}
            position={position}
            isConnectable={false}
            className="moe-handle"
          />
        </Fragment>
      ))}
      {/* The box is one button; Prompt and Evals sit beside it (a button never holds another). */}
      <button
        type="button"
        className="moe-tile-body"
        aria-pressed={selected}
        title={node.what}
        onClick={() => onSelect(node.id)}
      >
        <span className="moe-tile-head">
          <span className="moe-tile-icon">
            <Icon name={node.type} size={14} />
          </span>
          <span className="moe-tile-label">{node.label}</span>
        </span>
        <span className="moe-tile-chips">
          {tileChips(node, data.stageChip).map((t) => (
            <span key={t} className="moe-chip" data-chip={t === data.stageChip ? "stage" : "lane"}>
              {t}
            </span>
          ))}
        </span>
        {variant === "full" && pair ? (
          <span className="moe-tile-pair" title={data.pairTitle}>
            {`casual · ${pair[0]}`}
            <br />
            {`serious · ${pair[1]}`}
          </span>
        ) : null}
        <span className="moe-tile-status">
          <span>{status}</span>
          {showButtons ? <span style={{ width: 52 }} aria-hidden="true" /> : null}
        </span>
        <span className="sr-only">{`, ${STATE_WORDS[light.state]}`}</span>
        {glyph ? (
          <span className="moe-tile-glyph" style={{ color: glyph[1] }} aria-hidden="true">
            <Icon name={glyph[0]} size={11} />
          </span>
        ) : null}
      </button>
      {showButtons ? (
        <span className="absolute bottom-[6px] right-[8px] flex gap-1">
          <button
            type="button"
            className="moe-tile-btn"
            aria-label={`Prompt of ${node.label}`}
            title="Prompt"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(node.id, "Prompt");
            }}
          >
            <Icon name="skill" size={13} />
          </button>
          <button
            type="button"
            className="moe-tile-btn"
            aria-label={`Evals of ${node.label}`}
            title="Evals"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(node.id, "Evals");
            }}
          >
            <Icon name="check" size={13} />
          </button>
        </span>
      ) : null}
      {pin !== null ? (
        <span className="moe-pin" aria-hidden="true">
          {pin}
        </span>
      ) : null}
      {moved ? <span className="moe-moved">moved by hand · Tidy puts it back</span> : null}
    </div>
  );
});
