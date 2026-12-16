"use client";

/**
 * The bench's run: one thread at a time, in a bench workspace the admin
 * owns. Owns workspaceId, runId, roundId, messages, liveSteps and status.
 *
 * send(prompt) creates the workspace once, then runMoe (a fresh thread
 * when there is no runId, the same thread after). The roundId is the first
 * one the stream's frames carry. When the run completes, the thread, the
 * sources and the persisted steps are read back.
 *
 * The map's two inputs live here too: `marks`, what the live frames said each node is doing (read off every raw
 * frame the runner dispatches), and `steps`, the record, read whole every second while the run runs (rows land when a
 * step ends and can land out of order, so there is no cursor) and once more when it ends.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BenchRecordRef,
  BenchRunListItem,
  BenchStepsResponse,
  BenchTier,
  TraceStep,
} from "@simplesurface/shared";

import { fetchSessionDetail } from "@/lib/sessions-api";
import { fetchSessionSources, type SessionSource } from "@/lib/sources-api";
import { runMoe } from "@/lib/moe-run";

import {
  cancelBenchRun,
  createBenchWorkspace,
  errorLine,
  getBenchSteps,
  isRateLimited,
  retryAfter,
} from "@/lib/moe-bench/bench-api";
import type { ThreadSegment } from "@/lib/moe-bench/thread";
import { NO_MARKS, markFrame, type Marks } from "./map-lighting";
import type { BenchPollCarrier } from "./poll-carrier";

export type RunStatus = "idle" | "running" | "done" | "error" | "cancelled";

export interface BenchMessage {
  id: string;
  role: "user" | "assistant";
  segments: ThreadSegment[];
  pending?: boolean;
  roundId?: string | null;
}

/** A step seen on the stream while the turn runs. */
export interface LiveStep {
  key: string;
  origin: "activity" | "tool";
  kind: string;
  label: string;
  detail?: string;
  count?: number;
  ms: number | null;
  input?: unknown;
  output?: unknown;
}

export interface BenchRunState {
  workspaceId: string | null;
  runId: string | null;
  roundId: string | null;
  rounds: string[];
  messages: BenchMessage[];
  liveSteps: LiveStep[];
  /** What the live frames lit, per node (cleared on a new turn). Rows from `steps` finish them. */
  marks: Marks;
  steps: TraceStep[] | null;
  /** The records that follow the turn on screen (its offers, jobs, filings, post-turn requests), as the steps route
   *  lists them; empty on an older server. */
  linked: BenchRecordRef[];
  stepsNote: string | null;
  sources: SessionSource[];
  /** The tier the run on screen ran on: a past run's own; null for a live turn (the server picks it). */
  tier: BenchTier | null;
  status: RunStatus;
  error: string | null;
  /** A past run opened from the list: nothing can be sent into it. */
  readOnly: boolean;
  /** Bumped when a read-back finishes, so the report and files panels refetch. */
  refreshKey: number;
}

const EMPTY: BenchRunState = {
  workspaceId: null,
  runId: null,
  roundId: null,
  rounds: [],
  messages: [],
  liveSteps: [],
  marks: NO_MARKS,
  steps: null,
  linked: [],
  stepsNote: null,
  sources: [],
  tier: null,
  status: "idle",
  error: null,
  readOnly: false,
  refreshKey: 0,
};

/** The persisted steps are written off the answer path: ask a few times until the `done` row is there. */
const STEP_POLLS = 8;
const STEP_POLL_MS = 1000;

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * What a polled round says, as one string: the poll replaces the rows only when this changes, so an identical answer
 * leaves `steps` as it was (and the map and the Steps tab do not redraw for it). Rows land when a step ends and do not
 * change after, so the done flag, the rounds and each row's seq, end, time and cost say whether anything is new.
 */
