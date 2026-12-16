/**
 * How the Bench shows a deck's code measures (Phase 0 slice F; spikes/phase0-plan.md §2 "How the Bench shows it").
 *
 * One list of measures (METRICS) feeds all three views, so a measure is defined once here:
 * - `MeasuresChip`: the compact line under a `slides_measures` check in the results table, with a delta against the same
 *   check in the previous batch;
 * - `MeasuresTable`: the job panel's per-slide table, the deck line and the four code-row scores;
 * - `BatchSummary`: the batch's means, and the automatic score per case, with the previous batch beside it.
 * A check or a row with no `measures` shows none of this, so an older stored result reads exactly as it did.
 */

import type {
  BenchCheckResult,
  BenchResultRow,
  DeckMeasures,
  DeckRowScore,
} from "@simplesurface/shared";

import { formatUsd } from "./bench-api";

/** A line as the results table holds it (the fields these views read). */
interface MeasuredLine {
  caseId: string;
  turnIndex: number;
  checks: BenchCheckResult[];
}

type Dir = "up" | "down" | "none";

interface Metric {
  key: string;
  /** In the chip, or only in the batch summary. */
  chip: boolean;
  label: string;
  get: (m: DeckMeasures) => number;
  fmt: (n: number) => string;
  /** The smallest change worth showing. */
  eps: number;
  /** Which way is better ("none": the number is context, never coloured). */
  dir: Dir;
  /** The signed change in words. */
  delta: (d: number) => string;
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const two = (n: number) => n.toFixed(2);
const whole = (n: number) => String(Math.round(n * 10) / 10);
const sign = (d: number) => (d > 0 ? "+" : "−");
const secs = (n: number) => `${Math.round(n)} s`;

export const METRICS: readonly Metric[] = [
  {
    key: "chartShare",
    chip: true,
    label: "chart",
    get: (m) => m.chartShare,
    fmt: pct,
    eps: 0.005,
    dir: "up",
    delta: (d) => `${sign(d)}${Math.round(Math.abs(d) * 100)} pts`,
  },
  {
    key: "tableShare",
    chip: false,
    label: "table",
    get: (m) => m.tableShare,
    fmt: pct,
    eps: 0.005,
    dir: "up",
    delta: (d) => `${sign(d)}${Math.round(Math.abs(d) * 100)} pts`,
  },
  {
    key: "tilesOnlyShare",
    chip: true,
    label: "tiles",
    get: (m) => m.tilesOnlyShare,
    fmt: pct,
    eps: 0.005,
    dir: "down",
    delta: (d) => `${sign(d)}${Math.round(Math.abs(d) * 100)} pts`,
  },
  {
    key: "titlesWithFigure",
    chip: true,
    label: "fig titles",
    get: (m) => m.titlesWithFigure,
    fmt: pct,
    eps: 0.005,
    dir: "up",
    delta: (d) => `${sign(d)}${Math.round(Math.abs(d) * 100)} pts`,
  },
  {
    key: "coverage",
    chip: true,
    label: "coverage",
    get: (m) => m.coverage.mean,
    fmt: two,
    eps: 0.005,
    dir: "up",
    delta: (d) => `${sign(d)}${two(Math.abs(d))}`,
  },
  {
    key: "coverageMin",
    chip: false,
    label: "coverage (min)",
    get: (m) => m.coverage.min,
    fmt: two,
    eps: 0.005,
    dir: "up",
    delta: (d) => `${sign(d)}${two(Math.abs(d))}`,
  },
  {
    key: "halfEmpty",
    chip: false,
    label: "half-empty slides",
    get: (m) => m.halfEmpty,
    fmt: whole,
    eps: 0.05,
    dir: "down",
    delta: (d) => `${sign(d)}${whole(Math.abs(d))}`,
  },
  {
    key: "wordsPerSlide",
    chip: false,
    label: "words per slide",
    get: (m) => m.wordsPerSlide.mean,
    fmt: whole,
    eps: 0.5,
    dir: "none",
    delta: (d) => `${sign(d)}${whole(Math.abs(d))}`,
  },
  {
    key: "longestSameRun",
    chip: true,
    label: "run",
    get: (m) => m.longestSameRun,
    fmt: whole,
    eps: 0.05,
    dir: "down",
    delta: (d) => `${sign(d)}${whole(Math.abs(d))}`,
  },
  {
    key: "figureSlidesNoSource",
    chip: true,
    label: "no-source",
    get: (m) => m.figureSlidesNoSource,
    fmt: whole,
    eps: 0.05,
    dir: "down",
    delta: (d) => `${sign(d)}${whole(Math.abs(d))}`,
  },
  {
    key: "jobUsd",
    chip: true,
    label: "job cost",
    get: (m) => m.jobUsd,
    fmt: formatUsd,
    eps: 0.0005,
    dir: "none",
    delta: (d) => `${sign(d)}${formatUsd(Math.abs(d))}`,
  },
  {
    key: "jobSeconds",
    chip: true,
    label: "time",
    get: (m) => m.jobSeconds,
    fmt: secs,
    eps: 0.5,
    dir: "none",
    delta: (d) => `${sign(d)}${secs(Math.abs(d))}`,
  },
];

const toneOf = (dir: Dir, d: number): string =>
  dir === "none" ? "text-gray-500" : (dir === "up") === d > 0 ? "text-green-700" : "text-red-700";

/** A change against the previous batch: nothing when it is under the metric's smallest step. */
function Delta({ m, now, was }: { m: Metric; now: number; was: number | undefined }) {
  if (was === undefined) return null;
  const d = now - was;
  if (Math.abs(d) < m.eps) return null;
  return (
    <span data-testid="measure-delta" className={`ml-0.5 ${toneOf(m.dir, d)}`}>
      {`(${m.delta(d)})`}
    </span>
  );
}

const rowsLine = (m: DeckMeasures): string => {
  const r = m.codeRows;
  return `${r.r3}/${r.r7}/${r.r8}/${r.r9}`;
};

/** The compact line of a deck's measures, for a tooltip or plain text (no deltas). */
export function measuresLine(m: DeckMeasures): string {
  const parts = METRICS.filter((x) => x.chip).map((x) => {
    const v = x.get(m);
    if (x.key === "titlesWithFigure") return `${x.label} ${Math.round(v * m.slides)}/${m.slides}`;
    if (x.key === "coverage") return `${x.label} ${x.fmt(v)} (min ${two(m.coverage.min)})`;
    return `${x.label} ${x.fmt(v)}`;
  });
  return `${parts.join(" · ")} · rows 3/7/8/9 = ${rowsLine(m)}`;
}

/** The results-table chip: the deck's measures, each with its change against the previous batch's. */
export function MeasuresChip({ m, was }: { m: DeckMeasures; was?: DeckMeasures }) {
  // A change is only shown against a batch measured under the same definition version.
  const sameVersion = !was || was.version === m.version;
  return (
    <div
      data-testid="measures-chip"
      title={`Measured ${m.gradedAt} · build ${m.commit.slice(0, 8)}`}
      className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded border border-gray-200 bg-gray-50 px-2 py-1 text-xs text-gray-800"
    >
      {METRICS.filter((x) => x.chip).map((x) => {
        const v = x.get(m);
        const prior = was && sameVersion ? x.get(was) : undefined;
        return (
          <span key={x.key} data-testid={`measure-${x.key}`} className="whitespace-nowrap">
            {x.label}{" "}
            <b className="font-medium">
              {x.key === "titlesWithFigure" ? `${Math.round(v * m.slides)}/${m.slides}` : x.fmt(v)}
            </b>
            {x.key === "coverage" ? (
              <span className="text-gray-500">{` (min ${two(m.coverage.min)})`}</span>
            ) : null}
            <Delta m={x} now={v} was={prior} />
          </span>
        );
      })}
      {was && !sameVersion ? (
        <span data-testid="measure-version-note" className="whitespace-nowrap text-gray-500">
          {`measures v${m.version}; the previous batch was v${was.version}, so no change shown`}
        </span>
      ) : null}
      <span data-testid="measure-rows" className="whitespace-nowrap">
        rows 3/7/8/9 = <b className="font-medium">{rowsLine(m)}</b>
        {was && sameVersion && rowsLine(was) !== rowsLine(m) ? (
          <span className="ml-0.5 text-gray-500">{`(was ${rowsLine(was)})`}</span>
        ) : null}
      </span>
    </div>
  );
}

/** What a graded result row says about the deck a job made: its measures and the judges' rows. */
export interface JobMeasures {
  measures: DeckMeasures;
  scores: DeckRowScore[];
  caseId: string;
  turnIndex: number;
}

/**
 * The measures of the deck a job made, from the stored result rows the page already holds. A result row carries no job
 * id, so the match is by workspace and time: the rows graded in the job's workspace that carry measures, the first one
 * graded at or after the job finished (grading follows the job), else the nearest by time. Null when none match, so
 * a job opened from anywhere else shows no table.
 */
export function measuresForJob(
  rows: readonly BenchResultRow[] | null | undefined,
  job: { workspaceId: string; createdAt: string; finishedAt: string | null }
): JobMeasures | null {
  const at = Date.parse(job.finishedAt ?? job.createdAt);
  if (!Number.isFinite(at)) return null;
  const mine = (rows ?? [])
    .filter((r) => r.workspaceId === job.workspaceId && r.checks.some((c) => c.measures))
    .map((r) => ({ r, t: Date.parse(r.createdAt) }))
    .filter((x) => Number.isFinite(x.t));
  const after = mine.filter((x) => x.t >= at).sort((a, b) => a.t - b.t)[0];
  const pick = after ?? mine.sort((a, b) => Math.abs(a.t - at) - Math.abs(b.t - at))[0];
  if (!pick) return null;
  const measures = pick.r.checks.find((c) => c.measures)!.measures!;
  const scores = pick.r.checks.flatMap((c) => (c.ungraded ? [] : (c.scores ?? [])));
  return { measures, scores, caseId: pick.r.caseId, turnIndex: pick.r.turnIndex };
}

/** The job panel's measures: the deck line, the four code-row scores, the judges' rows and one row per slide. */
export function MeasuresTable({ m, scores = [] }: { m: DeckMeasures; scores?: DeckRowScore[] }) {
  return (
    <div data-testid="measures-table" className="flex flex-col gap-2 text-xs">
      <p className="m-0 text-[var(--bench-ink-2)]" data-testid="measures-deck-line">
        {measuresLine(m)}
      </p>
      <p className="m-0 text-[var(--bench-ink-3)]">
        {`Row 3 exhibits ${m.codeRows.r3}/2 · row 7 nothing half-empty ${m.codeRows.r7}/2 · row 8 rhythm ${m.codeRows.r8}/2 · row 9 sources ${m.codeRows.r9}/2`}
        {` · measures v${m.version} · measured ${m.gradedAt.slice(0, 10)} by build ${m.commit.slice(0, 8)}`}
      </p>
      {scores.length > 0 ? (
        <ul data-testid="measures-scores" className="m-0 list-none p-0 text-[var(--bench-ink-2)]">
          {scores
            .slice()
            .sort((a, b) => a.row - b.row)
            .map((x) => (
              <li key={x.row}>
                {`Row ${x.row} (judge) ${x.score}/2: ${x.why}`}
                {x.quote ? (
                  <span className="text-[var(--bench-ink-3)]">{` · "${x.quote}"`}</span>
                ) : null}
              </li>
            ))}
        </ul>
      ) : null}
      <div className="overflow-hidden rounded-lg border border-[var(--bench-line)]">
        <div className="grid grid-cols-[40px_minmax(0,2fr)_64px_56px_56px_64px_64px] gap-2 bg-[#F7F8FA] px-2.5 py-1.5 font-semibold uppercase tracking-[0.05em] text-[var(--bench-ink-3)]">
          <span>Page</span>
          <span>Composition</span>
          <span>Exhibit</span>
          <span>Refs</span>
          <span>Words</span>
          <span>Coverage</span>
          <span>Sourced</span>
        </div>
        {m.perSlide.map((s) => (
          <div
            key={s.page}
            data-testid="measures-slide"
            className="grid grid-cols-[40px_minmax(0,2fr)_64px_56px_56px_64px_64px] gap-2 border-t border-[#EEF0F3] px-2.5 py-1.5"
          >
            <span>{s.page}</span>
            <span className="break-words">{s.composition}</span>
            <span>{s.exhibit}</span>
            <span title="drawn / in the slide's material">{`${s.refs}/${s.figuresInReach}`}</span>
            <span>{s.words}</span>
            <span className={s.coverage < 0.4 ? "text-[var(--bench-red-ink)]" : ""}>
              {two(s.coverage)}
            </span>
            <span className={!s.sourced && s.refs > 0 ? "text-[var(--bench-red-ink)]" : ""}>
              {s.sourced ? "yes" : "no"}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The batch summary
// ---------------------------------------------------------------------------

/** The rubric rows the automatic score adds up (§1): code rows 3, 7, 8, 9; the titles judge's 1, 2; the look judge's 4, 5, 6. */
const CODE_ROWS = ["r3", "r7", "r8", "r9"] as const;
const TITLES_ROWS = [1, 2] as const;
const LOOK_ROWS = [4, 5, 6] as const;
export interface AutoScore {
  points: number;
  /** What the points are out of: 2 per row that has a score (so a case with no judge reads out of 8, not 18). */
  outOf: number;
  /** Which sources scored: code always; the judges when they ran. */
  from: ("code" | "titles" | "look")[];
}

/** The automatic score of one graded turn: code rows plus whichever judges' rows are on it. Null with no measures. */
export function autoScoreOf(checks: readonly BenchCheckResult[]): AutoScore | null {
  const m = checks.find((c) => c.measures)?.measures;
  if (!m) return null;
  let points = CODE_ROWS.reduce((s, k) => s + m.codeRows[k], 0);
  let outOf = CODE_ROWS.length * 2;
  const from: AutoScore["from"] = ["code"];
  const judged = (type: string, rows: readonly number[], name: "titles" | "look") => {
    const scores = checks.find((c) => c.type === type && !c.ungraded && c.scores)?.scores;
    if (!scores) return;
    let any = false;
    for (const row of rows) {
      const s = scores.find((x) => x.row === row);
      if (s) {
        points += s.score;
        outOf += 2;
        any = true;
      }
    }
    if (any) from.push(name);
  };
  judged("deck_titles_judge", TITLES_ROWS, "titles");
  judged("deck_look_judge", LOOK_ROWS, "look");
  return { points, outOf, from };
}

/** The definition versions present in a batch's readings, lowest first. */
const versionsIn = (cases: Map<string, { m: DeckMeasures }>): number[] =>
  [...new Set([...cases.values()].map((c) => c.m.version))].sort((a, b) => a - b);

/** A case's reading in a batch: its last turn that has measures. */
function perCase(lines: readonly MeasuredLine[] | null) {
  const out = new Map<string, { m: DeckMeasures; auto: AutoScore }>();
  for (const l of (lines ?? []).slice().sort((a, b) => a.turnIndex - b.turnIndex)) {
    const m = l.checks.find((c) => c.measures)?.measures;
    const auto = autoScoreOf(l.checks);
    if (m && auto) out.set(l.caseId, { m, auto });
  }
  return out;
}

/** True when any line of the batch carries measures (else there is no summary to draw). */
export const hasMeasures = (lines: readonly MeasuredLine[] | null | undefined): boolean =>
  (lines ?? []).some((l) => l.checks.some((c) => c.measures));

const mean = (xs: number[]): number | undefined =>
  xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : undefined;

const autoWords = (a: AutoScore | undefined): string =>
  a ? `${a.points} of ${a.outOf}${a.from.length === 1 ? " (code rows only)" : ""}` : "—";

/** The batch's means and the automatic score per case, the previous batch beside each. */
export function BatchSummary({
  lines,
  previous,
  titles,
}: {
  lines: readonly MeasuredLine[];
  previous: readonly MeasuredLine[] | null;
  titles: Record<string, string>;
}) {
  if (!hasMeasures(lines)) return null;
  const now = perCase(lines);
  const was = previous ? perCase(previous) : null;
  // A mean never mixes measures versions: a batch holding more than one is averaged over its newest version only.
  const newest = (cases: Map<string, { m: DeckMeasures; auto: AutoScore }>) => {
    const top = Math.max(...versionsIn(cases));
    return [...cases.values()].filter((c) => c.m.version === top);
  };
  const nowVersions = versionsIn(now);
  const wasVersions = was ? versionsIn(was) : [];
  const nowV = Math.max(...nowVersions);
  const wasV = wasVersions.length ? Math.max(...wasVersions) : undefined;
  // Changes against the previous batch only when both were measured under the same version.
  const comparable = wasV === nowV && wasVersions.length === 1 && nowVersions.length === 1;
  const meanOf = (cases: Map<string, { m: DeckMeasures; auto: AutoScore }>, x: Metric) =>
    mean(newest(cases).map((c) => x.get(c.m)));
  const autoMean = (cases: Map<string, { m: DeckMeasures; auto: AutoScore }>) =>
    mean(newest(cases).map((c) => c.auto.points / c.auto.outOf));
  const nowAuto = autoMean(now);
  const wasAuto = was ? autoMean(was) : undefined;
  const mixed = (vs: number[]) =>
    vs.length > 1 ? `v${vs.join(" + v")}, newest only` : `v${vs[0]}`;
  return (
    <div data-testid="batch-summary" className="mb-3 rounded border border-gray-200 bg-white p-3">
      <p className="m-0 mb-1.5 text-sm font-medium text-gray-900">
        {`Deck measures (${mixed(nowVersions)}) · mean over ${newest(now).length} ${newest(now).length === 1 ? "deck" : "decks"}`}
        {was ? (
          <span className="font-normal text-gray-500">{` · previous batch (${mixed(wasVersions)}): ${was.size} ${was.size === 1 ? "deck" : "decks"}${comparable ? "" : "; measured under a different version, so no change shown"}`}</span>
        ) : null}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[28rem] text-left text-xs">
          <thead className="text-gray-500">
            <tr>
              <th className="py-1 pr-3 font-medium">Measure</th>
              <th className="py-1 pr-3 font-medium">This batch</th>
              {was ? <th className="py-1 pr-3 font-medium">Previous batch</th> : null}
            </tr>
          </thead>
          <tbody>
            {METRICS.map((x) => {
              const v = meanOf(now, x);
              const priorMean = was ? meanOf(was, x) : undefined;
              const prior = comparable ? priorMean : undefined;
              if (v === undefined) return null;
              return (
                <tr key={x.key} data-testid="summary-mean" className="border-t border-gray-100">
                  <td className="py-1 pr-3 text-gray-700">{x.label}</td>
                  <td className="py-1 pr-3">
                    {x.fmt(v)}
                    <Delta m={x} now={v} was={prior} />
                  </td>
                  {was ? (
                    <td className="py-1 pr-3 text-gray-600">
                      {priorMean === undefined ? "—" : x.fmt(priorMean)}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="m-0 mb-1 mt-3 text-sm font-medium text-gray-900">
        Automatic score per case
        <span className="font-normal text-gray-500">
          {` · code rows 3, 7, 8, 9${[...now.values()].some((c) => c.auto.from.length > 1) ? " plus the judges' rows" : ""}; the human rounds score the rest`}
        </span>
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[28rem] text-left text-xs">
          <thead className="text-gray-500">
            <tr>
              <th className="py-1 pr-3 font-medium">Case</th>
              <th className="py-1 pr-3 font-medium">This batch</th>
              {was ? <th className="py-1 pr-3 font-medium">Previous batch</th> : null}
            </tr>
          </thead>
          <tbody>
            {[...now.entries()].map(([id, c]) => {
              const prior = was?.get(id)?.auto;
              const d =
                prior && was?.get(id)?.m.version === c.m.version && prior.outOf === c.auto.outOf
                  ? c.auto.points - prior.points
                  : undefined;
              return (
                <tr key={id} data-testid="summary-case" className="border-t border-gray-100">
                  <td className="py-1 pr-3 text-gray-900">{titles[id] ?? id}</td>
                  <td className="py-1 pr-3" data-testid="summary-auto">
                    {autoWords(c.auto)}
                    {d !== undefined && d !== 0 ? (
                      <span
                        data-testid="measure-delta"
                        className={`ml-0.5 ${d > 0 ? "text-green-700" : "text-red-700"}`}
                      >
                        {`(${d > 0 ? "+" : "−"}${Math.abs(d)})`}
                      </span>
                    ) : null}
                  </td>
                  {was ? <td className="py-1 pr-3 text-gray-600">{autoWords(prior)}</td> : null}
                </tr>
              );
            })}
            <tr className="border-t border-gray-200 font-medium" data-testid="summary-auto-mean">
              <td className="py-1 pr-3">Mean</td>
              <td className="py-1 pr-3">
                {nowAuto === undefined ? "—" : `${Math.round(nowAuto * 100)}% of the rows scored`}
              </td>
              {was ? (
                <td className="py-1 pr-3 text-gray-600">
                  {wasAuto === undefined ? "—" : `${Math.round(wasAuto * 100)}%`}
                </td>
              ) : null}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
