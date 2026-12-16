"use client";

/**
 * The two reads beyond a turn, as hooks the panels hold: a chat by its id (its turns, offers, jobs and other
 * records) and one job (or offer, or filing) by its id. Each read is once per id; a later answer for an id no longer
 * asked for is dropped. Errors are said in plain words, never retried.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { BenchJobResponse, BenchRecordRef, TraceStep } from "@simplesurface/shared";

import {
  NOT_A_BENCH_CHAT,
  errorLine,
  getBenchChat,
  getBenchJob,
  getBenchSteps,
  isRateLimited,
  retryAfter,
} from "@/lib/moe-bench/bench-api";
import type { BenchPollCarrier } from "./poll-carrier";
import type { StepSource } from "./step-bodies";
import { chatView, jobView, postNodeOf, type ChatView, type JobView } from "./trace-shapes";

type Read<T> = { loading: boolean; error: string | null; value: T | null };
const IDLE = { loading: false, error: null, value: null } as const;

const notFound = (err: unknown, what: string, fallback: string): string =>
  (err as { status?: number } | null)?.status === 404 ? what : errorLine(err, fallback);

/** "Open a chat": the chat's turns and jobs. `open("")` or `close()` clears it. */
export function useBenchChat() {
  const [state, setState] = useState<Read<ChatView> & { chatId: string | null }>({
    ...IDLE,
    chatId: null,
  });
  const asked = useRef<string | null>(null);

  const open = useCallback(async (chatId: string) => {
    const id = chatId.trim();
    asked.current = id || null;
    if (!id) {
      setState({ ...IDLE, chatId: null });
      return;
    }
    setState({ loading: true, error: null, value: null, chatId: id });
    try {
      const res = await getBenchChat(id);
      if (asked.current !== id) return;
      setState({ loading: false, error: null, value: chatView(res), chatId: id });
    } catch (err) {
      if (asked.current !== id) return;
      setState({
        loading: false,
        error: notFound(err, NOT_A_BENCH_CHAT, "Could not load the chat."),
        value: null,
        chatId: id,
      });
    }
  }, []);

  const close = useCallback(() => {
    asked.current = null;
    setState({ ...IDLE, chatId: null });
  }, []);

  return { ...state, open, close };
}

/** How often a followed job is read again while one of its rows is running. */
export const JOB_FOLLOW_MS = 1000;
/** A failed read of a followed job is retried later each time, up to this gap; a 404 is not retried. */
export const JOB_RETRY_MAX_MS = 30_000;

/** A job read with each record's rows merged into those already held (a read with `after` serves only new ones). */
export function mergeJob(
  res: BenchJobResponse,
  held: Map<string, Map<number, TraceStep>>
): BenchJobResponse {
  return {
    ...res,
    records: res.records.map((r) => {
      let rows = held.get(r.recordId);
      if (!rows) held.set(r.recordId, (rows = new Map()));
      for (const step of Array.isArray(r.trace) ? r.trace : [])
        if (!rows.has(step.seq)) rows.set(step.seq, step);
      return { ...r, trace: [...rows.values()].sort((a, b) => a.seq - b.seq) };
    }),
  };
}

/** What a job read says, as one string: rows' state and each record's length. */
export function jobSignature(res: BenchJobResponse): string {
  return [
    res.rows.map((r) => `${r.id}.${r.status}.${r.updatedAt}.${r.heartbeatAt ?? ""}`).join(","),
    res.records
      .map((r) => `${r.recordId}.${r.steps}.${Array.isArray(r.trace) ? r.trace.length : 0}`)
      .join(","),
  ].join("|");
}

const stillRunning = (v: JobView | null): boolean =>
  !!v && v.rows.some((r) => r.kind === "job" && r.status === "running");

/**
 * One job's whole record, read when `jobId` is set (null: nothing). With `follow`, read again every second while a job
 * of its lineage is running (the job panel following a job started from the dock), and no more once none is. With a
 * `carrier`, the chat poll carries those reads (poll-carrier.ts) and this hook's own read is the fallback. Nothing is
 * read while the tab is hidden; a 429 waits as long as the server asks.
 */
