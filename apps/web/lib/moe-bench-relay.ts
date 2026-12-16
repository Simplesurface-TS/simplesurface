"use client";

/**
 * The chat's relay to the Moe bench ("watch a turn flow on the bench"), for platform admins only. Every stream frame
 * the chat receives is posted to `BroadcastChannel("moe-bench")` as `{ frame, workspaceId }`: `run:started` always
 * carries `runId`, and a frame carries the round's `roundId` once the stream has named one. The file events the chat
 * sees go to the same channel as `{ chatId, runId, workspaceId, event }`: an offer shown, a file started from it (with
 * its job id), a job's status. The old bench page (`/admin/moe/bench?follow=<chatId>`) listens. For anyone else there
 * is no channel at all.
 */
import { useCallback, useEffect, useRef } from "react";
import { useFileJobsStore } from "./file-jobs-store";

export const MOE_BENCH_CHANNEL = "moe-bench";

/**
 * The chat header's "Watch on bench" link (admins only): the new Bench's Check a run, opened on this chat
 * (`?run=<chatId>`; it shows the chat's newest recorded turn).
 */
export const watchOnBenchHref = (chatId: string): string =>
  `/admin/moe/bench-next?run=${encodeURIComponent(chatId)}`;

export type BenchFileEvent =
  | { kind: "offer_shown"; offerId: string; format: string; status: string }
  | { kind: "file_started"; offerId: string; jobId: string }
  | { kind: "job_status"; jobId: string; status: string };

export type BenchRelayMessage =
  | { frame: Record<string, unknown>; workspaceId: string | null }
  | {
      chatId: string | null;
      runId: string | null;
      workspaceId: string | null;
      event: BenchFileEvent;
    };

/** A file event with the chat it belongs to (its offer's or job's own chat, never just the one open now). */
type Fact = { chatId: string | null; event: BenchFileEvent };

/** What the file store holds, reduced to what the bench is told about: a change in it is an event. */
function fileFacts(s: ReturnType<typeof useFileJobsStore.getState>): Map<string, Fact> {
  const out = new Map<string, Fact>();
  for (const [offerId, e] of Object.entries(s.offers)) {
    if (!e.offer) continue;
    const chatId = e.offer.threadId ?? null;
    out.set(`offer:${offerId}`, {
      chatId,
      event: { kind: "offer_shown", offerId, format: e.offer.format, status: e.offer.status },
    });
    if (e.offer.jobId)
      out.set(`started:${offerId}`, {
        chatId,
        event: { kind: "file_started", offerId, jobId: e.offer.jobId },
      });
  }
  for (const [jobId, e] of Object.entries(s.jobs))
    if (e.job)
      out.set(`job:${jobId}`, {
        chatId: e.job.threadId ?? null,
        event: { kind: "job_status", jobId, status: e.job.status },
      });
  return out;
}

/**
 * The relay, open while `enabled` (the user is an admin) and closed on unmount. Returns `relayFrame`, a stable
 * function the chat hands every frame to; a no-op while the relay is closed. `chatOf` reads the chat now open.
 */
export function useMoeBenchRelay(
  enabled: boolean,
  workspaceId: string | null,
  chatOf: () => string | null
): (frame: Record<string, unknown>) => void {
  const channel = useRef<BroadcastChannel | null>(null);
  const chatRef = useRef(chatOf);
  chatRef.current = chatOf;
  const workspaceRef = useRef(workspaceId);
  workspaceRef.current = workspaceId;
  // The round the stream last named: a frame that does not carry its own is tagged with it.
  const roundRef = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled || typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(MOE_BENCH_CHANNEL);
    channel.current = ch;
    const post = ({ chatId, event }: Fact) => {
      try {
        ch.postMessage({
          chatId,
          runId: chatId,
          workspaceId: workspaceRef.current,
          event,
        } satisfies BenchRelayMessage);
      } catch {
        // The bench is a watcher: a post that fails never touches the chat.
      }
    };
    let seen = fileFacts(useFileJobsStore.getState());
    for (const e of seen.values()) post(e);
    const unsubscribe = useFileJobsStore.subscribe((state) => {
      const now = fileFacts(state);
      for (const [key, e] of now) {
        const before = seen.get(key);
        if (!before || JSON.stringify(before) !== JSON.stringify(e)) post(e);
      }
      seen = now;
    });
    return () => {
      unsubscribe();
      channel.current = null;
      ch.close();
    };
  }, [enabled]);

  return useCallback((raw: Record<string, unknown>) => {
    const ch = channel.current;
    if (!ch) return;
    if (raw.type === "run:started") roundRef.current = null;
    if (typeof raw.roundId === "string") roundRef.current = raw.roundId;
    const runId = typeof raw.runId === "string" ? raw.runId : chatRef.current();
    const frame: Record<string, unknown> = {
      ...raw,
      ...(raw.type === "run:started" && runId ? { runId } : {}),
      ...(raw.roundId === undefined && roundRef.current ? { roundId: roundRef.current } : {}),
    };
    try {
      ch.postMessage({ frame, workspaceId: workspaceRef.current } satisfies BenchRelayMessage);
    } catch {
      // Never let the relay break the chat.
    }
  }, []);
}
