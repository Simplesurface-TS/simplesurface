"use client";

/**
 * The Map tab: the Moe node registry drawn as its nodes and the flow between them, lit by a real run, with the
 * inspector (360 wide) to its right. The canvas holds nodes and edges only: stage and lane are chips on a node, and
 * "Tidy" lays the stages left to right, registry (flow) order top to bottom. In Build mode nodes can be dragged; where
 * they were left is kept per viewer (map-positions.ts) until Tidy. "Guides" lays faint stage labels along the top
 * (on by default in Watch, off in Build).
 *
 * Above the canvas: the lens bar (one question over the whole map) and the type filter (one type highlighted, the rest
 * faded). The workflow picked in the shell fades the nodes it is not about. Under it: the replay row and the legend.
 *
 * Which tiles are dark, active or done comes from `lightNodes` (map-lighting.ts): the live frames' marks and the run's
 * rows. Once a run has ended (or for a past run) a scrubber replays the rows in the order the steps started.
 *
 * The registry is read from GET /admin/moe/bench/registry; until that answers (and whenever it cannot) the page draws
 * its own copy of the same table.
 */

import "@xyflow/react/dist/style.css";
import "./map.css";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ViewportPortal,
  type Edge,
  type Node,
  type NodeChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import type { BenchTier, MoeNode, MoeNodeType, TraceStep } from "@simplesurface/shared";

import {
  formatMs,
  formatUsd,
  getBenchRegistry,
  staticRegistry,
  type BenchRegistry,
} from "@/lib/moe-bench/bench-api";
import { Icon, Panel, Pill, TYPE_ORDER, TYPE_STYLE, btnClass } from "./bench-ui";
import { nodeCaption, workflowMembers, type InspectorTab, type Workflow } from "./bench-views";
import { LensBar, LensLegend, FindingsPanel } from "./lens-bar";
import { PIN_OF, isLensId, lensAnswers, tallyLine, type LensId } from "./lens";
import { edgeSides, layoutMap, sourceHandleId, targetHandleId } from "./map-layout";
import {
  NO_MARKS,
  REPLAY_SPEED,
  lightNodes,
  replayDelayMs,
  replayOrder,
  resolveRows,
  rowsOfNode,
  unmappedRows,
  type Marks,
  type NodeLight,
} from "./map-lighting";
import {
  MoeTile,
  SelectionContext,
  TILE_WIDTH,
  createSelectionStore,
  tileHeight,
  type LensAnswer,
  type TileNode,
  type TileVariant,
} from "./map-node";
import {
  NO_POSITIONS,
  readPositions,
  registryVersion,
  writePositions,
  type Positions,
} from "./map-positions";
import { NodeInspector } from "./node-inspector";
import type { StepSource } from "./step-bodies";
import { rowsFromSteps, type NodeFilter } from "./steps-panel";
import { TypeFilter } from "./type-filter";
import type { LinkedPost } from "./use-bench-records";

const NODE_TYPES = { moeTile: MoeTile };
const MINIMAP_STYLE = { width: 190, height: 120 };
/** The smallest zoom the map draws at (a 12 px label reads at 9 px); narrower canvases pan instead. */
const MIN_ZOOM = 0.75;

/** The marker colours the CSS re-colours with the theme's tokens (map.css matches them by value). */
const FLOW_ARROW = "#6b7480";
const LOOP_ARROW = "#334155";

/** True while the app's `.dark` class is on <html> (components/shell/dark-mode-sync.tsx). */
function useAppDark(): boolean {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const el = document.documentElement;
    const read = () => setDark(el.classList.contains("dark"));
    read();
    const observer = new MutationObserver(read);
    observer.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

/** The canvas's width on screen (a ResizeObserver; jsdom has none and keeps the fallback). */
function useWidth(fallback: number): [React.RefCallback<HTMLDivElement>, number] {
  const [width, setWidth] = useState(fallback);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setWidth(Math.round(w));
    });
    ro.observe(el);
    observer.current = ro;
  }, []);
  return [ref, width];
}

