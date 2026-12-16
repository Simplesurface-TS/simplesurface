"use client";

/**
 * The Evals tab: pick a set, Run, watch the cases go by, read each check,
 * and compare with an earlier batch.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { turnOutcome, type BenchBatchSummary, type BenchResultRow } from "@simplesurface/shared";

import {
  errorLine,
  formatMs,
  formatUsd,
  listBenchBatches,
  listBenchResults,
  getBenchSet,
  listBenchSets,
  type BenchSetSummary,
} from "@/lib/moe-bench/bench-api";
import { TERM_HINTS } from "./bench-help";
import { useContentStoreContext } from "@/lib/moe-bench/content-api";
import { ContentEditor } from "./content-editor";
import {
  BENCH_TIERS,
  DEFAULT_BENCH_TIER,
  tierOf,
  type BenchTier,
} from "@/lib/moe-bench/bench-tier";
import { FileJobItem } from "./files-panel";
import { ResultsTable, commonTier, linesFromRows } from "./results-table";
import type { RunRef } from "./use-bench-run";
import { MAX_REPEATS, useEvalRunner, type ResultLine, type TurnStatus } from "./use-eval-runner";

const STATUS_WORDS: Record<TurnStatus, string> = {
  pending: "Waiting",
  running: "Running",
  filing: "Making the file",
  grading: "Grading",
  graded: "Graded",
  not_graded: "Not graded",
  error: "Failed",
  skipped: "Skipped",
};

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
}

function batchText(b: BenchBatchSummary): string {
  return `${when(b.createdAt)} · ${b.passed}/${b.total} passed${b.notGraded ? ` · ${b.notGraded} not graded` : ""} · ${formatUsd(b.usd)} · ${formatMs(b.ms)} · ${b.tier}`;
}

/** A turn of a running set that has finished one way or another (its run, if any, is in the record now). */
const SETTLED: ReadonlySet<TurnStatus> = new Set(["graded", "not_graded", "error", "skipped"]);

const PICKS_KEY = "bench-evals-picks";

/** The picks kept for this tab session; a browser that refuses storage just starts from the defaults. */
function readPicks(): { onDraft: boolean; tier: BenchTier } {
  try {
    const v = JSON.parse(window.sessionStorage.getItem(PICKS_KEY) ?? "null") as {
      onDraft?: unknown;
      tier?: unknown;
    } | null;
    return {
      onDraft: v?.onDraft === true,
      tier: (typeof v?.tier === "string" ? tierOf(v.tier) : null) ?? DEFAULT_BENCH_TIER,
    };
  } catch {
    return { onDraft: false, tier: DEFAULT_BENCH_TIER };
  }
}

function writePicks(picks: { onDraft: boolean; tier: BenchTier }): void {
  try {
    window.sessionStorage.setItem(PICKS_KEY, JSON.stringify(picks));
  } catch {
    /* storage is a convenience */
  }
}

