/**
 * The bench's one poll. Three things are read while a turn or a job runs: the followed chat (use-dock-follow.ts), the
 * turn's steps (use-bench-run.ts) and the followed job (use-bench-records.ts `useBenchJob`). The chat poll carries the
 * other two (GET /admin/moe/bench/chats/:chatId?steps=…&job=…), so a running turn costs one request a second, not
 * three.
 *
 * Each reader registers what it wants here and gets the answer back through `deliver`. A reader keeps its own poll as
 * a fallback and skips it while the carrier has delivered lately (an older server, which sends no extras, or a chat
 * poll that has stopped), so nothing goes unread if the carrier goes quiet.
 */

import type { BenchJobResponse, BenchStepsResponse } from "@simplesurface/shared";

import type { ChatExtras } from "@/lib/moe-bench/bench-api";

/** A reader that has been carried within this long skips its own poll. */
export const CARRIED_FRESH_MS = 2500;

export type StepsReader = {
  /** The chat (run) whose round is wanted: carried only by that chat's poll. */
  runId: string;
  want: () => ChatExtras["steps"] | null;
  /** The answer; null when the round has no rows yet (the steps route's 404). */
  deliver: (res: BenchStepsResponse | null) => void;
};

export type JobReader = {
  jobId: string;
  want: () => ChatExtras["job"] | null;
  /** The answer; null when nothing of it is recorded (the job route's 404). */
  deliver: (res: BenchJobResponse | null) => void;
};

export class BenchPollCarrier {
  private steps: StepsReader | null = null;
  private job: JobReader | null = null;
  private carriedAt = { steps: 0, job: 0 };
  private wake: (() => void) | null = null;
  // The server asked for a pause (a 429 on the chat read): every reader's own poll waits too.
  private holdUntil = 0;

  /** A 429 on the chat read: the readers' own polls wait as long as the server asked, too. */
  hold(ms: number): void {
    this.holdUntil = Math.max(this.holdUntil, Date.now() + ms);
  }

  /** The chat poll's "read now", called when a reader registers. The returned function removes it. */
  setWake(fn: () => void): () => void {
    this.wake = fn;
    return () => {
      if (this.wake === fn) this.wake = null;
    };
  }

  /**
   * Register the steps reader; the returned function removes it. The reader's own poll waits one fresh spell first,
   * so the chat poll can carry the first read (and the two do not both read at the start of a turn).
   */
  setSteps(reader: StepsReader): () => void {
    this.steps = reader;
    this.carriedAt.steps = Date.now();
    this.wake?.();
    return () => {
      if (this.steps === reader) this.steps = null;
    };
  }

  /** Register the job reader (its first read is its own; the chat poll carries the ones after). */
  setJob(reader: JobReader): () => void {
    this.job = reader;
    this.carriedAt.job = Date.now();
    this.wake?.();
    return () => {
      if (this.job === reader) this.job = null;
    };
  }

  /** Something is waiting to be carried: the chat poll keeps the fast pace while it is. */
  get wanting(): boolean {
    return !!(this.steps?.want() || this.job?.want());
  }

  /** The extras for a read of `chatId`. */
  extrasFor(chatId: string): ChatExtras {
    const out: ChatExtras = {};
    const steps = this.steps?.runId === chatId ? this.steps.want() : null;
    if (steps) out.steps = steps;
    const job = this.job?.want();
    if (job) out.job = job;
    return out;
  }

  /** The chat read's answer to `asked`: each extra it carries goes to its reader (a server that sends none: nothing). */
  deliver(
    asked: ChatExtras,
    res: { steps?: BenchStepsResponse | null; job?: BenchJobResponse | null }
  ): void {
    const now = Date.now();
    if (asked.steps && res.steps !== undefined && this.steps) {
      this.carriedAt.steps = now;
      this.steps.deliver(res.steps);
    }
    if (asked.job && res.job !== undefined && this.job?.jobId === asked.job.jobId) {
      this.carriedAt.job = now;
      this.job.deliver(res.job);
    }
  }

  /** The chat poll carried this lately, or the server asked for a pause: the reader's own poll skips a beat. */
  carried(kind: "steps" | "job"): boolean {
    const now = Date.now();
    return now < this.holdUntil || now - this.carriedAt[kind] < CARRIED_FRESH_MS;
  }
}
