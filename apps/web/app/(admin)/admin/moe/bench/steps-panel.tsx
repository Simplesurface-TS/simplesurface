"use client";

/**
 * The Steps tab (the spec's Steps board). While a turn runs: live rows from the stream. Once it is done and the record
 * is there: the persisted rows as a table (seq, kind, node, label, time, cost, tokens in · cached · out, model),
 * indented under their parent step; a row opens under itself to show its input and output, its prompt and reply side
 * by side, or a tool's arguments, result and the check that decided it. A record switch reads the turn's other records
 * (its offers, jobs, filings, post-turn requests). The map's inspector and the job panel reuse the row and the table
 * (compact: seq, label, time, cost).
 */

import { memo, useEffect, useMemo, useState } from "react";

import { traceIdForRecord, type BenchRecordRef, type TraceStep } from "@simplesurface/shared";

import { errorLine, formatMs, formatUsd, getBenchSteps } from "@/lib/moe-bench/bench-api";
import { Banner, Panel, Seg, btnClass, segClass } from "./bench-ui";
import { DOC_COPY } from "@/lib/moe-bench/docs-api";
import { DetailPanels, FullRecord, Payload } from "./record-views";
import { bodiesLeftOut, type StepSource } from "./step-bodies";
import { stepDetail, type StepDetail } from "./trace-shapes";
import type { LiveStep } from "./use-bench-run";
import type { LinkedPost } from "./use-bench-records";

export interface Row {
  key: string;
  /** The record's seq; null for a row seen on the stream. */
  seq: number | null;
  depth: number;
  kind: string;
  label: string;
  ms: number | null;
  usd: number | null;
  model: string | null;
  /** The node that wrote it, when the record names one. */
  node: string | null;
  /** "in · cached · out", blank when the row used no model. */
  tokens: string;
  input: unknown;
  output: unknown;
  cut: boolean;
  /** The full record beyond the summary (a model call's prompt and reply; a tool's args, result and decision). */
  detail: StepDetail | null;
  /** Bodies the served row left out (sizes in bytes): read whole, on demand, from `source`. */
  bodies: { prompt?: number; reply?: number; toolResult?: number } | null;
  /** Where the row lives, for the one-row read; null for a live row. */
  source: StepSource | null;
}

function isCut(value: unknown): boolean {
  return typeof value === "object" && value !== null && (value as { cut?: unknown }).cut === true;
}

function hasValue(value: unknown): boolean {
  return value !== null && value !== undefined;
}

function tokensOf(t: TraceStep["tokens"]): string {
  if (!t || (!t.input && !t.output)) return "";
  const f = (v: number | undefined) => (v ?? 0).toLocaleString();
  return `${f(t.input)} · ${f(t.cachedInput)} · ${f(t.output)}`;
}

/**
 * Nesting depth from `parentSeq`; a parent that is missing counts as no parent. `source`: where the rows live (one
 * record), or a step's own (rows of several records, as the job panel shows), for reading a row's bodies.
 */
export function rowsFromSteps(
  steps: TraceStep[],
  source: StepSource | null | ((step: TraceStep) => StepSource | null) = null
): Row[] {
  const bySeq = new Map(steps.map((s) => [s.seq, s]));
  const depthOf = (step: TraceStep): number => {
    let depth = 0;
    let parent = step.parentSeq !== null ? bySeq.get(step.parentSeq) : undefined;
    while (parent && depth < 8) {
      depth += 1;
      parent = parent.parentSeq !== null ? bySeq.get(parent.parentSeq) : undefined;
    }
    return depth;
  };
  const sourceOf = typeof source === "function" ? source : () => source;
  return steps.map((s) => {
    const src = sourceOf(s);
    return {
      key: src ? `${src.roundId}:${s.seq}` : `s${s.seq}`,
      seq: s.seq,
      depth: depthOf(s),
      kind: s.kind,
      label: s.label,
      ms: s.ms,
      usd: s.usd,
      model: s.model,
      node: s.node ?? null,
      tokens: tokensOf(s.tokens),
      input: s.input,
      output: s.output,
      cut: isCut(s.input) || isCut(s.output),
      detail: stepDetail(s),
      bodies: bodiesLeftOut(s) ? (s.bodies ?? null) : null,
      source: src,
    };
  });
}