export function EvalsPanel({
  onRows,
  onOpenRun,
  onOpenJob,
  onTurnSettled,
}: {
  /** Told the stored result rows of the batch on show, so the job panel can read a deck's measures from them. */
  onRows?: (rows: BenchResultRow[]) => void;
  /** A graded row's Detail opens the run behind it in Steps, and the file job it started. */
  onOpenRun?: (run: RunRef) => void;
  onOpenJob?: (jobId: string) => void;
  /** A turn of the running set finished: the runs list reads again. */
  onTurnSettled?: () => void;
}) {
  const [sets, setSets] = useState<BenchSetSummary[] | null>(null);
  const [setId, setSetId] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [batches, setBatches] = useState<BenchBatchSummary[]>([]);
  // What the table shows: the batch in hand (live or stored) and the one it is compared with.
  const [shownBatchId, setShownBatchId] = useState<string | null>(null);
  const [shownLines, setShownLines] = useState<ResultLine[] | null>(null);
  const [compareId, setCompareId] = useState("");
  const [compareLines, setCompareLines] = useState<ResultLine[] | null>(null);
  // The tier the next run goes out at (casual unless picked).
  // The tier and "Run on my drafts" are the admin's picks: they stay as left across set, case and Times changes and
  // after a run, and across a remount of this panel (they are kept for the tab session).
  const [tier, setTier] = useState<BenchTier>(() => readPicks().tier);
  // Any set runs on the published content or on your drafts (all of them: a model or prompt drafted for one step is
  // tried under decks, core or canvas alike). A set stored as bench content (golden conversations) is also edited here.
  const store = useContentStoreContext();
  const [editing, setEditing] = useState(false);
  const [onDraft, setOnDraft] = useState(() => readPicks().onDraft);
  useEffect(() => writePicks({ onDraft, tier }), [onDraft, tier]);
  const contentKey = sets?.find((s) => s.id === setId)?.contentKey ?? null;
  const setRow = contentKey && store ? store.rowOf(contentKey) : null;
  const hasDraft = (store?.drafts.length ?? 0) > 0;
  // The drafts are still being read: the tick stands (and the run goes out on drafts) rather than silently reading
  // as off. Only a store that has loaded and holds no drafts turns the tick off.
  const draftsPending = store?.status === "loading";
  const draftsAvailable = hasDraft || draftsPending;
  const runOnDraft = onDraft && draftsAvailable;
  // One case, repeated: "" is the whole set (today's run). The case list is read only when a set is picked.
  const [caseId, setCaseId] = useState("");
  const [times, setTimes] = useState(1);
  const [caseList, setCaseList] = useState<{ id: string; title: string }[]>([]);

  const refreshBatches = useCallback(async (forSet: string) => {
    try {
      setBatches(await listBenchBatches(forSet));
    } catch (err) {
      setLoadError(errorLine(err, "Could not load the earlier batches."));
    }
  }, []);

  const { state, start, cancel } = useEvalRunner((finishedSetId) => {
    void refreshBatches(finishedSetId);
  });

  useEffect(() => {
    let cancelled = false;
    listBenchSets()
      .then((list) => {
        if (cancelled) return;
        setSets(list);
        setSetId((cur) => cur || list[0]?.id || "");
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setSets([]);
          setLoadError(errorLine(err, "Could not load the sets."));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (setId) void refreshBatches(setId);
  }, [setId, refreshBatches]);

  // The set's cases for the picker (as your drafts have them, when the run is on them). Ticking the drafts box only
  // re-reads the list: the case picked stays unless the list no longer has it. A new set starts on all cases (pickSet).
  useEffect(() => {
    if (!setId) return;
    let cancelled = false;
    getBenchSet(setId, runOnDraft ? "draft" : undefined)
      .then((set) => {
        if (cancelled) return;
        const list = set.cases.map((c) => ({ id: c.id, title: c.title }));
        setCaseList(list);
        setCaseId((cur) => (list.some((c) => c.id === cur) ? cur : ""));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [setId, runOnDraft]);

  // The batch being run is the one on show; its lines come from the runner as they are graded.
  const liveLines = useMemo(
    () => state.turns.flatMap((t) => (t.result ? [t.result] : [])),
    [state.turns]
  );
  const showingLive = state.batchId !== null && shownBatchId === state.batchId;
  // Once the run is over its stored rows replace the live lines: they say what each turn ran on and the job it made.
  const lines = showingLive && !(shownLines && !state.running) ? liveLines : shownLines;
  // The tier of what is on show and of what it is compared with: the run's own, or the API's on the rows.
  const shownTier = showingLive ? state.tier : (commonTier(shownLines) ?? null);
  const compareTier = commonTier(compareLines) ?? null;

  // A batch just run: its stored rows (they hold the workspaces and times that tie a job to its measures).
  const runBatchId = state.batchId;
  const runDone = !state.running;
  useEffect(() => {
    if (!runBatchId || !runDone) return;
    let cancelled = false;
    listBenchResults(runBatchId)
      .then((rows) => {
        if (cancelled) return;
        onRows?.(rows);
        if (rows.length) setShownLines(linesFromRows(rows));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // onRows is a state setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runBatchId, runDone]);

  // Each turn of the running set that finishes tells the page once (the runs list reads again), not on a timer.
  const settledCount = state.turns.filter((t) => SETTLED.has(t.status)).length;
  const seenSettled = useRef(0);
  const onTurnSettledRef = useRef(onTurnSettled);
  onTurnSettledRef.current = onTurnSettled;
  useEffect(() => {
    const before = seenSettled.current;
    seenSettled.current = settledCount;
    if (settledCount > before) onTurnSettledRef.current?.();
  }, [settledCount]);

  // Starting a run puts that batch on show.
  useEffect(() => {
    if (state.batchId) {
      setShownBatchId(state.batchId);
      setShownLines(null);
      setCompareId("");
      setCompareLines(null);
    }
  }, [state.batchId]);

  async function showBatch(batchId: string) {
    setShownBatchId(batchId);
    setCompareId("");
    setCompareLines(null);
    if (!batchId) {
      setShownLines(null);
      return;
    }
    try {
      const rows = await listBenchResults(batchId);
      onRows?.(rows);
      setShownLines(linesFromRows(rows));
      setLoadError(null);
    } catch (err) {
      setLoadError(errorLine(err, "Could not load that batch."));
    }
  }

  async function chooseCompare(batchId: string) {
    setCompareId(batchId);
    if (!batchId) {
      setCompareLines(null);
      return;
    }
    try {
      setCompareLines(linesFromRows(await listBenchResults(batchId)));
      setLoadError(null);
    } catch (err) {
      setCompareLines(null);
      setLoadError(errorLine(err, "Could not load the batch to compare with."));
    }
  }

  const titles = useMemo(
    () => Object.fromEntries(state.turns.map((t) => [t.caseId, t.caseTitle])),
    [state.turns]
  );

  // A batch picked from the list that is not the live one: the table shows it; "Run" is unaffected.
  const otherBatches = batches.filter((b) => b.batchId !== shownBatchId);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs font-semibold uppercase tracking-wider text-gray-600">
          Set
          <select
            aria-label="Set"
            className="mt-1 block rounded border border-gray-300 bg-white px-2 py-1.5 text-sm font-normal normal-case tracking-normal"
            value={setId}
            disabled={state.running || !sets || sets.length === 0}
            onChange={(e) => {
              if (e.target.value !== setId) {
                setCaseId("");
                setCaseList([]);
              }
              setSetId(e.target.value);
              setEditing(false);
            }}
          >
            {(sets ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
                {` (${s.cases} cases)`}
              </option>
            ))}
          </select>
        </label>
        <label
          title={TERM_HINTS.tier}
          className="text-xs font-semibold uppercase tracking-wider text-gray-600"
        >
          Tier
          <select
            aria-label="Tier"
            className="mt-1 block rounded border border-gray-300 bg-white px-2 py-1.5 text-sm font-normal normal-case tracking-normal"
            value={tier}
            disabled={state.running}
            onChange={(e) => setTier(tierOf(e.target.value) ?? DEFAULT_BENCH_TIER)}
          >
            {BENCH_TIERS.map((t) => (
              <option key={t} value={t}>
                {t === "casual" ? "Casual" : "Serious"}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs font-semibold uppercase tracking-wider text-gray-600">
          Case
          <select
            aria-label="Case"
            className="mt-1 block max-w-xs rounded border border-gray-300 bg-white px-2 py-1.5 text-sm font-normal normal-case tracking-normal"
            value={caseId}
            disabled={state.running || caseList.length === 0}
            onChange={(e) => setCaseId(e.target.value)}
          >
            <option value="">All cases</option>
            {caseList.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
        {caseId ? (
          <label className="text-xs font-semibold uppercase tracking-wider text-gray-600">
            Times
            <input
              type="number"
              aria-label="Times"
              min={1}
              max={MAX_REPEATS}
              className="mt-1 block w-16 rounded border border-gray-300 bg-white px-2 py-1.5 text-sm font-normal normal-case tracking-normal"
              value={times}
              disabled={state.running}
              onChange={(e) =>
                setTimes(
                  Math.min(MAX_REPEATS, Math.max(1, Math.floor(Number(e.target.value)) || 1))
                )
              }
            />
          </label>
        ) : null}
        <button
          type="button"
          disabled={state.running || !setId}
          onClick={() =>
            void start(setId, {
              tier,
              ...(runOnDraft ? { content: "draft" } : {}),
              ...(caseId ? { caseId, times } : {}),
            })
          }
          className="rounded bg-gray-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Run
        </button>
        {state.running ? (
          <button
            type="button"
            onClick={() => void cancel()}
            className="rounded border border-red-300 bg-white px-4 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
          >
            Cancel
          </button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-1.5 text-xs text-gray-700">
          <input
            type="checkbox"
            aria-label="Run on my drafts"
            checked={runOnDraft}
            disabled={state.running || !draftsAvailable}
            onChange={(e) => setOnDraft(e.target.checked)}
          />
          {hasDraft
            ? "Run on my drafts (every draft you have, this set's included)"
            : "Runs the published content (no drafts)"}
        </label>
        {contentKey ? (
          <button
            type="button"
            disabled={!setRow}
            onClick={() => setEditing((v) => !v)}
            className="rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-40"
          >
            {editing ? "Close the set" : "View or edit the set"}
          </button>
        ) : null}
      </div>
      {editing && setRow && store ? (
        <div data-testid="set-editor" className="space-y-1">
          <p className="text-xs text-gray-500">
            The set as JSON: each case is a conversation, each turn an ask with its pass criteria
            (expect). Add to drafts checks it and says in plain words what is wrong; publish it with
            the bench&apos;s Publish, like any other content.
          </p>
          <ContentEditor
            key={setRow.key}
            row={setRow}
            store={store}
            onClose={() => setEditing(false)}
          />
        </div>
      ) : null}

      <p className="text-xs text-gray-500">
        A run goes from this tab, one case after another (or one case, repeated), at the tier
        picked, and spends real money. Closing or reloading this tab stops the set.
      </p>

      {loadError ? <p className="text-sm text-red-700">{loadError}</p> : null}
      {state.note ? <p className="text-sm text-amber-900">{state.note}</p> : null}

      {state.turns.length > 0 ? (
        <ol className="divide-y divide-gray-100 rounded border border-gray-200 bg-white text-sm">
          {state.turns.map((t) => (
            <li
              key={`${t.caseId}#${t.turnIndex}#${t.repeat ?? 1}`}
              data-testid="progress-row"
              className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-1.5"
            >
              <span className="min-w-0 break-words">
                {t.caseTitle}
                <span className="text-xs text-gray-500"> · turn {t.turnIndex + 1}</span>
                {t.repeats ? (
                  <span className="text-xs text-gray-500">{` · run ${t.repeat} of ${t.repeats}`}</span>
                ) : null}
              </span>
              <span
                className={`text-xs ${
                  t.status === "error"
                    ? "text-red-700"
                    : t.status === "graded"
                      ? t.result?.passed
                        ? "text-green-700"
                        : t.result && turnOutcome(t.result.checks) === "not_graded"
                          ? "text-amber-800"
                          : "text-red-700"
                      : t.status === "not_graded"
                        ? "text-amber-800"
                        : "text-gray-600"
                }`}
              >
                {t.status === "graded"
                  ? t.result?.passed
                    ? "Passed"
                    : t.result && turnOutcome(t.result.checks) === "not_graded"
                      ? "Not graded (the grader gave no verdict)"
                      : "Failed checks"
                  : t.status === "not_graded" && t.note
                    ? ""
                    : STATUS_WORDS[t.status]}
                {t.note ? (t.status === "not_graded" ? t.note : ` · ${t.note}`) : ""}
              </span>
              {t.file ? (
                <span
                  data-testid="file-note"
                  className={`basis-full text-xs ${
                    ["making", "done", "no_offer"].includes(t.file.outcome)
                      ? "text-gray-600"
                      : "text-amber-900"
                  }`}
                >
                  File · {t.file.text}
                </span>
              ) : null}
              {t.file?.jobId && t.file.workspaceId ? (
                <ul className="basis-full">
                  <FileJobItem workspaceId={t.file.workspaceId} jobId={t.file.jobId} />
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs font-semibold uppercase tracking-wider text-gray-600">
          Batch
          <select
            aria-label="Batch"
            className="mt-1 block max-w-xs rounded border border-gray-300 bg-white px-2 py-1.5 text-sm font-normal normal-case tracking-normal"
            value={shownBatchId ?? ""}
            disabled={state.running}
            onChange={(e) => void showBatch(e.target.value)}
          >
            <option value="">{shownBatchId ? "—" : "Pick a batch"}</option>
            {state.batchId && !batches.some((b) => b.batchId === state.batchId) ? (
              <option value={state.batchId}>This run</option>
            ) : null}
            {batches.map((b) => (
              <option key={b.batchId} value={b.batchId}>
                {batchText(b)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs font-semibold uppercase tracking-wider text-gray-600">
          Compare with
          <select
            aria-label="Compare with"
            className="mt-1 block max-w-xs rounded border border-gray-300 bg-white px-2 py-1.5 text-sm font-normal normal-case tracking-normal"
            value={compareId}
            disabled={state.running || otherBatches.length === 0}
            onChange={(e) => void chooseCompare(e.target.value)}
          >
            <option value="">No comparison</option>
            {otherBatches.map((b) => (
              <option key={b.batchId} value={b.batchId}>
                {batchText(b)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {lines ? (
        <ResultsTable
          lines={lines}
          previous={compareLines}
          titles={titles}
          tier={shownTier}
          previousTier={compareTier}
          onOpenRun={onOpenRun}
          onOpenJob={onOpenJob}
        />
      ) : (
        <p className="rounded border border-gray-200 bg-white p-4 text-sm text-gray-500">
          Run a set, or pick an earlier batch to read its results.
        </p>
      )}
    </div>
  );
}
