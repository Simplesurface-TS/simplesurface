"use client";

/**
 * Following a chat. Two inputs, as the map's own:
 *   - live: the chat client relays every run frame over BroadcastChannel("moe-bench") (same origin, admin only); each
 *     one goes to `onFrame`, which the run hook folds into the map's marks and the turn it follows;
 *   - record: the chat's record (GET /admin/moe/bench/chats/:chatId), read every second while a turn or a job is
 *     running, so a finished step, a new turn and a job started from the dock's offer card show without a frame for
 *     them. An identical answer changes nothing. With nothing running the reads slow down (10 s, then 20, 40, up to
 *     60 s while nothing changes); a frame or a running turn brings the pace back. Nothing is read while the tab is
 *     hidden (one read as soon as it shows again). A 429 waits as long as the server asks, and says nothing.
 *   This read is the bench's one poll: it also carries the followed turn's steps and the followed job's read
 *   (poll-carrier.ts), so a running turn costs one request a second.
 * The chat followed is the one the page was asked to follow (`?follow=<chatId>`, "Watch on bench" in the app's chat),
 * in whatever workspace it is; else the one open in the dock (the sessions store's current thread), in the dock's
 * workspace only. What runs now is the chat read's `active` (the turn with no done row, the running jobs); an older
 * server that does not say is read from the newest turn's outcome and the jobs' statuses.
 */

import { useEffect, useRef, useState } from "react";
import type { BenchChatResponse, BenchFileJobRow, BenchRunListItem } from "@simplesurface/shared";

import { MOE_BENCH_CHANNEL } from "@/lib/moe-bench-relay";
import { useSessionsStore } from "@/lib/sessions-store";

import { getBenchChat, isRateLimited, retryAfter } from "@/lib/moe-bench/bench-api";
import type { BenchPollCarrier } from "./poll-carrier";
import { chatView, type ChatView } from "./trace-shapes";

export const FOLLOW_POLL_MS = 1000;
export const IDLE_POLL_MS = 10_000;
/** The slowest idle pace: the gap doubles from IDLE_POLL_MS up to this while nothing changes. */
export const IDLE_POLL_MAX_MS = 60_000;

/** The gap after an idle read: back to IDLE_POLL_MS when the read changed something, else double, up to the cap. */
export function nextIdleGap(prev: number, changed: boolean): number {
  return changed ? IDLE_POLL_MS : Math.min(IDLE_POLL_MAX_MS, Math.max(IDLE_POLL_MS, prev * 2));
}
/** The gap before the first idle doubling: IDLE_POLL_MS doubled once gives the 10 → 20 → 40 → 60 s steps. */
const IDLE_START = IDLE_POLL_MS / 2;
/** A run that relays no frame for this long is taken as over (its closing frame was missed). */
export const LIVE_SILENCE_MS = 120_000;

