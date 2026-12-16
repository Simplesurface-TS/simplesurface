"use client";

/**
 * The eval results: one row per (case, turn), each check a pass or fail
 * chip with its detail one click away. With a previous batch chosen, rows
 * are lined up by (case, turn) and a marker shows where a result flipped.
 */

import { turnOutcome, type BenchCheckResult, type BenchResultRow } from "@simplesurface/shared";

import { formatMs, formatUsd } from "@/lib/moe-bench/bench-api";
import type { BenchTier } from "@/lib/moe-bench/bench-tier";
import { BatchSummary, MeasuresChip } from "@/lib/moe-bench/deck-measures-view";
import type { RunRef } from "./use-bench-run";
import type { ResultLine } from "./use-eval-runner";

/**
 * The tier a set of lines ran at, when they all ran at one (a batch is run at one tier); undefined when none says, or
 * they differ.
 */
export function commonTier(lines: ResultLine[] | null | undefined): BenchTier | undefined {
  const tiers = new Set((lines ?? []).map((l) => l.tier));
  const [only] = tiers;
  return tiers.size === 1 ? only : undefined;
}

export function linesFromRows(rows: BenchResultRow[]): ResultLine[] {
  const sorted = rows
    .slice()
    .sort((a, b) =>
      a.createdAt === b.createdAt ? a.turnIndex - b.turnIndex : a.createdAt < b.createdAt ? -1 : 1
    );
  // A case played more than once in a batch has the same (case, turn) more than once: the nth is run n.
  const seen = new Map<string, number>();
  const nth = sorted.map((r) => {
    const k = `${r.caseId}#${r.turnIndex}`;
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    return n;
  });
  const repeated = [...seen.values()].some((n) => n > 1);
  return sorted.map((r, i) => ({
    ...(repeated ? { repeat: nth[i]! } : {}),
    caseId: r.caseId,
    turnIndex: r.turnIndex,
    passed: r.passed,
    checks: r.checks,
    usd: r.usd,
    ms: r.ms,
    tier: r.tier,
    runId: r.runId,
    roundId: r.roundId,
    workspaceId: r.workspaceId,
    ...(r.jobId ? { jobId: r.jobId } : {}),
    ...(r.content !== undefined ? { content: r.content } : {}),
  }));
}

/** How many plays each case has in these lines (only cases played more than once appear). */
function repeatCounts(lines: readonly ResultLine[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const l of lines) {
    if (l.repeat === undefined) continue;
    const n = Math.max(l.repeat, l.repeats ?? 1);
    if (n > (counts.get(l.caseId) ?? 1)) counts.set(l.caseId, n);
  }
  return counts;
}

