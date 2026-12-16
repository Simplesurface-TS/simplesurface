/**
 * What the map lights, as a pure state machine over the two things a run gives us.
 *
 * A node is dark (not run), active (running now) or done (ran, with figures). Two inputs feed it:
 *   - marks, from the live frames (`nodeOfFrame`): the only way to show the step that is running right now, because a
 *     trace row lands only when its step ends;
 *   - rows, from the record (the polled steps, or a past run's): a row marks its node done and adds to its figures.
 * A frame's "active" mark holds until a row for that node lands; a row never downgrades a node, and neither does a
 * later "active" mark once the node is done. Nodes that write no rows (`records: false`) never light. Nodes with no
 * frame of their own (the briefing, the planner, verdicts, doubts, the figure check) go from dark straight to done
 * when their row arrives: the honest state for Move 1.
 */

import {
  isMoeNodeId,
  nodeOf,
  nodeOfFrame,
  type FrameMark,
  type FrameShape,
  type StepContext,
  type TraceStep,
} from "@simplesurface/shared";

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

export type MarkState = FrameMark["state"];
/** The marks a live run has made so far, per node. */
export type Marks = Readonly<Record<string, MarkState>>;
export const NO_MARKS: Marks = Object.freeze({});

const text = (v: unknown): string | null => (typeof v === "string" ? v : null);

/**
 * A raw SSE frame as `nodeOfFrame` reads it. The runner hands every dispatched frame to `onFrame` before its typed
 * callback, and the frame's `type` is the SSE event name (`run:started`, `run:ack`, `activity`, `activity:phrased`,
 * `tool_call:completed`, `text`, `citations:labeled`, `run:summary`, `run:completed`,
 * `run:errored`), so the name is read off the frame itself instead of rebuilt from which callback fired. `null` for
 * an object that names no event (a frame that carries only a round id, say).
 */
export function frameShapeOf(raw: Record<string, unknown>): FrameShape | null {
  const event = text(raw.type);
  if (!event) return null;
  return {
    event,
    kind: text(raw.kind),
    stepId: text(raw.stepId),
    label: text(raw.label),
    name: text(raw.name),
    // content/quickwins: the line's stable id, so an edited line still lights its node.
    line: text(raw.line),
  };
}

/**
 * Fold one mark in: done is final, active only lights a node that is dark. One node runs at a time: a node marked
 * active is done once another node is marked active (the run moved on; most nodes send no frame when they end). The
 * same object back when nothing changes.
 */
export function addMark(marks: Marks, mark: FrameMark): Marks {
  // Undefined for a node not marked yet (the record type does not say so).
  const had = marks[mark.node] as MarkState | undefined;
  if (had === "done" || had === mark.state) return marks;
  const next: Record<string, MarkState> = { ...marks, [mark.node]: mark.state };
  const others = mark.state === "active" ? Object.entries(marks) : [];
  for (const [node, state] of others)
    if (node !== mark.node && state === "active") next[node] = "done";
  return next;
}

