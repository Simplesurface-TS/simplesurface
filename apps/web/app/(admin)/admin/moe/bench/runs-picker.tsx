"use client";

/**
 * The runs picker: the bench's recorded runs (one per round, newest first)
 * in a select. Picking one loads its thread, steps, report and files
 * read-only. A failed list read is said once, by the page banner.
 */

import type { BenchRunListItem } from "@simplesurface/shared";

import { formatMs, formatUsd } from "@/lib/moe-bench/bench-api";
import { btnClass } from "./bench-ui";

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
}

function optionText(run: BenchRunListItem): string {
  const ask = run.ask.length > 56 ? `${run.ask.slice(0, 56)}…` : run.ask;
  return `${when(run.startedAt)} · ${ask || "(no question)"} · ${run.outcome} · ${formatMs(run.ms)} · ${formatUsd(run.usd)}`;
}

export function RunsPicker({
  runs,
  currentKey,
  onPick,
  onRefresh,
  hasOlder = false,
  loadingOlder = false,
  onShowOlder,
}: {
  runs: BenchRunListItem[] | null;
  /** `${runId}:${roundId}` of the run on screen, if it is one of the list. */
  currentKey: string | null;
  onPick: (run: BenchRunListItem) => void;
  onRefresh: () => void;
  /** The list holds a full page behind it: older runs can be read. */
  hasOlder?: boolean;
  loadingOlder?: boolean;
  onShowOlder?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label
        className="text-xs font-semibold uppercase tracking-[0.05em] text-[var(--bench-ink-3)]"
        htmlFor="bench-runs"
      >
        Runs
      </label>
      <select
        id="bench-runs"
        className="h-8 min-w-0 flex-1 rounded-md border border-[var(--bench-tile-line)] bg-white px-2 text-[13px]"
        value={currentKey ?? ""}
        disabled={!runs || runs.length === 0}
        onChange={(e) => {
          const picked = runs?.find((r) => `${r.runId}:${r.roundId}` === e.target.value);
          if (picked) onPick(picked);
        }}
      >
        <option value="">
          {runs === null
            ? "Loading runs…"
            : runs.length === 0
              ? "No recorded runs yet"
              : "Pick a past run"}
        </option>
        {(runs ?? []).map((run) => (
          <option key={`${run.runId}:${run.roundId}`} value={`${run.runId}:${run.roundId}`}>
            {optionText(run)}
          </option>
        ))}
      </select>
      {hasOlder && onShowOlder ? (
        <button type="button" onClick={onShowOlder} disabled={loadingOlder} className={btnClass()}>
          {loadingOlder ? "Loading…" : "Show older"}
        </button>
      ) : null}
      <button type="button" onClick={onRefresh} className={btnClass()}>
        Refresh
      </button>
    </div>
  );
}
