"use client";

import { useEffect, useState } from "react";

/**
 * A browser tab nobody is looking at gives its collaboration sockets back.
 *
 * Every live simple.doc editor holds one websocket, the API caps a user
 * at 12 of them, and a page keeps up to 4 editors alive — so three tabs
 * of the app reach the cap and the next document opens "Offline".
 *
 * Hidden tabs already lose those sockets today, just untidily: browsers
 * throttle timers in a background tab, the client's keep-alive falls
 * behind, and the server closes the connection with 4408 "Connection
 * Timeout" — after which the provider reconnects and takes the slot
 * straight back. This makes the same thing happen deliberately: after
 * five hidden minutes the socket is handed back for good, and only
 * comes back when the analyst returns to the tab.
 *
 * What is NOT given up: the Y.Doc, the editor, its content and the
 * IndexedDB cache all stay mounted. Only the transport pauses, so
 * returning costs about a second of reconnect and the document picks up
 * whatever it missed.
 *
 * "Returning" is any sign of the analyst, not only the tab becoming
 * visible: focus, a click or a key in the page (a page driven inside an
 * embedded or automated browser can stay "hidden" while it is used), and
 * Moe filing into the document (`wakeSimpleDoc`), so a filing shows in
 * the open editor without a reload. While paused the status bar says
 * nothing alarming: the pause is ours, and nothing is waiting to save.
 */

/** Moe filed into this document: its editor, if paused, reconnects now. */
const WAKE_EVENT = "simpledoc:wake";

export function wakeSimpleDoc(documentId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(WAKE_EVENT, { detail: { documentId } }));
}

/** What in the page counts as the analyst being back. */
const ACTIVITY_EVENTS = ["focus", "pointerdown", "keydown"] as const;

/** How long a tab must stay hidden before it hands its sockets back. */
export const HIDDEN_TAB_DISCONNECT_MS = 5 * 60_000;

/**
 * How often to look again while a provider still holds updates the
 * server has not acknowledged. A hidden tab receives no typing, so this
 * is a short wait for the last flush to land, not a poll that runs on.
 */
export const UNSYNCED_RECHECK_MS = 10_000;

/**
 * How many of those re-checks a provider that is between sockets gets
 * before this hidden stretch gives up on it — a minute at the interval
 * above. Bounded on purpose: a document the server refused for good
 * never authenticates, and re-checking it for the life of a hidden tab
 * would be the retry storm `collab-auth.ts` exists to stop.
 */
export const UNAUTHENTICATED_RECHECK_LIMIT = 6;

/**
 * The part of `HocuspocusProvider` this needs (@hocuspocus/provider
 * 4.6.0). Narrowing it to an interface keeps the tests honest: they can
 * pass a plain object instead of standing a websocket up.
 */
export interface PausableCollabProvider {
  connect(): unknown;
  disconnect(): void;
  /** True while updates written locally have not been acknowledged. */
  readonly hasUnsyncedChanges: boolean;
  /** True only while a live socket has completed the auth handshake. */
  readonly isAuthenticated: boolean;
  /** The scope the server granted this connection, once authenticated. */
  readonly authorizedScope: "read-write" | "readonly" | undefined;
}

/**
 * How long this tab waits, with a development escape hatch.
 *
 * Checking the real behaviour costs five hidden minutes, so in dev
 * `window.__collabPauseMs = 10_000` in the console shortens the wait for
 * the next hidden stretch. Read at schedule time, never in production,
 * and deliberately not an env var: every `NEXT_PUBLIC_*` flag here is a
 * build-time "=1" boolean that would also need turbo.json and Dockerfile
 * plumbing, which a debugging knob does not deserve.
 */
function hiddenDelayMs(): number {
  if (process.env.NODE_ENV === "production" || typeof window === "undefined") {
    return HIDDEN_TAB_DISCONNECT_MS;
  }
  const override = (window as { __collabPauseMs?: unknown }).__collabPauseMs;
  return typeof override === "number" && override > 0 ? override : HIDDEN_TAB_DISCONNECT_MS;
}

/**
 * Pauses one provider's socket while the browser tab is hidden.
 *
 * Called once, from the component that owns the provider — every
 * editor on the page runs its own copy, so "disconnect every live
 * simple.doc provider" happens without a registry to keep in step with
 * mounts and unmounts. True while the socket is paused by this hook.
 */