/** A map setting kept in the page's address (?type=, ?lens=), next to whatever else the address carries. */
function readParam(key: string): string | null {
  try {
    return new URLSearchParams(window.location.search).get(key);
  } catch {
    return null;
  }
}
function writeParam(key: string, value: string | null): void {
  try {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
    window.history.replaceState(window.history.state, "", url);
  } catch {
    // No address to keep it in: the setting holds for this view only.
  }
}

/** The research loop's round on screen: the highest "round n" its rows name. */
function roundOf(rows: readonly TraceStep[]): number | null {
  let n: number | null = null;
  for (const r of rows) {
    const m = /^round (\d+)/.exec(r.label);
    if (m) n = Math.max(n ?? 0, Number(m[1]));
  }
  return n;
}

const tokensLine = (l: NodeLight) => {
  const t = l.tokensIn + l.tokensOut;
  return t > 0 ? `${t.toLocaleString()} tokens` : null;
};

/** A node box's status line: how it ran (or is running), else its caption. */
export function statusLine(
  n: MoeNode,
  l: NodeLight,
  variant: TileVariant,
  hasRun: boolean,
  round: number | null
): string {
  if (l.state === "active") {
    const word = n.id === "turn.research" && round ? `round ${round} · running` : "running now";
    return l.rows > 0 ? `${word} · ×${l.rows}` : word;
  }
  const calls = `${l.rows} ${l.rows === 1 ? "call" : "calls"}`;
  if (variant === "full" && n.type === "model") {
    return l.state === "done" && l.rows > 0
      ? [formatUsd(l.usd), tokensLine(l)].filter(Boolean).join(" · ")
      : "not run";
  }
  if (l.state === "done" && l.rows > 0) {
    if (n.type === "tool") return calls;
    if (variant === "run") return `done · ${formatMs(l.ms)}`;
  }
  if (variant === "run" && hasRun && l.state === "dark") return "not run";
  return nodeCaption(n);
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

export type MapMode = "watch" | "build";

export type MapFocus = { node: string; tab?: InspectorTab; nonce: number };

export type MapPanelProps = {
  /** The run's rows (polled while it runs, read back after; a past run's). */
  steps: TraceStep[] | null;
  /** What the live frames lit. */
  marks: Marks;
  running: boolean;
  /** The run's tier; null when not known (a live turn), and the inspector then shows both. */
  tier: BenchTier | null;
  /** Changes when another run or turn is on screen: the replay position and the picked node start over. */
  runKey: string | null;
  /** Narrow the Steps tab to a node's rows, and go there. */
  onShowInSteps?: (filter: NodeFilter) => void;
  /** Nodes that write no turn rows but this run reached (its offers, jobs, filings): drawn solid. */
  reached?: ReadonlySet<string>;
  /** The run on screen's record, for reading a row's bodies in the inspector. */
  stepSource?: StepSource | null;
  /** The post-turn records linked to the turn on screen (next questions, reply chips): they light their nodes. */
  posts?: readonly LinkedPost[];
  /** Watch: the map follows a run, nothing moves. Build: nodes can be dragged and tidied. */
  mode?: MapMode;
  workflow?: Workflow;
  /** A published workflow's name and nodes (when `workflow` is its key). */
  workflowView?: { title: string; nodes: ReadonlySet<string> } | null;
  /** "Chat turn · Turn 2 loaded". */
  heading?: string;
  /** Open this node (and tab) in the inspector: "What made this?" in the dock. */
  focus?: MapFocus | null;
};

const NOTHING_REACHED: ReadonlySet<string> = new Set();
const NO_POSTS: readonly LinkedPost[] = [];

export function MapPanel({
  steps,
  marks,
  running,
  tier,
  runKey,
  onShowInSteps,
  reached = NOTHING_REACHED,
  stepSource = null,
  posts = NO_POSTS,
  mode = "watch",
  workflow = "Chat turn",
  workflowView = null,
  heading = "Chat turn",
  focus = null,
}: MapPanelProps) {
  const dark = useAppDark();
  const [registry, setRegistry] = useState<BenchRegistry>(() => staticRegistry());
  const selection = useMemo(createSelectionStore, []);
  const selectedId = useSyncExternalStore(selection.subscribe, selection.get, () => null);
  const [tab, setTab] = useState<InspectorTab | null>(null);
  // The replay position: how many rows (in start order) are lit. null = not replaying: everything, frames included.
  const [cursor, setCursor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [showUnmapped, setShowUnmapped] = useState(false);
  // Guides: on in Watch, off in Build, until the viewer picks.
  const [guidesPick, setGuidesPick] = useState<boolean | null>(null);
  useEffect(() => setGuidesPick(null), [mode]);
  const guides = guidesPick ?? mode === "watch";
  const [typeFilter, setTypeFilter] = useState<MoeNodeType | null>(null);
  const [lens, setLens] = useState<LensId | null>(null);
  useEffect(() => {
    const t = readParam("type");
    if (t && (TYPE_ORDER as readonly string[]).includes(t)) setTypeFilter(t as MoeNodeType);
    const l = readParam("lens");
    if (isLensId(l)) setLens(l);
  }, []);
  const pickType = useCallback((t: MoeNodeType | null) => {
    setTypeFilter(t);
    writeParam("type", t);
  }, []);
  const pickLens = useCallback((l: LensId | null) => {
    setLens(l);
    writeParam("lens", l);
  }, []);

  useEffect(() => {
    let alive = true;
    void getBenchRegistry().then((r) => {
      if (alive) setRegistry(r);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Another run or turn on screen: start over.
  useEffect(() => {
    setCursor(null);
    setPlaying(false);
    selection.set(null);
    setShowUnmapped(false);
  }, [runKey, selection]);

  const onSelect = useCallback(
    (id: string, t?: InspectorTab) => {
      selection.set(id);
      setTab(t ?? null);
    },
    [selection]
  );
  // "What made this?": a part of a reply opens its node.
  useEffect(() => {
    if (focus) onSelect(focus.node, focus.tab);
  }, [focus, onSelect]);
  const onPaneClick = useCallback(() => selection.set(null), [selection]);

  const variant: TileVariant = mode === "build" ? "full" : "run";
  const stageName = useMemo(
    () => new Map(registry.stages.map((s) => [s.id as number, s.name])),
    [registry]
  );
  const stageChip = useCallback(
    (n: MoeNode) => `${n.stage} · ${stageName.get(n.stage) ?? ""}`,
    [stageName]
  );
  const byId = useMemo(() => new Map(registry.nodes.map((n) => [n.id, n])), [registry]);
  const layout = useMemo(
    () =>
      layoutMap(registry, {}, (id) => {
        const n = byId.get(id);
        return n ? tileHeight(n, stageChip(n), variant) : 70;
      }),
    [registry, byId, stageChip, variant]
  );
  const known = useMemo(() => new Set(registry.nodes.map((n) => n.id)), [registry]);
  const resolved = useMemo(() => resolveRows(steps ?? [], known), [steps, known]);
  const ordered = useMemo(() => replayOrder(resolved), [resolved]);
  const unmapped = useMemo(() => unmappedRows(resolved), [resolved]);

  const total = ordered.length;
  const replaying = cursor !== null && cursor < total;
  // Replaying: only the rows up to the scrubber, and no frames (they belong to the live view). Otherwise everything.
  const shown = useMemo(
    () => (replaying ? ordered.slice(0, cursor ?? 0) : resolved),
    [replaying, cursor, ordered, resolved]
  );
  // The post-turn records' rows, each resolved within its own record (their seqs start at 1 too). They light their
  // nodes beside the turn's rows, except while the turn is replayed (they come after it).
  const postRows = useMemo(
    () =>
      posts
        .map((p) => ({ post: p, rows: resolveRows(p.steps, known) }))
        .filter((p) => p.rows.length),
    [posts, known]
  );
  const lights = useMemo(
    () =>
      lightNodes(registry.nodes, {
        marks: replaying ? NO_MARKS : marks,
        rows: replaying ? shown : [...shown, ...postRows.flatMap((p) => p.rows)],
        reached,
        running,
      }),
    [registry, marks, replaying, shown, postRows, reached, running]
  );
  const hasRun = running || total > 0;
  const round = useMemo(() => roundOf(rowsOfNode(shown, "turn.research")), [shown]);

  // Playback: light the next row after a tenth of the real gap before it; at the end, back to the whole run.
  useEffect(() => {
    if (!playing) return;
    if (cursor === null || cursor >= total) {
      setPlaying(false);
      setCursor(null);
      return;
    }
    const timer = setTimeout(() => setCursor(cursor + 1), replayDelayMs(ordered, cursor));
    return () => clearTimeout(timer);
  }, [playing, cursor, total, ordered]);

  const members = useMemo(
    () => workflowMembers(registry.nodes, workflow, workflowView?.nodes),
    [registry, workflow, workflowView]
  );
  const answers = useMemo<Record<string, LensAnswer> | null>(
    () => (lens ? lensAnswers(lens, registry.nodes, (id) => rowsOfNode(shown, id), reached) : null),
    [lens, registry, shown, reached]
  );
  const counts = useMemo(() => {
    const c = { model: 0, code: 0, tool: 0, skill: 0, output: 0, other: 0 } as Record<
      MoeNodeType,
      number
    >;
    for (const n of registry.nodes) c[n.type] += 1;
    return c;
  }, [registry]);

  // Where each node is: where the viewer left it (Build mode), else where Tidy puts it.
  const version = useMemo(() => `v2-${registryVersion(registry.nodes)}`, [registry]);
  const [positions, setPositions] = useState<Positions>(NO_POSITIONS);
  useEffect(() => setPositions(readPositions(version)), [version]);
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  const placeOf = useCallback(
    (n: { id: string; absX: number; absY: number }) => positions[n.id] ?? { x: n.absX, y: n.absY },
    [positions]
  );

  const laneName = useMemo(
    () => new Map<string, string>(registry.lanes.map((l) => [l.id, l.name])),
    [registry]
  );
  const env = registry.environment;
  const pairOf = useCallback(
    (n: MoeNode): { pair: [string, string] | null; title: string } => {
      if (!n.role) return { pair: null, title: "" };
      if (!env) return { pair: ["environment unknown", "environment unknown"], title: "" };
      const pick = (t: BenchTier) =>
        (env.tiers[t] as Record<string, { label: string; host: string | null } | undefined>)[
          n.role!
        ];
      const c = pick("casual");
      const s = pick("serious");
      const word = (m: typeof c) =>
        m?.label ?? (n.role === "image" ? "fixed image reader" : "not set");
      return {
        pair: [word(c), word(s)],
        title: `casual on ${c?.host ?? "no live host"} · serious on ${s?.host ?? "no live host"}`,
      };
    },
    [env]
  );

  // Node objects keep their identity across everything that does not change them. React Flow drops a node's measured
  // size and handles (and so its edges, for a frame) when it is handed a new object, so a tile is rebuilt only when
  // what it draws changes (a pick is not one: see SelectionStore), and every node carries `measured`.
  const tileCache = useRef(new Map<string, { key: string; moe: MoeNode; node: TileNode }>());

  const flowNodes = useMemo<TileNode[]>(() => {
    const tiles: TileNode[] = [];
    for (const n of layout.nodes) {
      const moe = byId.get(n.id);
      if (!moe) continue;
      const light = lights[n.id]!;
      const solid = moe.records || reached.has(n.id);
      const at = placeOf(n);
      const faded =
        (typeFilter !== null && moe.type !== typeFilter) ||
        (members !== null && !members.has(n.id));
      const lensA = answers?.[n.id] ?? null;
      const pin = answers ? (PIN_OF.get(n.id) ?? null) : null;
      const moved = mode === "build" && positions[n.id] !== undefined;
      const { pair, title } = pairOf(moe);
      const status = statusLine(
        moe,
        light,
        variant,
        hasRun,
        n.id === "turn.research" ? round : null
      );
      const chip = stageChip(moe);
      const key = [
        light.state,
        status,
        solid,
        at.x,
        at.y,
        n.height,
        faded,
        lensA,
        pin,
        moved,
        pair?.join("|"),
        title,
        variant,
        hasRun,
        chip,
      ].join("~");
      const prev = tileCache.current.get(n.id);
      if (prev && prev.key === key && prev.moe === moe) {
        tiles.push(prev.node);
        continue;
      }
      const tileNode: TileNode = {
        id: n.id,
        type: "moeTile",
        position: at,
        width: n.width,
        height: n.height,
        measured: { width: n.width, height: n.height },
        data: {
          node: moe,
          light,
          solid,
          stageChip: chip,
          variant,
          hasRun,
          faded,
          lens: lensA,
          pin,
          moved,
          pair,
          pairTitle: title,
          status,
          onSelect,
        },
        focusable: false,
        connectable: false,
      };
      tileCache.current.set(n.id, { key, moe, node: tileNode });
      tiles.push(tileNode);
    }
    return tiles;
  }, [
    layout,
    byId,
    lights,
    onSelect,
    reached,
    placeOf,
    typeFilter,
    members,
    answers,
    mode,
    positions,
    pairOf,
    variant,
    hasRun,
    round,
    stageChip,
  ]);

  // Build mode: a drag moves the node (only its tile and its edges are rebuilt); where it was dropped is kept.
  const onNodesChange = useCallback(
    (changes: NodeChange<TileNode>[]) => {
      if (mode !== "build") return;
      let next: Record<string, { x: number; y: number }> | null = null;
      let dropped = false;
      for (const c of changes) {
        if (c.type !== "position") continue;
        if (c.position) {
          next ??= { ...positionsRef.current };
          next[c.id] = { x: Math.round(c.position.x), y: Math.round(c.position.y) };
        }
        if (c.dragging === false) dropped = true;
      }
      if (next) {
        positionsRef.current = next;
        setPositions(next);
      }
      if (dropped) writePositions(version, positionsRef.current);
    },
    [mode, version]
  );

  const tidy = useCallback(() => {
    positionsRef.current = NO_POSITIONS;
    setPositions(NO_POSITIONS);
    writePositions(version, NO_POSITIONS);
  }, [version]);

  // Each edge in its two forms (plain, and forward with the picked node's). An edge is rebuilt only when the sides it
  // leaves and enters by change (one of its nodes moved across another).
  const edgeCache = useRef(
    new Map<string, { sides: string; form: { from: string; to: string; plain: Edge; hot: Edge } }>()
  );
  const edgeForms = useMemo(() => {
    const at = new Map(
      layout.nodes.map((n) => {
        const p = placeOf(n);
        return [n.id, { absX: p.x, absY: p.y, width: n.width }];
      })
    );
    const out: { from: string; to: string; plain: Edge; hot: Edge }[] = [];
    registry.edges.forEach((e, i) => {
      const a = at.get(e.from);
      const b = at.get(e.to);
      if (!a || !b) return;
      const sides = edgeSides(a, b);
      const id = `${e.from}>${e.to}#${i}`;
      const sideKey = `${sides.source}${sides.target}${e.kind}`;
      const cached = edgeCache.current.get(id);
      if (cached && cached.sides === sideKey) {
        out.push(cached.form);
        return;
      }
      const base: Edge = {
        id,
        source: e.from,
        target: e.to,
        type: "smoothstep",
        sourceHandle: sourceHandleId(sides.source),
        targetHandle: targetHandleId(sides.target),
        className: `moe-edge-${e.kind}`,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 12,
          height: 12,
          color: e.kind === "loop" ? LOOP_ARROW : FLOW_ARROW,
        },
        selectable: false,
        focusable: false,
      };
      const form = {
        from: e.from,
        to: e.to,
        plain: base,
        // The picked node's edges come forward, over the tiles; the rest stay behind them.
        hot: { ...base, className: `${base.className} moe-edge-hot`, zIndex: 1000 },
      };
      edgeCache.current.set(id, { sides: sideKey, form });
      out.push(form);
    });
    return out;
  }, [registry, layout, placeOf]);

  const flowEdges = useMemo<Edge[]>(
    () =>
      edgeForms.map((f) =>
        selectedId !== null && (f.from === selectedId || f.to === selectedId) ? f.hot : f.plain
      ),
    [edgeForms, selectedId]
  );

  const minimapColor = useCallback(
    (n: Node) => {
      const state = lights[n.id]?.state;
      if (state === "done") return "#16a34a";
      if (state === "active") return "#d97706";
      const t = byId.get(n.id)?.type;
      return t ? TYPE_STYLE[t].stripe : "transparent";
    },
    [lights, byId]
  );

  // The canvas is as tall as the map at the zoom its width allows: the page scrolls, the canvas does not. Text never
  // reads under about 9 px (MIN_ZOOM of a 12 px label): a canvas too narrow for the whole map shows its left part at
  // that size and pans sideways (drag, or the minimap) to the rest.
  const [canvasRef, canvasWidth] = useWidth(1080);
  const zoom = Math.max(MIN_ZOOM, Math.min(1, (canvasWidth - 24) / Math.max(1, layout.width)));
  const canvasHeight = Math.round(layout.height * zoom + 24);
  const flow = useRef<ReactFlowInstance<TileNode> | null>(null);
  useEffect(() => {
    const rf = flow.current;
    if (!rf) return;
    const t = setTimeout(() => void rf.setViewport({ x: 12, y: 12, zoom }), 0);
    return () => clearTimeout(t);
  }, [zoom, canvasHeight, layout]);

  const selected = selectedId ? byId.get(selectedId) : undefined;

  return (
    <div data-testid="map-panel" className="flex items-start gap-4">
      <Panel aria-label="Map" className="min-w-0 flex-1 overflow-clip">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--bench-line)] px-4 py-2.5">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <b className="text-sm font-semibold">{heading}</b>
            <span data-testid="registry-source" className="text-xs text-[var(--bench-ink-3)]">
              {`${registry.nodes.length} nodes (parts of Moe) · ${
                registry.source === "api"
                  ? "the list of parts from the server (API)"
                  : "the list of parts: this page's own copy"
              }`}
            </span>
            {selected || lens ? null : (
              <span className="text-xs text-[var(--bench-ink-3)]">
                · click a node to see what it is, what ran there and what it cost
              </span>
            )}
          </div>
          {running ? (
            <Pill tone="running" data-testid="still-recording">
              Still being recorded
            </Pill>
          ) : mode === "build" ? (
            <button type="button" disabled className={btnClass("secondary", true)}>
              <Icon name="plus" size={14} />
              Add a node
            </button>
          ) : null}
        </div>

        <LensBar lens={lens} onLens={pickLens} tally={answers ? tallyLine(answers) : null} />

        <TypeFilter
          counts={counts}
          total={registry.nodes.length}
          type={typeFilter}
          onType={pickType}
        >
          <button type="button" className={btnClass("secondary", true)} onClick={tidy}>
            Tidy
          </button>
          <button
            type="button"
            aria-pressed={guides}
            aria-label="Guides"
            onClick={() => setGuidesPick(!guides)}
            className={`${btnClass("secondary", true)} ${
              guides
                ? "border-[1.5px]! border-[var(--bench-accent)]! bg-[var(--bench-accent-tint)]! font-semibold text-[var(--bench-accent-ink)]!"
                : ""
            }`}
          >
            <span
              aria-hidden="true"
              className="box-border h-2 w-[26px] border-x-[1.5px] border-t-[1.5px] border-current"
            />
            {guides ? "Guides on" : "Guides off"}
          </button>
        </TypeFilter>

        {members !== null ? (
          <p
            data-testid="workflow-note"
            className="border-b border-[var(--bench-line)] px-4 py-1.5 text-xs text-[var(--bench-ink-3)]"
          >
            {`${workflowView?.title ?? workflow}: ${members.size} of ${registry.nodes.length} nodes in this workflow; the rest fade.`}
          </p>
        ) : null}

        {showUnmapped && unmapped.length > 0 ? (
          <div
            data-testid="unmapped-list"
            className="border-b border-[var(--bench-amber-line)] bg-[var(--bench-amber-bg)] px-4 py-2 text-xs text-[var(--bench-amber-ink)]"
          >
            <p className="mb-1 font-semibold">Recorded steps no node on the map claims</p>
            <ul className="space-y-0.5 font-mono">
              {unmapped.map((r) => (
                <li key={r.seq}>{`${r.kind} · ${r.label}`}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <div
          ref={canvasRef}
          className="moe-map relative overflow-clip"
          data-has-selection={selectedId ? "true" : "false"}
          style={{ height: canvasHeight }}
        >
          <SelectionContext.Provider value={selection}>
            <ReactFlow
              nodes={flowNodes}
              edges={flowEdges}
              nodeTypes={NODE_TYPES}
              colorMode={dark ? "dark" : "light"}
              nodesDraggable={mode === "build"}
              onNodesChange={onNodesChange}
              nodesConnectable={false}
              elementsSelectable
              zoomOnScroll={false}
              panOnScroll={false}
              preventScrolling={false}
              minZoom={0.3}
              maxZoom={1.6}
              defaultViewport={{ x: 12, y: 12, zoom }}
              onInit={(rf) => {
                flow.current = rf;
              }}
              onPaneClick={onPaneClick}
            >
              <Background gap={24} />
              {guides ? (
                <ViewportPortal>
                  <div data-testid="map-guides" aria-hidden="true">
                    {layout.groups.map((g) => (
                      <div
                        key={g.id}
                        className="moe-guide"
                        style={{
                          transform: `translate(${g.x + 6}px, 6px)`,
                          width: TILE_WIDTH - 12,
                        }}
                      >
                        {g.title}
                      </div>
                    ))}
                  </div>
                </ViewportPortal>
              ) : null}
              <Controls showInteractive={false} />
              <MiniMap
                pannable
                zoomable
                nodeColor={minimapColor}
                maskColor="rgba(100, 116, 139, 0.18)"
                style={MINIMAP_STYLE}
              />
            </ReactFlow>
          </SelectionContext.Provider>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-[var(--bench-line)] px-4 py-2.5">
          {!running && total > 0 ? (
            <div data-testid="replay" className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  if (playing) {
                    setPlaying(false);
                    return;
                  }
                  if (cursor === null || cursor >= total) setCursor(0);
                  setPlaying(true);
                }}
                className={btnClass()}
              >
                <Icon name={playing ? "pause" : "play"} size={14} />
                {playing ? "Pause" : `Play ${REPLAY_SPEED}×`}
              </button>
              <input
                type="range"
                aria-label="Replay position"
                className="min-w-[10rem] flex-1 accent-[var(--bench-accent)]"
                min={0}
                max={total}
                step={1}
                value={cursor ?? total}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setPlaying(false);
                  setCursor(v >= total ? null : v);
                }}
              />
              <span
                data-testid="replay-position"
                className="whitespace-nowrap text-xs text-[var(--bench-ink-3)]"
              >
                {`${cursor ?? total} of ${total} rows · plays at ${REPLAY_SPEED}× real time`}
              </span>
            </div>
          ) : (
            <span className="flex-1 text-xs text-[var(--bench-ink-3)]">
              {running
                ? "Replay appears when the turn is done."
                : "No run loaded · ask Moe in the docked chat, or open a run from Runs."}
            </span>
          )}
          {unmapped.length > 0 ? (
            <button
              type="button"
              data-testid="unmapped-count"
              aria-expanded={showUnmapped}
              onClick={() => setShowUnmapped((v) => !v)}
              className="rounded-full border border-[var(--bench-amber-line)] bg-[var(--bench-amber-bg)] px-2 py-px text-xs leading-[18px] font-semibold text-[var(--bench-amber-ink)]"
            >
              {`unmapped: ${unmapped.length}`}
            </button>
          ) : (
            <Pill>unmapped: 0</Pill>
          )}
        </div>

        <div className="border-t border-[var(--bench-line)] px-4 pb-3 pt-2">
          {lens ? <LensLegend /> : <MapLegend />}
        </div>
      </Panel>

      {selected ? (
        <NodeInspector
          key={selected.id}
          node={selected}
          source={stepSource}
          place={{
            stage: stageChip(selected),
            lane: laneName.get(selected.lane) ?? selected.lane,
          }}
          solid={selected.records || reached.has(selected.id)}
          light={lights[selected.id]!}
          running={running}
          nodeRows={rowsOfNode(shown, selected.id)}
          allSteps={steps}
          postRows={postRows.flatMap(({ post, rows }) => {
            const seqs = new Set(rowsOfNode(rows, selected.id).map((r) => r.seq));
            return seqs.size
              ? rowsFromSteps(post.steps, post.source).filter(
                  (r) => r.seq !== null && seqs.has(r.seq)
                )
              : [];
          })}
          labelOf={(id) => byId.get(id)?.label ?? id}
          environment={registry.environment}
          tier={tier}
          tab={tab}
          onTab={setTab}
          onClose={() => selection.set(null)}
          onShowInSteps={
            onShowInSteps
              ? () =>
                  onShowInSteps({
                    label: selected.label,
                    seqs: new Set(rowsOfNode(resolved, selected.id).map((r) => r.seq)),
                    node: selected.id,
                  })
              : undefined
          }
        />
      ) : lens ? (
        <FindingsPanel onOpenNode={(id) => onSelect(id)} />
      ) : null}
    </div>
  );
}

function MapLegend() {
  return (
    <ul
      aria-label="Legend"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--bench-ink-2)]"
    >
      <li className="flex items-center gap-1.5">
        <span className="moe-legend-swatch" data-kind="dark" /> not run (grey body; type icon and
        stripe stay)
      </li>
      <li className="flex items-center gap-1.5">
        <span className="moe-legend-swatch" data-kind="active" /> running now
      </li>
      <li className="flex items-center gap-1.5">
        <span className="moe-legend-swatch" data-kind="done" /> done
      </li>
      <li className="flex items-center gap-1.5">
        <span className="moe-legend-swatch" data-kind="norows" /> writes no rows (job and filing
        nodes record through their own record: solid)
      </li>
      <li className="flex items-center gap-1.5">
        <span className="moe-legend-line" data-kind="flow" /> flow
      </li>
      <li className="flex items-center gap-1.5">
        <span className="moe-legend-line" data-kind="loop" /> loops back
      </li>
      <li className="flex items-center gap-1.5">
        <span className="rounded border border-[rgba(86,96,112,0.35)] bg-white px-[5px] leading-[14px] text-[var(--bench-ink-3)]">
          2 · Research
        </span>
        <span className="rounded border border-[rgba(86,96,112,0.35)] bg-white px-[5px] leading-[14px] text-[var(--bench-ink-3)]">
          fixed code
        </span>
        stage and lane chips
      </li>
      {TYPE_ORDER.map((t) => (
        <li key={t} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="box-border h-3.5 w-5 rounded-[3px]"
            style={{
              background: TYPE_STYLE[t].fill,
              border: `1.5px solid ${TYPE_STYLE[t].border}`,
              borderTop: `3px solid ${TYPE_STYLE[t].stripe}`,
            }}
          />
          {TYPE_STYLE[t].name}
        </li>
      ))}
    </ul>
  );
}