function rowsFromLive(live: LiveStep[]): Row[] {
  return live.map((s) => ({
    key: s.key,
    seq: null,
    depth: 0,
    kind: s.kind,
    label: s.detail ? `${s.label} · ${s.detail}` : s.label,
    ms: s.ms,
    usd: null,
    model: null,
    node: null,
    tokens: "",
    input: s.input,
    output: s.output,
    cut: false,
    detail: null,
    bodies: null,
    source: null,
  }));
}

const FULL_GRID = "grid-cols-[52px_64px_136px_minmax(0,1fr)_60px_64px_128px_128px]";
const COMPACT_GRID = "grid-cols-[48px_minmax(0,1fr)_56px_56px]";

/** One row: a line of the table that opens under itself. Memoised: a live turn re-renders the panel per word. */
export const StepRow = memo(function StepRow({
  row,
  compact = false,
}: {
  row: Row;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const opens = hasValue(row.input) || hasValue(row.output) || !!row.detail?.any || !!row.bodies;
  const cell = "min-w-0 truncate";
  return (
    <div
      role="row"
      data-testid="step-row"
      data-open={open ? "true" : "false"}
      className={`border-t border-[#EEF0F3] ${open ? "bg-[#F7FBFB] shadow-[inset_3px_0_0_var(--bench-accent)]" : ""}`}
    >
      <div
        className={`grid ${compact ? COMPACT_GRID : FULL_GRID} items-center gap-x-2.5 px-3 py-[7px] text-[13px]`}
      >
        <span role="cell" className="flex items-center gap-1">
          {opens ? (
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${open ? "Close" : "Open"} row ${row.seq ?? ""} ${row.label}`}
              onClick={() => setOpen((v) => !v)}
              className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--bench-ink-3)] hover:bg-[var(--bench-ground)]"
            >
              <span aria-hidden="true">{open ? "▾" : "▸"}</span>
            </button>
          ) : (
            <span className="w-5" />
          )}
          <span className="text-xs">{row.seq ?? ""}</span>
        </span>
        {compact ? null : (
          <span role="cell" className={`${cell} text-xs uppercase text-[var(--bench-ink-2)]`}>
            {row.kind}
          </span>
        )}
        {compact ? null : (
          <span role="cell" className={`${cell} font-mono text-xs`}>
            {row.node ?? ""}
          </span>
        )}
        <span role="cell" className="min-w-0 text-left" style={{ paddingLeft: row.depth * 16 }}>
          {compact ? (
            <span className="mr-1.5 text-xs uppercase text-[var(--bench-ink-3)]">{row.kind}</span>
          ) : null}
          <span className="break-words">{row.label}</span>
          {row.cut ? (
            <span className="ml-2 rounded bg-[var(--bench-amber-bg)] px-1.5 py-0.5 text-xs text-[var(--bench-amber-ink)]">
              cut
            </span>
          ) : null}
          {compact && row.model ? (
            <span className="block truncate text-xs text-[var(--bench-ink-3)]">{row.model}</span>
          ) : null}
        </span>
        <span role="cell" className="whitespace-nowrap text-right text-xs">
          {row.ms === null ? "" : formatMs(row.ms)}
        </span>
        <span role="cell" className="whitespace-nowrap text-right text-xs">
          {row.usd === null || row.usd === 0 ? "" : formatUsd(row.usd)}
        </span>
        {compact ? null : (
          <span role="cell" className={`${cell} text-xs`}>
            {row.tokens}
          </span>
        )}
        {compact ? null : (
          <span role="cell" className={`${cell} text-xs`}>
            {row.model ?? ""}
          </span>
        )}
      </div>
      {open ? (
        <div className={`flex flex-col gap-2 pb-3.5 pr-4 ${compact ? "pl-3" : "pl-[132px]"}`}>
          {hasValue(row.input) ? <Payload title="Input" value={row.input} /> : null}
          {hasValue(row.output) ? <Payload title="Output" value={row.output} /> : null}
          {row.detail?.any ? <DetailPanels detail={row.detail} /> : null}
          {row.bodies && row.source && row.seq !== null ? (
            <FullRecord source={row.source} seq={row.seq} bodies={row.bodies} defaultOpen />
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

/** The rows as a table. `compact` (the inspector, the job panel): seq, label, time, cost. */
export function StepsTable({ rows, compact = false }: { rows: Row[]; compact?: boolean }) {
  return (
    <div
      role="table"
      className="overflow-x-auto rounded-lg border border-[var(--bench-line)] bg-white"
    >
      <div className={compact ? "" : "min-w-[56rem]"}>
        <div
          role="row"
          className={`grid ${compact ? COMPACT_GRID : FULL_GRID} gap-x-2.5 bg-[#F7F8FA] px-3 py-2 text-xs font-semibold uppercase tracking-[0.05em] text-[var(--bench-ink-3)]`}
        >
          <span role="columnheader">Seq</span>
          {compact ? null : <span role="columnheader">Kind</span>}
          {compact ? null : <span role="columnheader">Node</span>}
          <span role="columnheader">Label</span>
          <span role="columnheader" className="text-right">
            Time
          </span>
          <span role="columnheader" className="text-right">
            Cost
          </span>
          {compact ? null : <span role="columnheader">Tokens in · cached · out</span>}
          {compact ? null : <span role="columnheader">Model</span>}
        </div>
        {rows.map((row) => (
          <StepRow key={row.key} row={row} compact={compact} />
        ))}
      </div>
    </div>
  );
}

/**
 * Narrow the persisted rows to the ones a map node wrote (the node's name, and the seqs of its rows). `node`: the
 * node's id, which also picks the post-turn records about it (their rows are another record's, so not by seq).
 */
export type NodeFilter = { label: string; seqs: ReadonlySet<number>; node?: string };

/** What a post-turn record is, as its heading says. */
const POST_WORDS: Record<string, string> = {
  "chat.next_questions": "Next questions",
  "chat.replies": "Reply chips",
};

/** The post-turn records under the turn (next questions, reply chips): each its own record, so its own table. */
function PostRecords({ posts }: { posts: readonly LinkedPost[] }) {
  return (
    <div data-testid="steps-post-records" className="flex flex-col gap-2">
      <div className="text-xs font-semibold uppercase tracking-[0.05em] text-[var(--bench-ink-3)]">
        After the turn
      </div>
      {posts.map((p) => (
        <PostRecord key={p.ref.recordId} post={p} />
      ))}
    </div>
  );
}

function PostRecord({ post }: { post: LinkedPost }) {
  const rows = useMemo(() => rowsFromSteps(post.steps, post.source), [post]);
  return (
    <div data-testid="steps-post-record" data-node={post.node ?? ""}>
      <p className="mb-1 text-xs text-[var(--bench-ink-2)]">
        {`${(post.node && POST_WORDS[post.node]) ?? "A request after the turn"} · ${formatUsd(post.ref.usd)}`}
      </p>
      <StepsTable rows={rows} />
    </div>
  );
}

const MODEL_AND_TOOL = new Set(["model", "search", "read", "calc", "file", "report", "write"]);

/** Another record of the chat (an offer's, a job's, a filing's), read when its chip is picked. */
function useLinkedRecord(source: StepSource | null, recordId: string | null) {
  const [state, setState] = useState<{
    id: string;
    steps: TraceStep[] | null;
    error: string | null;
  } | null>(null);
  const runId = source?.runId ?? null;
  useEffect(() => {
    if (!runId || !recordId) return;
    let alive = true;
    setState({ id: recordId, steps: null, error: null });
    getBenchSteps(runId, { roundId: recordId })
      .then((res) => alive && setState({ id: recordId, steps: res.steps, error: null }))
      .catch(
        (err: unknown) =>
          alive &&
          setState({
            id: recordId,
            steps: null,
            error: errorLine(err, "Could not read that record."),
          })
      );
    return () => {
      alive = false;
    };
  }, [runId, recordId]);
  return state && state.id === recordId ? state : null;
}

export function StepsPanel({
  live,
  steps,
  note,
  running,
  traceOn,
  traceUrlBase = null,
  rounds,
  roundId,
  onSelectRound,
  nodeFilter,
  onClearNodeFilter,
  source,
  linked = [],
  posts = [],
  onOpenJob,
}: {
  live: LiveStep[];
  steps: TraceStep[] | null;
  note: string | null;
  running: boolean;
  traceOn: boolean | null;
  /** The trace viewer's address for a trace (BenchRunsResponse.traceViewer): null hides "Open trace". */
  traceUrlBase?: string | null;
  rounds: string[];
  roundId: string | null;
  onSelectRound: (roundId: string) => void;
  nodeFilter?: NodeFilter | null;
  onClearNodeFilter?: () => void;
  /** The record on screen, for reading a row's bodies when it is opened. */
  source?: StepSource | null;
  /** The turn's other records (BenchStepsResponse.linked): the record switch. */
  linked?: BenchRecordRef[];
  /** The post-turn records linked to the turn on screen (next questions, reply chips), shown under its rows. */
  posts?: readonly LinkedPost[];
  /** Opens a job, an offer or a filing in the job panel (a filing: its before and after). */
  onOpenJob?: (jobId: string) => void;
}) {
  // The record switch: the turn itself (null), or one of its linked records.
  const [record, setRecord] = useState<string | null>(null);
  useEffect(() => setRecord(null), [source?.runId, source?.roundId]);
  const other = useLinkedRecord(source ?? null, record);
  const [modelAndTool, setModelAndTool] = useState(false);

  const persisted = !running && steps !== null && steps.length > 0;
  const recordSource = useMemo<StepSource | null>(
    () => (record && source ? { runId: source.runId, roundId: record } : (source ?? null)),
    [record, source]
  );
  const shownSteps = record ? (other?.steps ?? null) : steps;
  // Built once per new answer (not per render: a live turn re-renders for every streamed word), so the memoised
  // rows below see the same objects and do not re-parse their records.
  const allRows = useMemo(
    () =>
      record
        ? rowsFromSteps(shownSteps ?? [], recordSource)
        : persisted
          ? rowsFromSteps(steps, source ?? null)
          : rowsFromLive(live),
    [record, shownSteps, recordSource, persisted, steps, live, source]
  );
  const filter = persisted && !record ? (nodeFilter ?? null) : null;
  const rows = useMemo(() => {
    let out = filter ? allRows.filter((r) => r.seq !== null && filter.seqs.has(r.seq)) : allRows;
    if (modelAndTool) out = out.filter((r) => MODEL_AND_TOOL.has(r.kind));
    return out;
  }, [filter, allRows, modelAndTool]);
  const totalUsd = (shownSteps ?? []).reduce((sum, s) => sum + s.usd, 0);
  const shownPosts =
    persisted && !record
      ? posts.filter((p) => !filter || (filter.node !== undefined && filter.node === p.node))
      : [];
  const turnNo = roundId ? rounds.indexOf(roundId) + 1 : 0;
  // The record on screen in the trace viewer, once it is recorded.
  const traceId =
    traceUrlBase && (persisted || record) && recordSource
      ? traceIdForRecord(recordSource.roundId)
      : null;
  const scopes = linked.filter((l) => l.steps > 0);
  // The turn's filings, one row each (by its fil- id), each with its way to the before and after.
  const filings = [
    ...new Map(
      linked.filter((l) => l.scope === "filing" && l.jobId).map((l) => [l.jobId!, l] as const)
    ).values(),
  ];

  return (
    <Panel aria-label="Steps" className="min-w-0 overflow-clip">
      <div className="flex flex-wrap items-center gap-3.5 border-b border-[var(--bench-line)] px-3.5 py-2.5 text-xs text-[var(--bench-ink-2)]">
        <b className="text-[13px] font-semibold text-[var(--bench-ink)]">
          {persisted || record
            ? `Recorded steps (${allRows.length}) · ${formatUsd(totalUsd)}`
            : running
              ? "Live steps"
              : "Steps seen on the stream"}
        </b>
        {rounds.length > 1 ? (
          <label className="flex items-center gap-1.5">
            Turn
            <select
              aria-label="Turn"
              className="h-7 rounded-md border border-[var(--bench-tile-line)] bg-white px-1.5 text-xs"
              value={roundId ?? ""}
              onChange={(e) => onSelectRound(e.target.value)}
            >
              {rounds.map((r, i) => (
                <option key={r} value={r}>
                  {`Turn ${i + 1}`}
                </option>
              ))}
            </select>
          </label>
        ) : turnNo > 0 ? (
          <span>{`Turn ${turnNo}`}</span>
        ) : null}
        {scopes.length > 0 && source ? (
          <>
            <span className="text-[var(--bench-ink-3)]">Record</span>
            <Seg label="Record">
              <button
                type="button"
                aria-pressed={record === null}
                className={`${segClass(record === null)} h-[26px]! font-mono text-xs!`}
                onClick={() => setRecord(null)}
              >
                turn
              </button>
              {scopes.map((l) => (
                <button
                  key={l.recordId}
                  type="button"
                  aria-pressed={record === l.recordId}
                  title={l.jobId ?? l.recordId}
                  className={`${segClass(record === l.recordId)} h-[26px]! font-mono text-xs!`}
                  onClick={() => setRecord(l.recordId)}
                >
                  {`${l.scope}${l.format ? ` ${l.format}` : ""} · ${l.steps}`}
                </button>
              ))}
            </Seg>
          </>
        ) : null}
        {traceId ? (
          <a
            href={`${traceUrlBase}${traceId}`}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="steps-open-trace"
            className={btnClass("secondary", true)}
          >
            Open trace
          </a>
        ) : null}
        <label className="ml-auto inline-flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={modelAndTool}
            onChange={(e) => setModelAndTool(e.target.checked)}
            className="accent-[var(--bench-accent)]"
          />
          {`Model and tool rows only${modelAndTool ? ` (${rows.length} of ${allRows.length})` : ""}`}
        </label>
      </div>

      <div className="flex flex-col gap-2 p-3">
        {filter ? (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <span>
              Showing the rows of <strong>{filter.label}</strong> ({rows.length} of {allRows.length}
              )
            </span>
            <button
              type="button"
              onClick={onClearNodeFilter}
              className="h-[26px] rounded-md border border-[var(--bench-tile-line)] bg-white px-2 text-xs hover:bg-[var(--bench-ground)]"
            >
              Show all
            </button>
          </p>
        ) : null}

        {traceOn === false ? (
          <Banner tone="amber">
            The turn record is off on this server, so only the live steps below are available.
          </Banner>
        ) : null}
        {running ? (
          <Banner tone="amber">
            <b>Still being recorded.</b> Rows land as each step ends; the map refreshes every
            second.
          </Banner>
        ) : null}
        {filings.length > 0 && onOpenJob ? (
          <ul
            data-testid="steps-filings"
            className="m-0 flex list-none flex-col gap-1 rounded-lg border border-[var(--bench-line)] bg-white p-0 text-xs"
          >
            {filings.map((f) => (
              <li
                key={f.jobId}
                className="flex flex-wrap items-center gap-2 px-3 py-1.5"
                data-testid="steps-filing-row"
              >
                <b className="font-semibold">Filing</b>
                <span className="font-mono text-[var(--bench-ink-3)]">{f.jobId}</span>
                <span className="text-[var(--bench-ink-3)]">{`${f.steps} rows · ${formatUsd(f.usd)}`}</span>
                <span className="flex-1" />
                <button
                  type="button"
                  data-testid="steps-filing-open"
                  onClick={() => onOpenJob(f.jobId!)}
                  className={btnClass("secondary", true)}
                >
                  {DOC_COPY.beforeAfter}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {record && other?.error ? <Banner tone="red">{other.error}</Banner> : null}
        {note && !persisted && !record ? (
          <p className="text-sm text-[var(--bench-ink-2)]">{note}</p>
        ) : null}

        {rows.length === 0 && filter && shownPosts.length > 0 ? null : rows.length === 0 ? (
          <p className="rounded-lg border border-[var(--bench-line)] bg-white p-4 text-sm text-[var(--bench-ink-3)]">
            {record && !other?.steps
              ? "Reading the record…"
              : running
                ? "Waiting for the first step…"
                : filter
                  ? "No rows for this node."
                  : "No steps yet. Ask Moe in the docked chat, or open a run from Runs."}
          </p>
        ) : (
          <StepsTable rows={rows} />
        )}
        {shownPosts.length > 0 ? <PostRecords posts={shownPosts} /> : null}
      </div>
    </Panel>
  );
}