export function stepsSignature(res: {
  steps?: readonly TraceStep[];
  rounds?: readonly string[];
  done?: boolean;
  linked?: readonly BenchRecordRef[];
}): string {
  const rows = Array.isArray(res.steps) ? res.steps : [];
  const rounds = Array.isArray(res.rounds) ? res.rounds : [];
  const linked = Array.isArray(res.linked) ? res.linked : [];
  return `${res.done === true}|${rounds.join(",")}|${rows
    .map((r) => `${r.seq}.${r.endedAt ?? ""}.${r.ms}.${r.usd}`)
    .join(",")}|${linked.map((l) => `${l.recordId}.${l.steps}`).join(",")}`;
}

/** The linked records of a steps response, or none (an older server lists none). */
const linkedOf = (res: { linked?: unknown }): BenchRecordRef[] =>
  Array.isArray(res.linked) ? (res.linked as BenchRecordRef[]) : [];

/** A step seen again under the same key replaces the earlier one in place; a new key is appended. */
/** What opening a recorded turn needs: the list's row, or a graded eval row's ids. */
export type RunRef = Pick<BenchRunListItem, "runId" | "roundId" | "workspaceId" | "tier">;

export function upsertLiveStep(steps: LiveStep[], step: LiveStep): LiveStep[] {
  const at = steps.findIndex((s) => s.key === step.key);
  if (at === -1) return [...steps, step];
  const next = steps.slice();
  next[at] = { ...step, detail: step.detail ?? steps[at]!.detail };
  return next;
}

