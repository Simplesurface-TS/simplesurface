"use client";

/**
 * Check a run's three panels for one turn of the run's chat (H6): Steps (the turn record as a timeline: what ran,
 * on which model and host, when it started, how long it took and what it cost, a host the call gave up on marked, a
 * pause over 10 s shown as a gap), What Moe knew and What Moe did (turn-box-view.tsx), and "Make an eval from this
 * turn". Any turn of the chat can be picked, not only the one opened: the list is the chat's recorded turns and its
 * turns that kept a box (a live chat has boxes only), oldest first.
 *
 * Each panel reads once per turn. Steps are the record's (bench-only on live); the box is kept for every turn.
 */

import { useEffect, useMemo, useState } from "react";
import {
  stepsTimeline,
  type BenchEvalDraftResponse,
  type BenchTurnBoxResponse,
  type TimelineRow,
  type TraceStep,
} from "@simplesurface/shared";

import {
  errorLine,
  getBenchChat,
  getBenchSteps,
  getBoxTurns,
  getTurnBox,
  makeEvalDraft,
} from "@/lib/moe-bench/bench-api";

import { btnClass, caps, mono } from "./bench-next-ui";
import { boxRun, costWords, durationWords, toRun } from "./runs-data";
import { BOX_COPY, DidPanel, KnewPanel } from "./turn-box-view";
import type { Run } from "./types";

const PANELS_COPY = {
  turn: "Turn",
  turnOption: (n: number, ask: string) =>
    `${n}. "${ask.slice(0, 70)}${ask.length > 70 ? "…" : ""}"`,
  steps: "Steps",
  reading: "Reading…",
  noSteps:
    "No steps are recorded for this turn. On live, only turns started from the Bench keep their steps; what Moe knew and did is below.",
  noBox: "Nothing of this turn could be read.",
  gap: (ms: string) => `${ms} with nothing running`,
  hostFailed: (why: string) => `host gave up (${why}), moved to the next`,
  makeEval: "Make an eval from this turn",
  making: "Adding it to your drafts…",
  made: (caseId: string) =>
    `Added to your draft of the golden conversations as "${caseId}". Find it in Edit & publish, under your drafts; publishing is the usual flow.`,
  noEvalBox: "This turn kept no box, so there is nothing to seed an eval from.",
} as const;

/**
 * The chat's turns as runs: its recorded turns and its boxed ones, by round, oldest first. Read once per chat. A turn
 * picked here opens as the run on the page, so everything above the panels follows it too (H7).
 */
function useTurns(run: Run): Run[] {
  const [turns, setTurns] = useState<{ chat: string; turns: Run[] } | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all([
      getBenchChat(run.runId)
        .then((c) => c.turns)
        .catch(() => []),
      getBoxTurns(run.runId)
        .then((b) => b.turns)
        .catch(() => []),
    ]).then(([recorded, boxed]) => {
      const by = new Map<string, { run: Run; startedAt: string }>();
      for (const t of boxed)
        by.set(t.roundId, { run: boxRun(run.runId, t), startedAt: t.startedAt });
      for (const t of recorded) {
        const asked = toRun(t, null);
        by.set(t.roundId, {
          run: asked.ask ? asked : { ...asked, ask: by.get(t.roundId)?.run.ask ?? "" },
          startedAt: t.startedAt,
        });
      }
      if (alive)
        setTurns({
          chat: run.runId,
          turns: [...by.values()]
            .sort((x, y) => Date.parse(x.startedAt) - Date.parse(y.startedAt))
            .map((t) => t.run),
        });
    });
    return () => {
      alive = false;
    };
  }, [run.runId]);
  return turns?.chat === run.runId ? turns.turns : [];
}

type Read<T> = { status: "loading" } | { status: "missing" } | { status: "ready"; value: T };