export function useHiddenTabCollabPause(
  provider: PausableCollabProvider | null,
  documentId?: string
): boolean {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (!provider || typeof document === "undefined") return;
    const target = provider;

    let timer: ReturnType<typeof setTimeout> | null = null;
    /** True only for a socket THIS hook closed — the one it may reopen. */
    let pausedByUs = false;
    /** Re-checks spent on a provider that was between sockets. */
    let unauthenticatedChecks = 0;

    /**
     * Dev-only trace. Everything this hook decides turns on two provider
     * fields that nothing else on the page shows, so without this a tab
     * that stayed connected gives no way to tell "the timer never fired"
     * from "it fired and the provider said it wasn't ready". Stripped
     * from the production bundle by the NODE_ENV check.
     */
    const report = (event: string) => {
      if (process.env.NODE_ENV === "production") return;
      console.info("[collab-pause]", {
        event,
        hidden: document.visibilityState === "hidden",
        isAuthenticated: target.isAuthenticated,
        hasUnsyncedChanges: target.hasUnsyncedChanges,
        pausedByUs,
      });
    };

    const cancel = () => {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
    };

    const schedule = (ms: number) => {
      cancel();
      report("schedule");
      timer = setTimeout(sweep, ms);
    };

    /** The tab has just gone away (or mounted hidden): fresh budget. */
    const beginHiddenStretch = () => {
      unauthenticatedChecks = 0;
      schedule(hiddenDelayMs());
    };

    function sweep() {
      timer = null;
      report("sweep");
      // The timer is the least trustworthy thing here: a hidden tab
      // throttles timers to roughly one tick a minute, and a machine
      // that slept can hold one for hours. Read the tab's state now
      // rather than trusting when this was scheduled.
      if (document.visibilityState !== "hidden") {
        resume();
        return;
      }
      if (pausedByUs) return;
      // No live socket to hand back — but that is not the same as
      // nothing to do. A hidden tab loses sockets on its own (22% of
      // production closes are 4408 "Connection Timeout"), so the
      // provider is often just between sockets and will be back in
      // seconds. Look again a few times, then stop for this hidden
      // stretch: a document the server refused for good (D24,
      // `collab-auth.ts`) never authenticates, and re-checking that one
      // until the tab closes is the retry storm D24 exists to stop.
      if (!target.isAuthenticated) {
        if (unauthenticatedChecks >= UNAUTHENTICATED_RECHECK_LIMIT) {
          report("give-up-unauthenticated");
          return;
        }
        unauthenticatedChecks += 1;
        report("retry-unauthenticated");
        schedule(UNSYNCED_RECHECK_MS);
        return;
      }
      // Never trade a socket for an edit — except where waiting could
      // never end. A read-only connection has its updates refused, not
      // queued: the server answers each one with SyncStatus(false)
      // (@hocuspocus/server 4.6.0), which never decrements
      // `unsyncedChanges`, so the counter can never reach zero. Nothing
      // is at risk in giving that socket up — the server was never
      // going to take those edits, and the Y.Doc and its IndexedDB
      // cache keep them either way.
      //
      // On a read-write connection the wait does end: the server acks
      // every update and every sync step, and if the socket dies
      // mid-wait the next look falls into the bounded branch above.
      if (target.authorizedScope !== "readonly" && target.hasUnsyncedChanges) {
        schedule(UNSYNCED_RECHECK_MS);
        return;
      }
      target.disconnect();
      pausedByUs = true;
      setPaused(true);
      report("disconnect");
    }

    function resume() {
      cancel();
      if (!pausedByUs) return;
      pausedByUs = false;
      setPaused(false);
      report("resume");
      // A fresh socket means a fresh token: the provider calls the
      // configured token function again when the connection opens, so
      // an hour of idling doesn't come back with an expired one.
      void Promise.resolve(target.connect()).catch(() => {
        // `connect()` hands back the provider's own retry promise. It
        // rejects only once that retry budget is spent, and the
        // provider keeps trying after that, and the status bar says
        // "Offline" once the server stays out of reach. Nothing to
        // report here, and deliberately nothing that looks like a failure.
      });
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        if (timer === null && !pausedByUs) beginHiddenStretch();
      } else {
        resume();
      }
    };

    /** The analyst is back (or Moe filed here): reconnect, and if the tab is still hidden, start the clock again. */
    const onActivity = () => {
      resume();
      if (document.visibilityState === "hidden") beginHiddenStretch();
    };
    const onWake = (e: Event) => {
      const id = (e as CustomEvent<{ documentId?: string }>).detail?.documentId;
      if (id && id === documentId) onActivity();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    for (const name of ACTIVITY_EVENTS) window.addEventListener(name, onActivity, true);
    window.addEventListener(WAKE_EVENT, onWake);
    // Mounted into a tab that is already hidden — no visibilitychange
    // event is coming, so start the clock here.
    if (document.visibilityState === "hidden") beginHiddenStretch();

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      for (const name of ACTIVITY_EVENTS) window.removeEventListener(name, onActivity, true);
      window.removeEventListener(WAKE_EVENT, onWake);
      cancel();
      setPaused(false);
    };
  }, [provider, documentId]);
  return paused;
}