export function useBenchRun(
  opts: { onTurnSettled?: () => void; carrier?: BenchPollCarrier | null } = {}
) {
  const onTurnSettledRef = useRef(opts.onTurnSettled);
  onTurnSettledRef.current = opts.onTurnSettled;
  const [state, setState] = useState<BenchRunState>(EMPTY);
  const patch = useCallback((p: Partial<BenchRunState>) => setState((s) => ({ ...s, ...p })), []);

  // The workspace the bench creates: once per page visit. A past run opened read-only never replaces it.
  const ownWorkspace = useRef<string | null>(null);
  const runIdRef = useRef<string | null>(null);
  const roundIdRef = useRef<string | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const detailByStep = useRef<Map<string, string>>(new Map());
  const generation = useRef(0);
  /** The dock turn being followed (see followTurn below); null when the run on screen is the bench's own or a past one. */
  const followingRef = useRef<{
    runId: string;
    workspaceId: string;
    gen: number;
    /** Rounds the chat's record already listed when the follow began: an end word for one of them is not this turn's. */
    priorRounds: ReadonlySet<string>;
  } | null>(null);
  /**
   * Whether the chat's record may take the screen for a running dock turn. Off once the viewer opens another run or a
   * new thread; on again with the next run:started the dock relays.
   */
  const autoFollowRef = useRef(true);

  useEffect(
    () => () => {
      generation.current += 1;
      stopRef.current?.();
    },
    []
  );

  const loadSteps = useCallback(
    async (runId: string, roundId: string | null, gen: number) => {
      for (let attempt = 0; attempt < STEP_POLLS; attempt++) {
        try {
          const res = await getBenchSteps(runId, { roundId });
          if (gen !== generation.current) return;
          patch({ steps: res.steps, rounds: res.rounds, linked: linkedOf(res), stepsNote: null });
          if (res.done) return;
        } catch (err) {
          if (gen !== generation.current) return;
          const status = (err as { status?: number } | null)?.status;
          if (status === 404) {
            // No rows (yet): the writer flushes a moment after the answer.
            patch({ stepsNote: "No recorded steps for this turn." });
          } else if (isRateLimited(err)) {
            // The server asked for a pause: wait as long as it said, then read again (quietly).
            await delay(retryAfter(err));
            if (gen !== generation.current) return;
            continue;
          } else {
            patch({ stepsNote: errorLine(err, "Could not load the recorded steps.") });
            return;
          }
        }
        await delay(STEP_POLL_MS);
        if (gen !== generation.current) return;
      }
    },
    [patch]
  );

  // While the turn runs, read its round every second: only the rows past the highest seq held (`after`), and never
  // their bodies (the server leaves prompt, reply and tool result out; a row's are read when it is opened). The map
  // lights a node done from its row; the frames (marks) show the step that has not ended yet. Rows can land out of
  // seq order, so one that lands late below `after` waits for the end-of-run read (`finish`), which reads the whole
  // round and takes over when the status leaves "running".
  // The chat poll carries this read while it follows the same chat (poll-carrier.ts): the own poll below is then the
  // fallback, and skips its beat while the carrier delivers. Nothing is read while the tab is hidden.
  const carrier = opts.carrier ?? null;
  const { status, runId: liveRunId, roundId: liveRoundId } = state;
  useEffect(() => {
    if (status !== "running" || !liveRunId || !liveRoundId) return;
    const gen = generation.current;
    let cancelled = false;
    let inFlight = false;
    // A 429: no own read until the server's wait is over.
    let pausedUntil = 0;
    let lastSignature: string | null = null;
    // The rows held for this round, by seq.
    const held = new Map<number, TraceStep>();
    let maxSeq = 0;
    const stale = () => cancelled || gen !== generation.current;
    const apply = (res: BenchStepsResponse) => {
      for (const r of Array.isArray(res.steps) ? res.steps : []) {
        if (!held.has(r.seq)) held.set(r.seq, r);
        if (r.seq > maxSeq) maxSeq = r.seq;
      }
      const rows = [...held.values()].sort((a, b) => a.seq - b.seq);
      const signature = stepsSignature({ ...res, steps: rows });
      if (signature === lastSignature) {
        // Nothing new since last second: keep `steps` as it is (only a note from a failed poll is cleared).
        setState((s) => (s.stepsNote === null ? s : { ...s, stepsNote: null }));
        return;
      }
      lastSignature = signature;
      const rounds = Array.isArray(res.rounds) ? res.rounds : null;
      setState((s) =>
        s.status !== "running"
          ? s
          : {
              ...s,
              steps: rows,
              linked: linkedOf(res),
              stepsNote: null,
              rounds: rounds ?? s.rounds,
            }
      );
    };
    const fail = (err: unknown) => {
      // No rows yet is the normal start of a turn, and a 429 waits for the next beat: say nothing. Anything else is
      // said, and polling goes on.
      const code = (err as { status?: number } | null)?.status;
      if (code !== 404 && !isRateLimited(err))
        patch({ stepsNote: errorLine(err, "Could not load the recorded steps.") });
    };
    const undo = carrier?.setSteps({
      runId: liveRunId,
      want: () =>
        stale() ? null : { roundId: liveRoundId, ...(maxSeq > 0 ? { after: maxSeq } : {}) },
      deliver: (res) => {
        if (stale()) return;
        if (res) apply(res);
      },
    });
    const tick = async () => {
      if (inFlight || Date.now() < pausedUntil || carrier?.carried("steps")) return;
      if (typeof document !== "undefined" && document.hidden) return;
      inFlight = true;
      try {
        const res = await getBenchSteps(liveRunId, {
          roundId: liveRoundId,
          ...(maxSeq > 0 ? { after: maxSeq } : {}),
        });
        if (stale()) return;
        apply(res);
      } catch (err) {
        if (stale()) return;
        if (isRateLimited(err)) pausedUntil = Date.now() + retryAfter(err);
        fail(err);
      } finally {
        inFlight = false;
      }
    };
    const timer = setInterval(() => void tick(), STEP_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
      undo?.();
    };
  }, [status, liveRunId, liveRoundId, patch, carrier]);

  /** Thread + sources, from the server. */
  const loadThread = useCallback(
    async (workspaceId: string, runId: string, gen: number) => {
      // A 429 waits as long as the server asks and reads again, once.
      const once = async <T>(read: () => Promise<T>): Promise<T> => {
        try {
          return await read();
        } catch (err) {
          if (!isRateLimited(err)) throw err;
          await delay(retryAfter(err));
          return read();
        }
      };
      try {
        const detail = await once(() => fetchSessionDetail(workspaceId, runId));
        if (gen !== generation.current) return;
        patch({
          messages: detail.messages
            .slice()
            .sort((a, b) => a.sequence_num - b.sequence_num)
            .map((m) => ({
              id: m.id,
              role: m.role,
              segments: (Array.isArray(m.segments) ? m.segments : []) as ThreadSegment[],
              roundId: m.round_id,
            })),
        });
      } catch (err) {
        if (gen !== generation.current) return;
        patch({ error: errorLine(err, "Could not read the thread back.") });
      }
      try {
        const sources = await once(() => fetchSessionSources(workspaceId, runId));
        if (gen !== generation.current) return;
        patch({ sources });
      } catch (err) {
        if (gen !== generation.current) return;
        patch({ error: errorLine(err, "Could not read the sources.") });
      }
      if (gen === generation.current) setState((s) => ({ ...s, refreshKey: s.refreshKey + 1 }));
    },
    [patch]
  );

  const finish = useCallback(
    async (workspaceId: string, runId: string, gen: number) => {
      patch({ status: "done" });
      await Promise.all([
        loadThread(workspaceId, runId, gen),
        loadSteps(runId, roundIdRef.current, gen),
      ]);
      // The recorded steps (and their `done` row) are in: the runs list can show the turn as finished.
      if (gen === generation.current) onTurnSettledRef.current?.();
    },
    [loadSteps, loadThread, patch]
  );

  const send = useCallback(
    async (prompt: string) => {
      const text = prompt.trim();
      if (!text || stopRef.current) return;
      // A bench turn takes the screen from a dock turn being followed.
      // (The composer is read-only while one is; this keeps a stray send out of the dock's thread.)
      if (followingRef.current) {
        followingRef.current = null;
        generation.current += 1;
        runIdRef.current = null;
        setState((s) => ({ ...EMPTY, refreshKey: s.refreshKey }));
      }
      const gen = generation.current;

      setState((s) => ({
        ...s,
        status: "running",
        error: null,
        liveSteps: [],
        marks: NO_MARKS,
        steps: null,
        linked: [],
        stepsNote: null,
        roundId: null,
        tier: null,
        readOnly: false,
        messages: [
          ...s.messages,
          { id: `local-user-${Date.now()}`, role: "user", segments: [{ type: "text", text }] },
          { id: "pending", role: "assistant", segments: [], pending: true },
        ],
      }));
      roundIdRef.current = null;
      detailByStep.current = new Map();

      let workspaceId = ownWorkspace.current;
      if (!workspaceId) {
        try {
          const created = await createBenchWorkspace(`bench ${new Date().toISOString()}`);
          workspaceId = created.id;
          ownWorkspace.current = workspaceId;
        } catch (err) {
          if (gen !== generation.current) return;
          setState((s) => ({
            ...s,
            status: "error",
            error: errorLine(err, "Could not create the bench workspace."),
            messages: s.messages.filter((m) => m.id !== "pending"),
          }));
          return;
        }
      }
      patch({ workspaceId });
      const ws = workspaceId;

      const sessionId = runIdRef.current ?? undefined;
      stopRef.current = runMoe({
        workspaceId: ws,
        prompt: text,
        ...(sessionId ? { sessionId } : {}),
        // A bench turn says so: the live service writes the turn record only for such a request.
        bench: true,
        onRunStarted: (id) => {
          runIdRef.current = id;
          patch({ runId: id });
        },
        onFrame: (frame) => {
          // Every frame, by its own event name: the map lights the node it shows (running now, or just finished).
          setState((s) => {
            const marks = markFrame(s.marks, frame);
            return marks === s.marks ? s : { ...s, marks };
          });
          if (roundIdRef.current === null && typeof frame.roundId === "string" && frame.roundId) {
            roundIdRef.current = frame.roundId;
            patch({ roundId: frame.roundId });
          }
          // The parsed activity event drops `detail` (a search's query); keep it from the raw frame.
          if (
            frame.type === "activity" &&
            typeof frame.stepId === "string" &&
            typeof frame.detail === "string"
          ) {
            detailByStep.current.set(frame.stepId, frame.detail);
          }
        },
        onText: (chunk) =>
          setState((s) => ({
            ...s,
            messages: s.messages.map((m) => {
              if (m.id !== "pending") return m;
              const last = m.segments[m.segments.length - 1];
              if (last && last.type === "text" && typeof last.text === "string") {
                return {
                  ...m,
                  segments: [...m.segments.slice(0, -1), { type: "text", text: last.text + chunk }],
                };
              }
              return { ...m, segments: [...m.segments, { type: "text", text: chunk }] };
            }),
          })),
        onActivity: (ev) =>
          setState((s) => ({
            ...s,
            // Activity frames update a step under the same stepId ("Checking…" then "Checked…").
            liveSteps: upsertLiveStep(s.liveSteps, {
              key: ev.stepId ? `a-${ev.stepId}` : `n-${s.liveSteps.length}`,
              origin: "activity",
              kind: ev.kind,
              label: ev.label,
              detail: detailByStep.current.get(ev.stepId) ?? ev.detail,
              count: ev.count,
              ms: ev.elapsedMs,
            }),
          })),
        onToolCall: (ev) =>
          setState((s) => ({
            ...s,
            liveSteps: upsertLiveStep(s.liveSteps, {
              key: ev.tool_use_id ? `t-${ev.tool_use_id}` : `n-${s.liveSteps.length}`,
              origin: "tool",
              kind: "tool",
              label: ev.name,
              ms: ev.latency_ms ?? null,
              input: ev.input,
              output: ev.output,
            }),
          })),
        onRunCompleted: (summary) => {
          stopRef.current = null;
          const runId = summary.runId || runIdRef.current;
          if (!runId) {
            patch({ status: "error", error: "The run finished without a run id." });
            return;
          }
          runIdRef.current = runId;
          void finish(ws, runId, gen);
        },
        onError: (message) => {
          stopRef.current = null;
          setState((s) => ({
            ...s,
            status: "error",
            error: message,
            messages: s.messages.filter((m) => m.id !== "pending"),
          }));
          // The turn's record still holds what ran before it failed (and the error row): the map shows it.
          const failed = runIdRef.current;
          if (failed) void loadSteps(failed, roundIdRef.current, gen);
        },
        onInterrupted: () => {
          stopRef.current = null;
          setState((s) => ({
            ...s,
            status: "error",
            error: "The connection dropped before Moe finished. The run may still be going.",
            messages: s.messages.filter((m) => m.id !== "pending"),
          }));
        },
        onRunEnded: () => {
          stopRef.current = null;
          const runId = runIdRef.current;
          if (runId) void finish(ws, runId, gen);
        },
      });
    },
    [finish, loadSteps, patch]
  );

  const cancel = useCallback(async () => {
    const stop = stopRef.current;
    const runId = runIdRef.current;
    const workspaceId = ownWorkspace.current;
    if (!stop) return;
    stop();
    stopRef.current = null;
    setState((s) => ({
      ...s,
      status: "cancelled",
      messages: s.messages.filter((m) => m.id !== "pending"),
    }));
    if (runId && workspaceId) {
      try {
        await cancelBenchRun(workspaceId, runId);
      } catch (err) {
        patch({ error: errorLine(err, "The stop request failed.") });
      }
      // What ran before the stop is in the record: read it so the map shows it.
      await loadSteps(runId, roundIdRef.current, generation.current);
    }
  }, [loadSteps, patch]);

  /** A new, empty thread. The bench workspace stays. */
  const reset = useCallback(() => {
    generation.current += 1;
    followingRef.current = null;
    autoFollowRef.current = false;
    stopRef.current?.();
    stopRef.current = null;
    runIdRef.current = null;
    roundIdRef.current = null;
    setState((s) => ({ ...EMPTY, refreshKey: s.refreshKey + 1 }));
  }, []);

  /** Open a past run, read-only: its thread, sources and persisted steps. */
  const loadRun = useCallback(
    async (item: RunRef | BenchRunListItem) => {
      generation.current += 1;
      followingRef.current = null;
      autoFollowRef.current = false;
      const gen = generation.current;
      stopRef.current?.();
      stopRef.current = null;
      runIdRef.current = item.runId;
      roundIdRef.current = item.roundId;
      setState((s) => ({
        ...EMPTY,
        workspaceId: item.workspaceId,
        runId: item.runId,
        roundId: item.roundId,
        tier: item.tier,
        status: "done",
        readOnly: true,
        refreshKey: s.refreshKey,
      }));
      await Promise.all([
        loadThread(item.workspaceId, item.runId, gen),
        loadSteps(item.runId, item.roundId, gen),
      ]);
    },
    [loadSteps, loadThread]
  );

  /** Switch the Steps tab to another round of the same run. */
  const selectRound = useCallback(
    async (roundId: string) => {
      const runId = runIdRef.current;
      if (!runId) return;
      roundIdRef.current = roundId;
      patch({ roundId, steps: null, linked: [], stepsNote: null });
      await loadSteps(runId, roundId, generation.current);
    },
    [loadSteps, patch]
  );

  /** Read the thread again (a file started from an offer adds a file_job segment to it). */
  const refreshThread = useCallback(async () => {
    const workspaceId = state.workspaceId;
    const runId = runIdRef.current;
    if (workspaceId && runId) await loadThread(workspaceId, runId, generation.current);
  }, [loadThread, state.workspaceId]);

  // ── Following the docked chat ────────────────────────────────────────────
  // The real chat, docked on the bench, runs its own turns; the bench only follows them. Its frames come relayed over
  // BroadcastChannel (use-dock-follow.ts) and light the map as the bench's own would; its rows come from the same
  // 1 s poll (status "running"); when it ends the thread and the record are read back as for a bench turn.

  /**
   * Start following a dock turn: the run on screen becomes it, read-only (it is sent from the dock, not here).
   * `fresh`: a run:started frame (a new turn began; it always takes the screen). Otherwise the chat's record says the
   * turn is running, which takes the screen only while auto-follow is on. `priorRounds`: the rounds the record already
   * listed, none of which is this turn.
   */
  const followTurn = useCallback(
    (
      t: { runId: string; roundId: string | null; workspaceId: string; tier?: BenchTier | null },
      opts: { fresh?: boolean; priorRounds?: readonly string[] } = {}
    ) => {
      // The bench's own turn is running: it stays on screen.
      if (stopRef.current) return;
      if (opts.fresh) autoFollowRef.current = true;
      else if (!autoFollowRef.current) return;
      const following = followingRef.current;
      // A thread's turns share its run id: the same run is the same turn unless a new one began (run:started) or the
      // record names another round.
      if (
        !opts.fresh &&
        following &&
        following.gen === generation.current &&
        following.runId === t.runId &&
        (roundIdRef.current === null || t.roundId === null || roundIdRef.current === t.roundId)
      ) {
        if (roundIdRef.current === null && t.roundId && !following.priorRounds.has(t.roundId)) {
          roundIdRef.current = t.roundId;
          patch({ roundId: t.roundId });
        }
        return;
      }
      generation.current += 1;
      const gen = generation.current;
      const priorRounds = new Set((opts.priorRounds ?? []).filter((r) => r !== t.roundId));
      followingRef.current = { runId: t.runId, workspaceId: t.workspaceId, gen, priorRounds };
      runIdRef.current = t.runId;
      roundIdRef.current = t.roundId;
      detailByStep.current = new Map();
      setState((s) => ({
        ...EMPTY,
        workspaceId: t.workspaceId,
        runId: t.runId,
        roundId: t.roundId,
        rounds: s.runId === t.runId ? s.rounds : [],
        tier: t.tier ?? null,
        status: "running",
        readOnly: true,
        refreshKey: s.refreshKey,
      }));
    },
    [patch]
  );

  /**
   * A dock turn ended. `roundId` null: the followed run's own closing frame (run:completed or run:errored), which
   * always ends it. A round named by the chat's record ends it only when that round is the one followed: the round
   * its frames named, or, before any did, a round the record had not listed when the follow began (an earlier turn's
   * "ok" never ends the turn after it).
   */
  const followEnded = useCallback(
    (runId: string, roundId: string | null, outcome: "ok" | "error") => {
      const following = followingRef.current;
      if (!following || following.runId !== runId || following.gen !== generation.current) return;
      if (roundId !== null) {
        if (
          roundIdRef.current !== null
            ? roundIdRef.current !== roundId
            : following.priorRounds.has(roundId)
        )
          return;
        if (roundIdRef.current === null) {
          roundIdRef.current = roundId;
          patch({ roundId });
        }
      }
      followingRef.current = null;
      if (outcome === "ok") {
        void finish(following.workspaceId, runId, following.gen);
      } else {
        patch({ status: "error" });
        void loadSteps(runId, roundIdRef.current, following.gen);
      }
    },
    [finish, loadSteps, patch]
  );

  /**
   * One frame the docked chat relayed. run:started starts following its run (keeping a round it names); later frames
   * of that run light the map, name its round and add live steps; run:completed (or run:errored) ends it.
   * `priorRounds`: the rounds the chat's record lists at that moment, none of which is the new turn.
   */
  const followFrame = useCallback(
    (frame: Record<string, unknown>, workspaceId: string, priorRounds: readonly string[] = []) => {
      const type = typeof frame.type === "string" ? frame.type : "";
      const runId = typeof frame.runId === "string" && frame.runId ? frame.runId : null;
      const roundId = typeof frame.roundId === "string" && frame.roundId ? frame.roundId : null;
      if (type === "run:started" && runId) {
        followTurn({ runId, roundId, workspaceId }, { fresh: true, priorRounds });
        return;
      }
      const following = followingRef.current;
      if (!following || following.gen !== generation.current) return;
      if (runId && runId !== following.runId) return;
      if (type === "run:completed" || type === "run:errored") {
        followEnded(following.runId, null, type === "run:completed" ? "ok" : "error");
        return;
      }
      // The first round a frame names is the followed turn's (kept outside the state update, which may run twice).
      const named = roundIdRef.current === null && roundId !== null ? roundId : null;
      if (named) roundIdRef.current = named;
      setState((s) => {
        if (s.status !== "running" || s.runId !== following.runId) return s;
        let next = s;
        const marks = markFrame(s.marks, frame);
        if (marks !== s.marks) next = { ...next, marks };
        if (s.roundId === null && named) next = { ...next, roundId: named };
        if (
          type === "activity" &&
          typeof frame.label === "string" &&
          typeof frame.kind === "string"
        ) {
          const stepId = typeof frame.stepId === "string" ? frame.stepId : "";
          next = {
            ...next,
            liveSteps: upsertLiveStep(next.liveSteps, {
              key: stepId ? `a-${stepId}` : `n-${next.liveSteps.length}`,
              origin: "activity",
              kind: frame.kind,
              label: frame.label,
              detail: typeof frame.detail === "string" ? frame.detail : undefined,
              ms: typeof frame.elapsedMs === "number" ? frame.elapsedMs : null,
            }),
          };
        }
        return next;
      });
    },
    [followTurn, followEnded]
  );

  return {
    state,
    send,
    cancel,
    reset,
    loadRun,
    selectRound,
    refreshThread,
    followTurn,
    followFrame,
    followEnded,
  };
}