/** One read per (chat, turn); a 404 is "missing", anything else too (the panel says so plainly). */
function useRead<T>(key: string, read: () => Promise<T>): Read<T> {
  const [state, setState] = useState<{ key: string; v: Read<T> } | null>(null);
  useEffect(() => {
    let alive = true;
    read()
      .then((value) => alive && setState({ key, v: { status: "ready", value } }))
      .catch(() => alive && setState({ key, v: { status: "missing" } }));
    return () => {
      alive = false;
    };
    // `read` is rebuilt every render; the key names what it reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state?.key === key ? state.v : { status: "loading" };
}

const offset = (ms: number) => `+${(ms / 1000).toFixed(1)} s`;

function StepRow({ row }: { row: TimelineRow }) {
  if (row.type === "gap")
    return (
      <li
        data-testid="step-gap"
        className="py-1 text-center text-[12px] italic text-[var(--bn-bad-ink)]"
      >
        {offset(row.offsetMs)} · {PANELS_COPY.gap(durationWords(row.ms))}
      </li>
    );
  const s: TraceStep = row.step;
  return (
    <li
      data-testid="step-row"
      data-kind={s.kind}
      data-host-failed={row.hostFailed ? "1" : undefined}
      className={`grid grid-cols-[64px_1fr_auto] gap-2 border-t border-paper-sand py-1 text-[12px] first:border-t-0 ${row.hostFailed ? "text-[var(--bn-bad-ink)]" : ""}`}
    >
      <span className="font-mono text-ink-medium">{offset(row.offsetMs)}</span>
      <span className="min-w-0">
        <b className="font-medium">{s.label}</b> <span className="text-ink-medium">{s.kind}</span>
        {s.model || s.host ? (
          <span className={`${mono} block`}>{[s.model, s.host].filter(Boolean).join(" · ")}</span>
        ) : null}
        {row.hostFailed ? (
          <span className="block font-semibold">
            {PANELS_COPY.hostFailed(String(row.hostFailed.why ?? "no reply"))}
          </span>
        ) : null}
      </span>
      <span className="whitespace-nowrap text-right text-ink-medium">
        {durationWords(row.ms)}
        {s.usd > 0 ? ` · ${costWords(s.usd)}` : ""}
      </span>
    </li>
  );
}

function StepsPanel({ runId, roundId, phase }: { runId: string; roundId: string; phase: string }) {
  const steps = useRead(`${runId}:${roundId}:${phase}`, () => getBenchSteps(runId, { roundId }));
  const rows = useMemo(
    () => (steps.status === "ready" ? stepsTimeline(steps.value.steps) : []),
    [steps]
  );
  if (steps.status === "loading")
    return <p className="m-0 text-[12px] text-ink-medium">{PANELS_COPY.reading}</p>;
  if (steps.status === "missing" || !rows.length)
    return <p className="m-0 text-[12px] text-ink-medium">{PANELS_COPY.noSteps}</p>;
  return (
    <ol data-testid="steps-timeline" className="m-0 max-h-[420px] list-none overflow-auto p-0">
      {rows.map((r, i) => (
        <StepRow key={r.type === "step" ? `s${r.step.seq}` : `g${i}`} row={r} />
      ))}
    </ol>
  );
}

function MakeEval({ runId, roundId, hasBox }: { runId: string; roundId: string; hasBox: boolean }) {
  const [state, setState] = useState<
    | { key: string; status: "making" }
    | { key: string; status: "made"; value: BenchEvalDraftResponse }
    | { key: string; status: "error"; line: string }
    | null
  >(null);
  const key = `${runId}:${roundId}`;
  const mine = state?.key === key ? state : null;
  const make = () => {
    setState({ key, status: "making" });
    makeEvalDraft(runId, roundId)
      .then((value) => setState({ key, status: "made", value }))
      .catch((err: unknown) =>
        setState({ key, status: "error", line: errorLine(err, "Could not add the eval.") })
      );
  };
  if (!hasBox) return <p className="m-0 text-[12px] text-ink-medium">{PANELS_COPY.noEvalBox}</p>;
  return (
    <div data-testid="make-eval">
      <button
        type="button"
        className={btnClass({ sm: true })}
        disabled={mine?.status === "making"}
        onClick={make}
      >
        {mine?.status === "making" ? PANELS_COPY.making : PANELS_COPY.makeEval}
      </button>
      {mine?.status === "made" ? (
        <p role="status" className="m-0 mt-1 text-[12px] text-ink-dark">
          {PANELS_COPY.made(mine.value.caseId)}
        </p>
      ) : mine?.status === "error" ? (
        <p role="alert" className="m-0 mt-1 text-[12px] text-[var(--bn-bad-ink)]">
          {mine.line}
        </p>
      ) : null}
    </div>
  );
}

export function TurnPanels({ run, onPick }: { run: Run; onPick: (turn: Run) => void }) {
  const turns = useTurns(run);
  const roundId = run.id;
  // A running turn is read again once it ends: its box is written then.
  const phase = run.running ? "running" : "ended";
  const box = useRead<BenchTurnBoxResponse>(`${run.runId}:${roundId}:${phase}`, () =>
    getTurnBox(run.runId, roundId)
  );
  const head = `mb-1.5 mt-4 ${caps}`;
  return (
    <div data-testid="turn-panels">
      {turns.length > 1 ? (
        <label className="mt-4 flex flex-wrap items-center gap-2 text-[12px]">
          <span className={caps}>{PANELS_COPY.turn}</span>
          <select
            aria-label={PANELS_COPY.turn}
            value={roundId}
            onChange={(e) => {
              const turn = turns.find((t) => t.id === e.target.value);
              if (turn) onPick(turn);
            }}
            className="min-w-0 max-w-full rounded-md border border-paper-parchment bg-paper-white px-2 py-1 text-[12px]"
          >
            {turns.map((t, i) => (
              <option key={t.id} value={t.id}>
                {PANELS_COPY.turnOption(i + 1, t.ask)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className={head}>{PANELS_COPY.steps}</div>
      <StepsPanel runId={run.runId} roundId={roundId} phase={phase} />
      <div className={head}>{BOX_COPY.knew}</div>
      {box.status === "loading" ? (
        <p className="m-0 text-[12px] text-ink-medium">{PANELS_COPY.reading}</p>
      ) : box.status === "missing" ? (
        <p className="m-0 text-[12px] text-ink-medium">{PANELS_COPY.noBox}</p>
      ) : (
        <KnewPanel data={box.value} />
      )}
      <div className={head}>{BOX_COPY.did}</div>
      {box.status === "ready" ? <DidPanel data={box.value} /> : null}
      <div className="mt-3">
        <MakeEval
          runId={run.runId}
          roundId={roundId}
          hasBox={box.status === "ready" && !!box.value.box}
        />
      </div>
    </div>
  );
}