/** The chat a bench URL asks to follow (`?follow=<chatId>`), or null. Only an id's own characters are taken. */
export function followParam(search: string): string | null {
  try {
    const id = new URLSearchParams(search).get("follow")?.trim() ?? "";
    return /^[0-9a-f-]{8,64}$/i.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * A relayed message: the frame itself, or `{ frame, workspaceId? }`. Null when it holds no frame, when it is another
 * workspace's, or (following one chat, `chatId`) when the frame names another chat.
 */
export function relayedFrame(
  data: unknown,
  workspaceId: string | null,
  chatId: string | null = null
): Record<string, unknown> | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  const inner = msg.frame;
  if (typeof inner === "object" && inner !== null && !Array.isArray(inner)) {
    // A relay that names its workspace: only the followed chat's workspace is followed.
    if (typeof msg.workspaceId === "string" && workspaceId && msg.workspaceId !== workspaceId)
      return null;
    const frame = inner as Record<string, unknown>;
    if (chatId && typeof frame.runId === "string" && frame.runId && frame.runId !== chatId)
      return null;
    return frame;
  }
  return typeof msg.type === "string" ? msg : null;
}

/** What a chat read says, as one string: the poll keeps the last view when this does not change. */
export function chatSignature(res: BenchChatResponse): string {
  return [
    res.turns.map((t) => `${t.roundId}.${t.outcome}.${t.steps}.${t.usd}`).join(","),
    res.records.map((r) => `${r.recordId}.${r.steps}`).join(","),
    res.jobs.map((j) => `${j.id}.${j.status}.${j.updatedAt}`).join(","),
    res.active ? `${res.active.roundId ?? ""}.${res.active.jobIds.join("+")}` : "",
  ].join("|");
}

/** The chat's newest turn. */
export function latestTurn(view: ChatView | null): BenchRunListItem | null {
  return view && view.turns.length > 0 ? view.turns[view.turns.length - 1]! : null;
}

/**
 * The turn running now: the one the server names (`active.roundId`), or, from an older server, the newest turn when
 * its outcome is running. Null when none is (or the named turn is not listed yet).
 */
export function runningTurn(view: ChatView | null): BenchRunListItem | null {
  if (!view) return null;
  if (view.active) {
    const id = view.active.roundId;
    return id ? (view.turns.find((t) => t.roundId === id) ?? null) : null;
  }
  const t = latestTurn(view);
  return t?.outcome === "running" ? t : null;
}

/** The newest job of the chat that is running now (one the server names in `active.jobIds`, when it says), or null. */
export function runningJob(view: ChatView | null): BenchFileJobRow | null {
  if (!view) return null;
  const active = view.active ? new Set(view.active.jobIds) : null;
  let found: BenchFileJobRow | null = null;
  for (const l of view.lineages)
    for (const j of l.jobs)
      if (
        (active ? active.has(j.id) : j.status === "running") &&
        (!found || Date.parse(j.createdAt) >= Date.parse(found.createdAt))
      )
        found = j;
  return found;
}

export function useDockFollow(opts: {
  /** The dock's workspace; with no `follow` and no workspace, nothing is followed. */
  workspaceId: string | null;
  /** The chat the page was asked to follow (`?follow=`), in any workspace; null follows the dock's chat. */
  follow?: string | null;
  onFrame: (frame: Record<string, unknown>) => void;
  /** The bench's one poll: what the steps and job readers want carried with each chat read. */
  carrier?: BenchPollCarrier | null;
}) {
  const carrier = opts.carrier ?? null;
  const follow = opts.follow ?? null;
  const dockWorkspace = opts.workspaceId;
  const onFrameRef = useRef(opts.onFrame);
  onFrameRef.current = opts.onFrame;
  const storeChat = useSessionsStore((s) => s.currentRunId);
  const chatId = follow ?? storeChat;
  const [chat, setChat] = useState<ChatView | null>(null);
  // A chat followed by its id: its own workspace, from its first read (its frames are matched on it).
  const [followedWorkspace, setFollowedWorkspace] = useState<string | null>(null);
  const workspaceId = follow ? followedWorkspace : dockWorkspace;
  // Something is running, from the frames (between run:started and its end) or the last record read.
  const [liveRun, setLiveRun] = useState(false);
  // The live run's round (from its frames) and when its last frame came: what clears `liveRun` when its closing
  // frame was missed (the tab was hidden, the relay dropped it).
  const liveRound = useRef<string | null>(null);
  const lastFrameAt = useRef(0);

  useEffect(() => {
    if (!workspaceId || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(MOE_BENCH_CHANNEL);
    channel.onmessage = (e: MessageEvent) => {
      const frame = relayedFrame(e.data, workspaceId, follow);
      if (!frame) return;
      lastFrameAt.current = Date.now();
      if (typeof frame.roundId === "string" && frame.roundId) liveRound.current = frame.roundId;
      if (frame.type === "run:started") {
        liveRound.current =
          typeof frame.roundId === "string" && frame.roundId ? frame.roundId : null;
        setLiveRun(true);
      } else if (frame.type === "run:completed" || frame.type === "run:errored") setLiveRun(false);
      onFrameRef.current(frame);
    };
    return () => channel.close();
  }, [workspaceId, follow]);

  // The record says the live run's round has ended, or the run has been silent too long: it is over.
  useEffect(() => {
    if (!liveRun) return;
    const turn = chat?.turns.find((t) => t.roundId === liveRound.current);
    if (turn && turn.outcome !== "running" && chat?.active?.roundId !== turn.roundId)
      setLiveRun(false);
  }, [chat, liveRun]);

  const busy = liveRun || runningTurn(chat) !== null || runningJob(chat) !== null;

  // The last record read's signature: kept across the poll's change of pace, cleared with the chat.
  const lastSig = useRef<string | null>(null);
  useEffect(() => {
    lastSig.current = null;
    setChat(null);
  }, [chatId]);

  // Following by id needs no workspace to start: the first read names it.
  const canRead = !!chatId && (!!follow || !!dockWorkspace);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const liveRunRef = useRef(liveRun);
  liveRunRef.current = liveRun;
  useEffect(() => {
    if (!canRead || !chatId) return;
    let cancelled = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let idleGap = IDLE_START;
    const hidden = () => typeof document !== "undefined" && document.hidden;
    const schedule = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void tick(), ms);
    };
    const tick = async () => {
      timer = null;
      // Hidden: no read, no timer; the tab showing again reads at once.
      if (cancelled || inFlight || hidden()) return;
      if (liveRunRef.current && Date.now() - lastFrameAt.current > LIVE_SILENCE_MS)
        setLiveRun(false);
      inFlight = true;
      let changed = false;
      let wait: number | null = null;
      const asked = carrier ? carrier.extrasFor(chatId) : {};
      try {
        const res = await getBenchChat(chatId, asked);
        if (cancelled) return;
        if (follow) setFollowedWorkspace(res.workspaceId);
        // The sessions store is the app's: it can still name a thread of another workspace (the app was open
        // before the bench). Without `follow`, only the dock's own workspace is followed.
        if (follow || res.workspaceId === dockWorkspace) {
          carrier?.deliver(asked, res);
          const sig = chatSignature(res);
          if (sig !== lastSig.current) {
            lastSig.current = sig;
            changed = true;
            setChat(chatView(res));
          }
        }
      } catch (err) {
        // A 429: wait as long as the server asks, quietly. Anything else (a chat with no record yet, a failed read):
        // the next tick asks again.
        if (isRateLimited(err)) {
          wait = retryAfter(err);
          carrier?.hold(wait);
        }
      } finally {
        inFlight = false;
      }
      if (cancelled) return;
      if (wait === null) {
        if (busyRef.current || carrier?.wanting) {
          idleGap = IDLE_START;
          wait = FOLLOW_POLL_MS;
        } else {
          idleGap = nextIdleGap(idleGap, changed);
          wait = idleGap;
        }
      }
      schedule(wait);
    };
    const onVisible = () => {
      if (!hidden() && !timer && !inFlight) void tick();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
    // A reader asking to be carried (a job panel opened to follow a job): read now rather than at the idle pace.
    const unwake = carrier?.setWake(() => {
      if (!inFlight && !cancelled) schedule(0);
    });
    void tick();
    return () => {
      cancelled = true;
      unwake?.();
      if (timer) clearTimeout(timer);
      if (typeof document !== "undefined")
        document.removeEventListener("visibilitychange", onVisible);
    };
    // `busy`: a turn or a job starting or ending reads at once and sets the pace again.
  }, [canRead, follow, dockWorkspace, chatId, busy, carrier]);

  return { chatId, chat, busy, workspaceId };
}
