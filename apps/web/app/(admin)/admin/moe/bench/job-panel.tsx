"use client";

/**
 * The job panel (the spec's Job panel and Filing boards) and "Open a chat" (the dock's chat picker).
 *
 * The job panel shows one file job, offer or filing from its whole record (use-bench-records.ts, trace-shapes.ts):
 * a header with its state, the stages its model calls went through, the lineage as cards (offer → job → retry), each
 * status change and check decision with its time, the plan against the result (asked, offered, picked, made, then per
 * slide), the model calls per step and the material it was given. A filing (`fil-…`) has no file rows: its decision
 * and its calls show instead. "Open a chat" lists a chat's turns (open one as a run) and its offers and jobs (open one
 * here).
 */

import { useEffect, useMemo, useState } from "react";
import type {
  BenchFileJobRow,
  BenchResultRow,
  BenchRecordRef,
  BenchRunListItem,
  TraceStep,
} from "@simplesurface/shared";

import { formatMs, formatUsd } from "@/lib/moe-bench/bench-api";
import { HereLine } from "./bench-tour";
import {
  Banner,
  Caps,
  Icon,
  Mono,
  NeedsApi,
  Panel,
  Pill,
  btnClass,
  type PillTone,
} from "./bench-ui";
import { DOC_COPY } from "@/lib/moe-bench/docs-api";
import { MeasuresTable, measuresForJob } from "@/lib/moe-bench/deck-measures-view";
import { FilingDiff } from "./filing-diff";
import { JobPreview, type SlideLabel } from "./job-preview";
import type { BenchPollCarrier } from "./poll-carrier";
import { wholeStep } from "./step-bodies";
import { StepsTable, rowsFromSteps } from "./steps-panel";
import { slideLines, type JobView, type SlideCount, type SlideLine } from "./trace-shapes";
import { useBenchChat, useBenchJob } from "./use-bench-records";