/** "on your drafts · v12 · 2 keys: a, b": what a turn (or a batch) ran on, when it ran on drafts; null otherwise. */
export function draftsWords(content: ResultLine["content"]): string | null {
  if (!content?.draft) return null;
  const keys = content.keys ?? [];
  return [
    "on your drafts",
    content.version !== undefined ? `v${content.version}` : null,
    keys.length ? `${keys.length} ${keys.length === 1 ? "key" : "keys"}: ${keys.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * What a batch ran on: "on your drafts …" when every turn did (the version and keys when they all agree), "partly on
 * your drafts" when only some did; null when none did or nothing says.
 */
export function batchDraftsWords(lines: readonly ResultLine[]): string | null {
  const drafted = lines.filter((l) => l.content?.draft);
  if (!drafted.length) return null;
  if (drafted.length < lines.length)
    return `partly on your drafts (${drafted.length} of ${lines.length} turns)`;
  const first = drafted[0]!.content!;
  const same = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
    (a ?? []).join(",") === (b ?? []).join(",");
  const agree = drafted.every(
    (l) => l.content!.version === first.version && same(l.content!.keys, first.keys)
  );
  return draftsWords(agree ? first : { draft: true });
}

/** "on published v11": what a turn ran on when its record says it did not run on drafts; null when it says nothing. */
function publishedWords(content: ResultLine["content"]): string | null {
  if (!content || content.draft) return null;
  return content.version !== undefined ? `on published v${content.version}` : "on published";
}

/** What a batch ran on when no turn ran on drafts: "on published v11" (the version when they agree), else null. */
function batchPublishedWords(lines: readonly ResultLine[]): string | null {
  if (!lines.length || lines.some((l) => !l.content || l.content.draft)) return null;
  const first = lines[0]!.content!;
  return publishedWords(
    lines.every((l) => l.content!.version === first.version) ? first : { draft: false }
  );
}

const keyOf = (l: { caseId: string; turnIndex: number; repeat?: number }) =>
  `${l.caseId}#${l.turnIndex}${l.repeat !== undefined ? `#r${l.repeat}` : ""}`;

/** The same check in the previous run: matched by type, and by order among checks of that type. */
function previousCheck(
  prev: ResultLine | undefined,
  checks: BenchCheckResult[],
  index: number
): BenchCheckResult | undefined {
  if (!prev) return undefined;
  const type = checks[index]!.type;
  const nth = checks.slice(0, index).filter((c) => c.type === type).length;
  return prev.checks.filter((c) => c.type === type)[nth];
}

const checkWord = (c: BenchCheckResult): "pass" | "fail" | "not graded" =>
  c.ungraded ? "not graded" : c.pass ? "pass" : "fail";
/** A turn's word: pass, fail, or not graded (the grader gave no verdict on a check and nothing else failed). */
const lineWord = (l: ResultLine): "pass" | "fail" | "not graded" =>
  l.passed ? "pass" : turnOutcome(l.checks) === "not_graded" ? "not graded" : "fail";
const checkTone = (c: BenchCheckResult): string =>
  c.ungraded ? "text-amber-800" : c.pass ? "text-green-700" : "text-red-700";

function Chip({ check, was }: { check: BenchCheckResult; was?: BenchCheckResult }) {
  const flipped = was !== undefined && checkWord(was) !== checkWord(check);
  return (
    <span
      title={check.detail}
      data-testid="check-chip"
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${
        check.ungraded
          ? "border-amber-300 bg-amber-50 text-amber-900"
          : check.pass
            ? "border-green-300 bg-green-50 text-green-800"
            : "border-red-300 bg-red-50 text-red-800"
      }`}
    >
      {checkWord(check)} {check.type}
      {flipped ? <span className="font-semibold">{` (was ${checkWord(was)})`}</span> : null}
    </span>
  );
}

/** Under a row's Detail: the run behind the turn (opens in Steps), its file job, and what it ran on. */
function RunLinks({
  line: l,
  onOpenRun,
  onOpenJob,
}: {
  line: ResultLine;
  onOpenRun?: (run: RunRef) => void;
  onOpenJob?: (jobId: string) => void;
}) {
  if (!l.runId || !l.roundId) return null;
  const run =
    l.workspaceId && l.tier
      ? { runId: l.runId, roundId: l.roundId, workspaceId: l.workspaceId, tier: l.tier }
      : null;
  const drafts = draftsWords(l.content);
  const published = publishedWords(l.content);
  return (
    <div
      data-testid="result-run"
      className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-600"
    >
      {run && onOpenRun ? (
        <button
          type="button"
          onClick={() => onOpenRun(run)}
          className="font-medium text-gray-900 underline underline-offset-2"
        >
          Open the run in Steps
        </button>
      ) : null}
      {l.jobId && onOpenJob ? (
        <button
          type="button"
          onClick={() => onOpenJob(l.jobId!)}
          className="font-medium text-gray-900 underline underline-offset-2"
        >
          Open the file job
        </button>
      ) : null}
      <span className="font-mono">{`run ${l.runId} · round ${l.roundId}${l.jobId ? ` · job ${l.jobId}` : ""}`}</span>
      {drafts ? <span className="text-amber-900">{drafts}</span> : null}
      {published ? <span data-testid="result-published">{published}</span> : null}
    </div>
  );
}

export function ResultsTable({
  lines,
  previous,
  titles,
  tier,
  previousTier,
  onOpenRun,
  onOpenJob,
}: {
  lines: ResultLine[];
  previous: ResultLine[] | null;
  titles: Record<string, string>;
  /** The tier of this batch and of the one it is compared with, when known (else read from the lines). */
  tier?: BenchTier | null;
  previousTier?: BenchTier | null;
  /** A row's Detail opens the run behind it (Steps), and the file job it started. */
  onOpenRun?: (run: RunRef) => void;
  onOpenJob?: (jobId: string) => void;
}) {
  if (lines.length === 0) {
    return (
      <p className="rounded border border-gray-200 bg-white p-4 text-sm text-gray-500">
        No graded turns to show yet.
      </p>
    );
  }
  const prevByKey = new Map((previous ?? []).map((l) => [keyOf(l), l]));
  const repeats = repeatCounts(lines);
  const passed = lines.filter((l) => l.passed).length;
  const notGraded = lines.filter((l) => !l.passed && turnOutcome(l.checks) === "not_graded").length;
  const shownTier = tier ?? commonTier(lines);
  const shownPreviousTier = previous ? (previousTier ?? commonTier(previous)) : undefined;
  const onDrafts = batchDraftsWords(lines);
  const onPublished = batchPublishedWords(lines);

  return (
    <div>
      <p className="mb-2 text-sm text-gray-700">
        <strong>
          {passed} of {lines.length}
        </strong>{" "}
        turns passed
        {notGraded ? (
          <span data-testid="not-graded-count">{` · ${notGraded} not graded`}</span>
        ) : null}
        {" · "}
        {formatUsd(lines.reduce((s, l) => s + l.usd, 0))} ·{" "}
        {formatMs(lines.reduce((s, l) => s + l.ms, 0))}
        {shownTier ? (
          <span data-testid="batch-tier">
            {" · "}Tier <strong>{shownTier}</strong>
          </span>
        ) : null}
        {onDrafts ? (
          <span data-testid="batch-drafts" className="font-semibold text-amber-900">
            {` · ${onDrafts}`}
          </span>
        ) : null}
        {onPublished ? (
          <span data-testid="batch-published" className="text-gray-700">
            {` · ${onPublished}`}
          </span>
        ) : null}
        {shownPreviousTier ? (
          <span data-testid="previous-batch-tier">
            {" · "}compared with tier <strong>{shownPreviousTier}</strong>
          </span>
        ) : null}
      </p>
      <BatchSummary lines={lines} previous={previous} titles={titles} />
      <div className="overflow-x-auto rounded border border-gray-200 bg-white">
        <table className="w-full min-w-[36rem] text-left">
          <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
            <tr>
              <th className="px-2 py-1.5 font-medium">Case</th>
              <th className="px-2 py-1.5 font-medium">Result</th>
              <th className="px-2 py-1.5 font-medium">Checks</th>
              <th className="px-2 py-1.5 text-right font-medium">Cost</th>
              <th className="px-2 py-1.5 text-right font-medium">Time</th>
              {previous ? <th className="px-2 py-1.5 font-medium">Against previous</th> : null}
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const prev = prevByKey.get(keyOf(l));
              const flipped =
                previous !== null && prev !== undefined && lineWord(prev) !== lineWord(l);
              return (
                <tr
                  key={keyOf(l)}
                  data-testid="result-row"
                  className={`border-t border-gray-100 align-top ${flipped ? "bg-amber-50" : ""}`}
                >
                  <td className="px-2 py-1.5 text-sm text-gray-900">
                    {titles[l.caseId] ?? l.caseId}
                    <span className="text-xs text-gray-500"> · turn {l.turnIndex + 1}</span>
                    {l.repeat !== undefined && repeats.has(l.caseId) ? (
                      <span data-testid="row-repeat" className="text-xs text-gray-500">
                        {` · run ${l.repeat} of ${repeats.get(l.caseId)}`}
                      </span>
                    ) : null}
                    {draftsWords(l.content) ? (
                      <span
                        data-testid="row-drafts"
                        title={draftsWords(l.content)!}
                        className="ml-1.5 rounded border border-amber-300 bg-amber-50 px-1 text-xs text-amber-900"
                      >
                        on your drafts
                      </span>
                    ) : publishedWords(l.content) ? (
                      <span
                        data-testid="row-published"
                        title={publishedWords(l.content)!}
                        className="ml-1.5 rounded border border-gray-300 bg-gray-50 px-1 text-xs text-gray-700"
                      >
                        {publishedWords(l.content)}
                      </span>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-sm font-medium">
                    <span
                      className={
                        l.passed
                          ? "text-green-700"
                          : turnOutcome(l.checks) === "not_graded"
                            ? "text-amber-800"
                            : "text-red-700"
                      }
                    >
                      {{ pass: "Pass", fail: "Fail", "not graded": "Not graded" }[lineWord(l)]}
                    </span>
                    {/* The turn's cost beside its grade, so two tiers read side by side. */}
                    <span
                      data-testid="turn-usd"
                      className="ml-1.5 text-xs font-normal text-gray-600"
                    >
                      {formatUsd(l.usd)}
                    </span>
                  </td>
                  <td className="px-2 py-1.5">
                    <div className="flex flex-wrap gap-1">
                      {l.checks.map((c, i) => (
                        <Chip key={i} check={c} was={previousCheck(prev, l.checks, i)} />
                      ))}
                    </div>
                    {/* A deck's measures (a slides_measures row), with the change against the previous batch. */}
                    {l.checks.map((c, i) =>
                      c.measures ? (
                        <MeasuresChip
                          key={`m${i}`}
                          m={c.measures}
                          was={previousCheck(prev, l.checks, i)?.measures}
                        />
                      ) : null
                    )}
                    <details className="mt-1">
                      <summary className="cursor-pointer text-xs text-gray-500">Detail</summary>
                      <ul className="mt-1 space-y-0.5 text-xs text-gray-700">
                        {l.checks.map((c, i) => (
                          <li key={i}>
                            <span className={checkTone(c)}>{c.type}</span>: {c.detail}
                          </li>
                        ))}
                      </ul>
                      <RunLinks line={l} onOpenRun={onOpenRun} onOpenJob={onOpenJob} />
                    </details>
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right text-xs">
                    {formatUsd(l.usd)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right text-xs">
                    {formatMs(l.ms)}
                  </td>
                  {previous ? (
                    <td className="px-2 py-1.5 text-xs" data-testid="compare-cell">
                      {!prev ? (
                        <span className="text-gray-500">Not in the previous batch</span>
                      ) : flipped ? (
                        <span className="font-semibold text-amber-900" data-testid="flip-marker">
                          Flipped: was {lineWord(prev)}, now {lineWord(l)}
                        </span>
                      ) : (
                        <span className="text-gray-500">Same ({lineWord(l)})</span>
                      )}
                      {prev ? (
                        <span data-testid="previous-usd" className="text-gray-500">
                          {` · was ${formatUsd(prev.usd)}`}
                        </span>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