export function useBenchJob(
  jobId: string | null,
  opts: { follow?: boolean; carrier?: BenchPollCarrier | null } = {}
): Read<JobView> {
  const follow = opts.follow === true;
  const carrier = opts.carrier ?? null;
  const [state, setState] = useState<Read<JobView>>(IDLE);
  useEffect(() => {
    if (!jobId) {
      setState(IDLE);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastSig: string | null = null;
    // Whether the last view shown had a job running: an answer identical to it (no new view) says the same.
    let lastRunning = false;
    let retryMs = JOB_FOLLOW_MS;
    // Another read is wanted (the first; then, following, while it runs, and one whole read after it stops).
    let want = true;
    let inFlight = false;
    // Following, each read asks only for the rows past those held, per record (`after`); the rows held are merged in.
    // Rows can land below what is held, so the read after the job stops running is a whole one, and the last.
    const held = new Map<string, Map<number, TraceStep>>();
    let whole = true;
    setState({ loading: true, error: null, value: null });
    const after = () =>
      whole
        ? undefined
        : new Map([...held].map(([id, rows]) => [id, Math.max(0, ...rows.keys())] as const));
    const onAnswer = (answer: BenchJobResponse) => {
      retryMs = JOB_FOLLOW_MS;
      if (whole) held.clear();
      const res = mergeJob(answer, held);
      const wasWhole = whole;
      whole = false;
      // The same answer as last second: the panel keeps what it has.
      const sig = jobSignature(res);
      const value = sig === lastSig ? null : jobView(res);
      if (value) {
        lastSig = sig;
        lastRunning = stillRunning(value);
        setState({ loading: false, error: null, value });
      }
      if (!follow) want = false;
      // An unchanged answer is judged by the view it repeats: a finished job's repeat is not a reason to read again
      // (it used to be, so a done job was read every second, and carried by the chat poll, for as long as it stayed open).
      else if (lastRunning) want = true;
      else if (!wasWhole) {
        // It stopped running: one whole read picks up any row that landed below what was held.
        whole = true;
        want = true;
      } else want = false;
    };
    /** The next wait after a failed read, or null to stop. */
    const onError = (err: unknown): number | null => {
      setState((s) =>
        // Following: a failed read keeps what was shown and tries again (a 429 shows nothing at all).
        (follow && s.value) || (follow && isRateLimited(err))
          ? s
          : {
              loading: false,
              error: notFound(err, NOT_A_BENCH_CHAT, "Could not load the job."),
              value: null,
            }
      );
      // Nothing of it recorded (or the route is not deployed): stop. Any other failure: try again, later each time.
      if (!follow || (err as { status?: number } | null)?.status === 404) {
        want = false;
        return null;
      }
      if (isRateLimited(err)) return retryAfter(err);
      const wait = retryMs;
      retryMs = Math.min(JOB_RETRY_MAX_MS, retryMs * 2);
      return wait;
    };
    const schedule = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void run(), ms);
    };
    const run = async () => {
      timer = null;
      if (!live || !want) return;
      // Hidden, or the chat poll is carrying it: skip this beat (never the first read, which shows the panel).
      const hidden = typeof document !== "undefined" && document.hidden;
      if (inFlight || (follow && lastSig !== null && (hidden || carrier?.carried("job")))) {
        schedule(JOB_FOLLOW_MS);
        return;
      }
      inFlight = true;
      let wait: number | null = JOB_FOLLOW_MS;
      try {
        const a = after();
        const answer = await getBenchJob(jobId, a ? { after: a } : {});
        if (!live) return;
        onAnswer(answer);
        // The whole read after it stopped goes at once.
        if (whole) wait = 0;
      } catch (err) {
        if (!live) return;
        wait = onError(err);
      } finally {
        inFlight = false;
      }
      if (live && want && wait !== null) schedule(wait);
    };
    const undo = follow
      ? carrier?.setJob({
          jobId,
          want: () => (live && want && !inFlight ? { jobId, after: after() } : null),
          deliver: (res) => {
            if (!live || inFlight) return;
            if (res) onAnswer(res);
            else onError(Object.assign(new Error("job_not_found"), { status: 404 }));
          },
        })
      : undefined;
    void run();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      undo?.();
    };
  }, [jobId, follow, carrier]);
  return state;
}

/**
 * A post-turn record linked to the turn on screen (next questions, reply chips): its rows as served (no bodies), where
 * they live (for the one-row read), and the node it is about.
 */
export type LinkedPost = {
  ref: BenchRecordRef;
  source: StepSource;
  steps: TraceStep[];
  node: string | null;
};

/**
 * The post-turn records of the turn on screen (its steps read's `linked`, scope "post"), each read once per length.
 * They are kept apart from the turn's own rows: their seqs start at 1 too.
 */
export function useLinkedPosts(
  runId: string | null,
  linked: readonly BenchRecordRef[]
): LinkedPost[] {
  const posts = linked.filter((r) => r.scope === "post");
  const key = runId ? posts.map((r) => `${r.recordId}.${r.steps}`).join(",") : "";
  const [read, setRead] = useState<{ key: string; posts: LinkedPost[] }>({ key: "", posts: [] });
  useEffect(() => {
    if (!runId || !key) return;
    let live = true;
    void Promise.all(
      posts.map(async (ref): Promise<LinkedPost | null> => {
        try {
          const res = await getBenchSteps(runId, { roundId: ref.recordId });
          const steps = Array.isArray(res.steps) ? res.steps : [];
          return {
            ref,
            source: { runId, roundId: ref.recordId },
            steps,
            node: postNodeOf(steps),
          };
        } catch {
          // One record that cannot be read is left out; the turn still shows.
          return null;
        }
      })
    ).then((all) => {
      if (live) setRead({ key, posts: all.filter((p): p is LinkedPost => p !== null) });
    });
    return () => {
      live = false;
    };
    // `key` names the posts and their lengths; the array itself is new on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, key]);
  return read.key === key ? read.posts : [];
}