const compact = (v: unknown): string => {
  try {
    return typeof v === "string" ? v : JSON.stringify(v);
  } catch {
    return String(v);
  }
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A slide in a line: its heading or title where it names one (also inside `slide` or its first block). */
function slideLine(v: unknown): string {
  const pick = (o: Record<string, unknown>): string | null => {
    for (const k of ["heading", "title", "headline", "kicker"])
      if (typeof o[k] === "string" && (o[k] as string).trim()) return o[k] as string;
    return null;
  };
  if (typeof v === "number" || typeof v === "string") return String(v);
  if (isObj(v)) {
    const inner = isObj(v.slide) ? v.slide : v;
    const blocks = Array.isArray(inner.blocks) ? inner.blocks.filter(isObj) : [];
    const named = pick(v) ?? pick(inner) ?? blocks.map(pick).find(Boolean) ?? null;
    if (named) return blocks.length ? `${named} · ${blocks.length} blocks` : named;
  }
  const text = compact(v);
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

const clock = (iso: string) => (iso.length >= 19 ? iso.slice(11, 19) : iso);

function rowsOf(chatId: string, items: JobView["calls"]) {
  const recordOf = new Map(items.map((i) => [i.step, i.recordId]));
  return rowsFromSteps(
    items.map((i) => i.step),
    (s) => {
      const roundId = recordOf.get(s);
      return roundId ? { runId: chatId, roundId } : null;
    }
  );
}

/** "Slides asked 4 · offered 5 · made 5": what the analyst asked for next to what the offer pre-picked and what was made. */
export function countLine(c: SlideCount): string {
  const n = (x: number | null) => (x === null ? "?" : String(x));
  const parts = [`Slides asked ${n(c.asked)}`, `offered ${n(c.offered)}`];
  if (c.picked !== null && c.picked !== c.offered) parts.push(`picked ${c.picked}`);
  parts.push(`made ${n(c.made)}`);
  return `${parts.join(" · ")}${c.note ? ` · ${c.note}` : ""}`;
}

/**
 * The plan per slide next to the result. The polled job read leaves the rows' bodies out, so the two rows are read
 * whole (once each, step-bodies.ts) when the panel shows them.
 */
function useSlideLines(v: JobView): { lines: SlideLine[]; error: string | null } {
  const { plan, result } = v.slideRows;
  const planKey = plan ? `${plan.recordId}:${plan.step.seq}` : "";
  const resultKey = result ? `${result.recordId}:${result.step.seq}` : "";
  const [read, setRead] = useState<{ key: string; lines: SlideLine[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = `${planKey}|${resultKey}`;
  useEffect(() => {
    if (v.slides.length > 0 || (!plan && !result)) return;
    let alive = true;
    const whole = (c: typeof plan): Promise<TraceStep | null> =>
      c ? wholeStep({ runId: v.chatId, roundId: c.recordId }, c.step.seq) : Promise.resolve(null);
    Promise.all([whole(plan), whole(result)])
      .then(([p, r]) => {
        if (alive) setRead({ key, lines: slideLines(p, r) });
      })
      .catch(() => {
        if (alive) setError("Could not read the plan and the result.");
      });
    return () => {
      alive = false;
    };
    // The rows' keys name them; the objects change with every poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, v.chatId, v.slides.length]);
  if (v.slides.length > 0) return { lines: v.slides, error: null };
  return { lines: read?.key === key ? read.lines : [], error };
}

const STATUS_TONE: Record<string, PillTone> = {
  running: "running",
  failed: "failed",
  stopped: "red",
  done: "ran",
  started: "plain",
  open: "plain",
  declined: "plain",
};

/** One file_jobs row as a lineage card: failed in red (solid), running in amber, done in green. */
function LineageCard({
  row,
  n,
  parentInferred,
}: {
  row: BenchFileJobRow;
  n: number;
  parentInferred: boolean;
}) {
  const detail = (row.detail ?? {}) as Record<string, unknown>;
  const ended = typeof detail.endedNote === "string" ? detail.endedNote : null;
  const tone =
    row.status === "failed"
      ? "border-2 border-[var(--bench-red)]"
      : row.status === "running"
        ? "border-2 border-[var(--bench-active)]"
        : row.status === "done"
          ? "border-[1.5px] border-[var(--bench-done)]"
          : "border border-[var(--bench-line)]";
  return (
    <div
      data-testid="lineage-card"
      data-status={row.status}
      className={`flex min-w-[180px] flex-1 flex-col gap-1 rounded-lg bg-white px-3 py-2.5 text-xs leading-[17px] ${tone}`}
    >
      <div className="flex items-center gap-1.5">
        <span className="font-mono text-[var(--bench-ink-3)]">{row.kind}</span>
        <b className="text-[13px] font-semibold">{`${row.kind === "offer" ? "Offer" : "Job"} ${n} · ${row.format}`}</b>
        <span className="ml-auto">
          <Pill tone={STATUS_TONE[row.status] ?? "plain"}>{row.status}</Pill>
        </span>
      </div>
      <span className="font-mono">{`${clock(row.createdAt)} ${row.kind === "job" ? `· tier ${row.tier}` : ""}`}</span>
      {row.heartbeatAt && row.status === "running" ? (
        <span className="font-mono">{`heartbeat ${clock(row.heartbeatAt)}`}</span>
      ) : null}
      {row.kind === "job" ? (
        <span>{`spent ${formatUsd(row.spentUsd)} · charged ${formatUsd(row.chargedUsd)}`}</span>
      ) : null}
      {parentInferred && row.kind === "offer" ? (
        <span>
          parent <Pill tone="running">inferred</Pill>
        </span>
      ) : null}
      {ended ? <span className="text-[var(--bench-red-ink)]">{`endedNote "${ended}"`}</span> : null}
    </div>
  );
}

/** The stages the job's model calls went through, in order, each with its count; the last one runs while it runs. */
function stagesOf(v: JobView, running: boolean) {
  const out: { label: string; n: number; ms: number }[] = [];
  for (const c of v.calls) {
    const last = out[out.length - 1];
    if (last && last.label === c.step.label) {
      last.n += 1;
      last.ms += c.step.ms;
    } else out.push({ label: c.step.label, n: 1, ms: c.step.ms });
  }
  return out.map((s, i) => ({ ...s, state: running && i === out.length - 1 ? "running" : "done" }));
}

/** The job whose file the deck preview shows: the newest done pptx job of the lineage. */
function previewJob(v: JobView): { id: string; workspaceId: string } | null {
  const done = [...v.rows]
    .reverse()
    .find((r) => r.kind === "job" && r.status === "done" && r.format === "pptx");
  return done ? { id: done.id, workspaceId: done.workspaceId } : null;
}

function JobBody({
  v,
  running,
  onShowInDocument,
  filingTurn = null,
  results = null,
}: {
  v: JobView;
  running: boolean;
  onShowInDocument?: (filingId: string) => void;
  filingTurn?: number | null;
  results?: readonly BenchResultRow[] | null;
}) {
  // Each row with its own record (the job's rows come from several), so its bodies can be read when it is opened.
  const materialRows = useMemo(() => rowsOf(v.chatId, v.material), [v]);
  const callRows = useMemo(() => rowsOf(v.chatId, v.calls), [v]);
  const slides = useSlideLines(v);
  const stages = stagesOf(v, running);
  const filing = v.rows.length === 0;
  const decisions = v.events.filter((e) => e.kind === "decision");
  const counts = v.count;
  const deck = filing ? null : previewJob(v);
  // The deck's measures, when the page holds the graded result row of the batch this job came from.
  const measured = useMemo(() => {
    const done = [...v.rows].reverse().find((r) => r.kind === "job" && r.status === "done");
    return done && results ? measuresForJob(results, done) : null;
  }, [v, results]);
  const labels = useMemo(
    () =>
      new Map<number, SlideLabel>(
        slides.lines.map((s) => [
          s.page,
          {
            planned: s.planned ? slideLine(s.planned) : null,
            made: s.made ? slideLine(s.made) : null,
          },
        ])
      ),
    [slides.lines]
  );
  const askedDiffers =
    counts && counts.asked !== null && counts.offered !== null && counts.asked !== counts.offered;
  let offers = 0;
  let jobs = 0;
  return (
    <div className="flex flex-col gap-3.5">
      {stages.length > 0 ? (
        <div
          className="grid gap-2"
          style={{ gridTemplateColumns: `repeat(${Math.min(7, stages.length)}, minmax(0, 1fr))` }}
        >
          {stages.map((s, i) => (
            <div
              key={`${s.label}-${i}`}
              className={`rounded-lg px-2.5 py-2 text-xs ${
                s.state === "running"
                  ? "border-2 border-[var(--bench-active)] bg-[#FFFBEB]"
                  : "border-[1.5px] border-[var(--bench-done)] bg-[#F3FCF6]"
              }`}
            >
              <b className="block truncate font-semibold">{s.label}</b>
              <span
                className={
                  s.state === "running"
                    ? "font-semibold text-[var(--bench-amber-ink)]"
                    : "text-[var(--bench-green-ink)]"
                }
              >
                {s.state === "running" ? `${s.n} so far` : `done · ${s.n} · ${formatMs(s.ms)}`}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      <Panel className="flex flex-col gap-2.5 px-4 py-3.5">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-[15px] font-semibold">
            {filing ? "The filing" : "How the file was made"}
          </h3>
          <Mono>rows[] · lineage · records[].trace</Mono>
        </div>
        {filing ? (
          decisions.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {decisions.map((d, i) => (
                <div
                  key={i}
                  className="flex-1 rounded-lg border border-[var(--bench-line)] bg-white px-3 py-2.5 text-xs"
                >
                  <span className="font-mono text-[var(--bench-ink-3)]">decision</span>
                  <b className="block text-[13px] font-semibold">{d.text}</b>
                  <span className="font-mono text-[var(--bench-ink-3)]">{clock(d.at)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-[var(--bench-ink-3)]">
              No decision recorded for this filing.
            </p>
          )
        ) : (
          <div className="flex flex-wrap items-stretch gap-2">
            {v.rows.map((r, i) => (
              <div key={r.id} className="flex flex-1 items-stretch gap-2">
                {i > 0 ? (
                  <span aria-hidden="true" className="self-center text-[var(--bench-ink-3)]">
                    →
                  </span>
                ) : null}
                <LineageCard
                  row={r}
                  n={r.kind === "offer" ? ++offers : ++jobs}
                  parentInferred={v.parentInferred}
                />
              </div>
            ))}
          </div>
        )}
        <ol data-testid="job-events" className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs">
          {v.events.map((e, i) => (
            <li
              key={`${e.id}-${i}`}
              data-kind={e.kind}
              className={
                e.kind === "decision" && !/: pass/.test(e.text) ? "text-[var(--bench-red-ink)]" : ""
              }
            >
              <span className="font-mono text-[var(--bench-ink-3)]">{clock(e.at)}</span> {e.text}
              {e.instance ? (
                <span className="text-[var(--bench-ink-3)]">{` · instance ${e.instance}`}</span>
              ) : null}
            </li>
          ))}
        </ol>
        {v.endedNote ? (
          <p className="text-xs text-[var(--bench-ink-2)]">{`Why: ${v.endedNote}`}</p>
        ) : null}
      </Panel>

      {filing ? (
        <FilingDiff
          filingId={v.jobId}
          v={v}
          turn={filingTurn}
          onShowInDocument={onShowInDocument}
        />
      ) : null}

      {!filing ? (
        <div className="grid gap-3.5 xl:grid-cols-[minmax(0,1fr)_380px]">
          <Panel className="flex min-w-0 flex-col gap-2.5 px-4 py-3.5">
            <h3 className="text-[15px] font-semibold">Plan versus result</h3>
            {counts ? (
              <div className="flex flex-wrap items-center gap-5 rounded-lg border border-[var(--bench-line)] px-3 py-2 text-[13px]">
                <span data-testid="job-count" className="sr-only">
                  {countLine(counts)}
                </span>
                {(
                  [
                    ["Asked", counts.asked],
                    ["Offered", counts.offered],
                    ["Picked on the card", counts.picked],
                    ["Made", counts.made],
                  ] as const
                ).map(([k, x]) => (
                  <span key={k} aria-hidden="true">
                    <span className="text-[var(--bench-ink-3)]">{k}</span> <b>{x ?? "?"}</b>
                  </span>
                ))}
                {askedDiffers ? (
                  <span className="ml-auto">
                    <Pill tone="failed">asked ≠ offered</Pill>
                  </span>
                ) : null}
              </div>
            ) : (
              <p data-testid="job-count" className="text-xs text-[var(--bench-ink-3)]">
                No slide count recorded.
              </p>
            )}
            {counts?.note ? (
              <p className="text-xs text-[var(--bench-ink-2)]">{counts.note}</p>
            ) : null}
            {counts?.askedWords ? (
              <p data-testid="job-asked-words" className="text-xs text-[var(--bench-ink-2)]">
                {`Asked for: "${counts.askedWords}"`}
              </p>
            ) : null}
            {slides.error ? <Banner tone="red">{slides.error}</Banner> : null}
            {slides.lines.length > 0 ? (
              <div className="overflow-hidden rounded-lg border border-[var(--bench-line)] text-xs">
                <div className="grid grid-cols-[40px_1fr_1fr] gap-2 bg-[#F7F8FA] px-2.5 py-1.5 font-semibold uppercase tracking-[0.05em] text-[var(--bench-ink-3)]">
                  <span>Page</span>
                  <span>Planned</span>
                  <span>Made</span>
                </div>
                {slides.lines.map((s) => (
                  <div
                    key={s.page}
                    className="grid grid-cols-[40px_1fr_1fr] gap-2 border-t border-[#EEF0F3] px-2.5 py-1.5 align-top"
                  >
                    <span>{s.page}</span>
                    <span
                      className="break-words"
                      title={s.planned ? compact(s.planned) : undefined}
                    >
                      {s.planned ? slideLine(s.planned) : "—"}
                    </span>
                    <span
                      className={`break-words ${s.made ? "" : "text-[var(--bench-ink-3)]"}`}
                      title={s.made ? compact(s.made) : undefined}
                    >
                      {s.made ? slideLine(s.made) : running ? "waiting" : "—"}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
            <NeedsApi n="9">
              The analyst&apos;s own asked count on the record (Asked is make_file&apos;s).
            </NeedsApi>
            {measured ? (
              <>
                <h4 className="mt-1 text-[13px] font-semibold">Measures</h4>
                <MeasuresTable m={measured.measures} scores={measured.scores} />
              </>
            ) : null}
          </Panel>
          <Panel className="flex min-w-0 flex-col gap-2 px-4 py-3.5 text-xs leading-[18px]">
            <h3 className="text-[15px] font-semibold">Material picked</h3>
            {v.material.length > 0 ? (
              <StepsTable rows={materialRows} compact />
            ) : (
              <p className="text-[var(--bench-ink-3)]">No material row recorded.</p>
            )}
          </Panel>
        </div>
      ) : null}

      {deck ? <JobPreview jobId={deck.id} workspaceId={deck.workspaceId} labels={labels} /> : null}

      <Panel className="flex flex-col gap-2 px-4 py-3.5">
        <div className="flex items-baseline justify-between">
          <h3 className="text-[15px] font-semibold">{`Model calls (${v.calls.length})`}</h3>
          <Mono>{running ? "so far" : "per step"}</Mono>
        </div>
        {v.calls.length > 0 ? (
          <StepsTable rows={callRows} compact />
        ) : (
          <p className="text-xs text-[var(--bench-ink-3)]">No model call recorded.</p>
        )}
      </Panel>
    </div>
  );
}

export function JobPanel({
  jobId,
  follow,
  carrier = null,
  onClose,
  onShowInDocument,
  filingTurn = null,
  results = null,
}: {
  jobId: string;
  /** Read again every second while it runs (a job started from the dock). */
  follow?: boolean;
  /** The bench's one poll, which carries those reads (poll-carrier.ts). */
  carrier?: BenchPollCarrier | null;
  onClose: () => void;
  /** A filing's "Show in the document": the Document tab, its parts lit. */
  onShowInDocument?: (filingId: string) => void;
  /** A filing's turn in the chat on screen, when the shell knows it ("Before · Turn 5"). */
  filingTurn?: number | null;
  /** The stored result rows on screen in the Evals tab: a deck job's measures are read from the one that graded it. */
  results?: readonly BenchResultRow[] | null;
}) {
  const job = useBenchJob(jobId, { follow, carrier });
  const v = job.value;
  const running = !!v && v.rows.some((r) => r.status === "running");
  const failed = !!v && v.rows.some((r) => r.status === "failed");
  const filing = jobId.startsWith("fil-");
  const kind = filing ? "Filing" : v?.rows[0]?.format === "pptx" ? "Slides job" : "File job";
  return (
    <section aria-label="Job" data-testid="job-panel" className="flex flex-col gap-3.5">
      <Panel className="flex flex-wrap items-center gap-2.5 px-4 py-3.5">
        <b className="text-base font-semibold">{kind}</b>
        <Mono>{jobId}</Mono>
        {running ? (
          <Pill tone="running">{follow ? "running · following live" : "running"}</Pill>
        ) : failed ? (
          <Pill tone="failed">failed</Pill>
        ) : v ? (
          <Pill tone="ran">done</Pill>
        ) : null}
        <span className="flex-1" />
        <Mono className="hidden xl:inline">{`GET /admin/moe/bench/jobs/:jobId${follow && running ? " · polled every 1 s" : ""}`}</Mono>
        <button
          type="button"
          aria-label="Close the job"
          onClick={onClose}
          className={btnClass("secondary", true)}
        >
          <Icon name="x" size={12} />
          Close
        </button>
        <HereLine id="job" className="basis-full" />
      </Panel>
      {job.error ? (
        <Banner tone="red">{`Couldn't load job ${jobId}: ${job.error} A filing's id starts with fil-.`}</Banner>
      ) : v ? (
        <JobBody
          v={v}
          running={running}
          onShowInDocument={onShowInDocument}
          filingTurn={filingTurn}
          results={results}
        />
      ) : (
        <p className="text-sm text-[var(--bench-ink-3)]">Loading the job…</p>
      )}
    </section>
  );
}

const JOB_TONE: Record<string, string> = {
  failed: "text-[var(--bench-red-ink)]",
  done: "text-[var(--bench-green-ink)]",
  running: "text-[var(--bench-amber-ink)]",
};

/** "then: a filing, a request after the turn": the records that followed a turn, in words. */
function afterTurn(refs: readonly BenchRecordRef[] | undefined): string {
  if (!refs?.length) return "";
  const counts = new Map<string, number>();
  for (const r of refs) {
    const w = r.scope === "post" ? "a request after the turn (next questions or replies)" : r.scope;
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return `then: ${[...counts].map(([w, n]) => (n > 1 ? `${w} ×${n}` : w)).join(", ")}`;
}

/** The dock's chat picker: a chat id or link, its turns (open one on the map) and its offers and jobs. */
export function OpenChat({
  initialChatId = null,
  onOpenTurn,
  onOpenJob,
}: {
  /** A chat to open at once (the page's `?follow=`). */
  initialChatId?: string | null;
  onOpenTurn: (turn: BenchRunListItem) => void;
  onOpenJob: (jobId: string) => void;
}) {
  const chat = useBenchChat();
  const [text, setText] = useState("");
  const { open } = chat;
  useEffect(() => {
    if (!initialChatId) return;
    setText(initialChatId);
    void open(initialChatId);
  }, [initialChatId, open]);
  const v = chat.value;
  return (
    <div
      data-testid="open-chat"
      className="flex flex-col gap-2.5 text-xs leading-[17px] text-[var(--bench-ink)]"
    >
      <b className="text-sm font-semibold">Open a chat</b>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void chat.open(text);
        }}
      >
        <label className="sr-only" htmlFor="bench-chat-id">
          Chat id
        </label>
        <input
          id="bench-chat-id"
          aria-label="Chat id"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="chat id or chat link"
          className="h-[30px] min-w-0 flex-1 rounded-md border-[1.5px] border-[var(--bench-accent)] px-2 font-mono text-xs"
        />
        <button type="submit" className={btnClass("secondary", true)} disabled={!text.trim()}>
          Open
        </button>
        {chat.chatId ? (
          <button type="button" className={btnClass("secondary", true)} onClick={chat.close}>
            Clear
          </button>
        ) : null}
      </form>
      {chat.loading ? <p className="text-[var(--bench-ink-3)]">Loading the chat…</p> : null}
      {chat.error ? <Banner tone="red">{chat.error}</Banner> : null}
      {v ? (
        <>
          <Caps>{`Turns · ${v.turns.length}`}</Caps>
          <ul data-testid="chat-turns" className="m-0 flex list-none flex-col gap-0.5 p-0">
            {v.turns.map((t, i) => (
              <li key={t.roundId}>
                <button
                  type="button"
                  onClick={() => onOpenTurn(t)}
                  className="grid w-full grid-cols-[48px_1fr_auto] gap-1.5 rounded px-1.5 py-1 text-left hover:bg-[var(--bench-accent-tint)]"
                >
                  <b>{`Turn ${i + 1}`}</b>
                  <span className="truncate">{t.ask}</span>
                  <span className={t.outcome === "running" ? JOB_TONE.running : JOB_TONE.done}>
                    {`${t.outcome} · ${formatUsd(t.usd)}`}
                  </span>
                </button>
                {afterTurn(v.byTurn.get(t.roundId)) ? (
                  <span
                    data-testid="chat-turn-after"
                    className="block pl-[54px] text-[var(--bench-ink-3)]"
                  >
                    {afterTurn(v.byTurn.get(t.roundId))}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          <Caps>{`Filings · ${v.filings.length}`}</Caps>
          {v.filings.length ? (
            <ul data-testid="chat-filings" className="m-0 flex list-none flex-col gap-1 p-0">
              {v.filings.map((f) => {
                const at = f.forRoundId ? v.turns.findIndex((t) => t.roundId === f.forRoundId) : -1;
                return (
                  <li key={f.jobId} className="flex flex-wrap items-center gap-1.5">
                    <span>{at >= 0 ? `Turn ${at + 1}` : "Add to simpledoc"}</span>
                    <span className="text-[var(--bench-ink-3)]">{`· ${formatUsd(f.usd)}`}</span>
                    <button
                      type="button"
                      data-testid="chat-filing-open"
                      className="font-semibold underline"
                      onClick={() => onOpenJob(f.jobId!)}
                    >
                      {DOC_COPY.beforeAfter}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="m-0 text-[var(--bench-ink-3)]">No filing in this chat.</p>
          )}
          <Caps>Offers and jobs</Caps>
          <ul data-testid="chat-jobs" className="m-0 flex list-none flex-col gap-1 p-0">
            {v.lineages.map((l, i) => (
              <li
                key={l.offer?.id ?? l.jobs[0]?.id ?? i}
                className="flex flex-wrap items-center gap-1.5"
              >
                {l.offer ? (
                  <button
                    type="button"
                    className="underline"
                    onClick={() => onOpenJob(l.offer!.id)}
                  >
                    {`Offer ${l.offer.format} · ${l.offer.status}`}
                  </button>
                ) : (
                  <span>No offer</span>
                )}
                {l.jobs.map((j) => (
                  <button
                    key={j.id}
                    type="button"
                    className={`font-semibold underline ${JOB_TONE[j.status] ?? ""}`}
                    onClick={() => onOpenJob(j.id)}
                  >
                    {`→ job ${j.status}`}
                  </button>
                ))}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