/** A raw frame in, the marks out (the same object when the frame lights nothing). */
export function markFrame(marks: Marks, raw: Record<string, unknown>): Marks {
  const shape = frameShapeOf(raw);
  const mark = shape ? nodeOfFrame(shape) : null;
  return mark ? addMark(marks, mark) : marks;
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

export type ResolvedRow = { row: TraceStep; node: string | null };

/**
 * Every row's node: the server's `node` field when the response carries one (and the registry knows it), otherwise
 * `nodeOf` over the row with its parent. `null` when no node
 * claims the row ("unmapped"). `known` is the registry's node ids; a node the registry does not list counts as
 * unmapped. Rows come back in the order given.
 */
export function resolveRows(
  steps: readonly TraceStep[],
  known?: ReadonlySet<string>
): ResolvedRow[] {
  const bySeq = new Map(steps.map((s) => [s.seq, s]));
  return steps.map((row) => {
    const served = text(row.node);
    let node: string | null;
    if (served) {
      node = served;
    } else {
      const parent = row.parentSeq === null ? undefined : bySeq.get(row.parentSeq);
      const ctx: StepContext = {
        parent: parent ? { kind: parent.kind, label: parent.label } : null,
      };
      node = nodeOf(row, ctx);
    }
    if (node !== null && !(known ? known.has(node) : isMoeNodeId(node))) node = null;
    return { row, node };
  });
}

export function unmappedRows(rows: readonly ResolvedRow[]): TraceStep[] {
  return rows.filter((r) => r.node === null).map((r) => r.row);
}

export function rowsOfNode(rows: readonly ResolvedRow[], node: string): TraceStep[] {
  return rows.filter((r) => r.node === node).map((r) => r.row);
}

const timeOf = (s: TraceStep): number => {
  const t = Date.parse(s.startedAt);
  return Number.isNaN(t) ? 0 : t;
};

/** Replay order: by when a step started, then by seq (rows can land out of seq order). Does not change its input. */
export function replayOrder(rows: readonly ResolvedRow[]): ResolvedRow[] {
  return rows.slice().sort((a, b) => timeOf(a.row) - timeOf(b.row) || a.row.seq - b.row.seq);
}

export const REPLAY_SPEED = 10;
const REPLAY_MIN_MS = 40;
const REPLAY_MAX_MS = 2000;

/**
 * How long to wait before row `index` lights during playback: the gap between its start and the one before it,
 * at ten times real time, kept between a blink and two seconds so long waits do not stall the replay.
 */
export function replayDelayMs(rows: readonly ResolvedRow[], index: number): number {
  const here = rows[index];
  const before = rows[index - 1];
  if (!here || !before) return REPLAY_MIN_MS;
  const gap = (timeOf(here.row) - timeOf(before.row)) / REPLAY_SPEED;
  return Math.min(REPLAY_MAX_MS, Math.max(REPLAY_MIN_MS, Number.isFinite(gap) ? gap : 0));
}

// ---------------------------------------------------------------------------
// Lighting
// ---------------------------------------------------------------------------

export type NodeState = "dark" | MarkState;

export type NodeLight = {
  state: NodeState;
  /** Rows the record holds for the node. */
  rows: number;
  usd: number;
  ms: number;
  /** The model and host of the node's last row that names one. */
  model: string | null;
  host: string | null;
  /** Tokens across the node's rows: sent (cached ones included) and written. */
  tokensIn: number;
  tokensOut: number;
};

const finite = (n: number): number => (Number.isFinite(n) ? n : 0);

/**
 * `reached`: nodes that write no rows in a turn but that this run reached through its other records (its offers, jobs
 * and filings, `reachedNodes` in trace-shapes.ts). They light from rows like any other node, and are drawn solid.
 */
export function lightNodes(
  nodes: readonly { id: string; records: boolean }[],
  input: {
    marks?: Marks;
    rows?: readonly ResolvedRow[];
    reached?: ReadonlySet<string>;
    /**
     * The run is live. A node's row lands each time one of its steps ends, so a node that writes many (the research
     * loop's calls) has rows while it is still running: while live, a node the frames say is running shows as running
     * even when it has rows. Once the run is over, rows decide.
     */
    running?: boolean;
  } = {}
): Record<string, NodeLight> {
  const out: Record<string, NodeLight> = {};
  const records = new Map<string, boolean>();
  for (const n of nodes) {
    records.set(n.id, n.records || (input.reached?.has(n.id) ?? false));
    out[n.id] = {
      state: "dark",
      rows: 0,
      usd: 0,
      ms: 0,
      model: null,
      host: null,
      tokensIn: 0,
      tokensOut: 0,
    };
  }
  const lastModelSeq = new Map<string, number>();
  for (const { row, node } of input.rows ?? []) {
    if (!node || !records.get(node)) continue;
    const light = out[node]!;
    light.state = "done";
    light.rows += 1;
    light.usd += finite(row.usd);
    light.ms += finite(row.ms);
    light.tokensIn += finite(row.tokens?.input ?? 0);
    light.tokensOut += finite(row.tokens?.output ?? 0);
    if (row.model && row.seq >= (lastModelSeq.get(node) ?? -Infinity)) {
      lastModelSeq.set(node, row.seq);
      light.model = row.model;
      light.host = row.host;
    }
  }
  for (const [node, state] of Object.entries(input.marks ?? {})) {
    const light = out[node];
    if (!light || !records.get(node)) continue;
    if (light.state === "done" && !(input.running && state === "active")) continue;
    light.state = state;
  }
  return out;
}
