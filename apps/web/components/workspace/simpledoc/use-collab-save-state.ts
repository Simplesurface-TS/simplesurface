"use client";

import { useEffect, useRef, useState } from "react";
import { isTerminalAuthFailure } from "./collab-auth";
import { isRefusedUpdate, type ReadableMessage } from "./collab-rights";
import type { SaveState } from "./simpledoc-status-bar";

/**
 * The editor's save state, from its collaboration provider — and "Offline" only when it is true.
 *
 * Seen on staging (13 Oct): the footer said "Offline — changes saved on this device" while the browser was online.
 * Every closed socket read as offline at once, though the provider reconnects on its own within seconds (a hidden tab
 * loses sockets to the server's 4408 timeout; a per-user cap refusal clears when another editor lets go), and a
 * socket the hidden-tab pause handed back on purpose read the same way.
 *
 * Now: the browser says it is offline → "Offline" at once. The socket closed or a retryable refusal → "Connecting…",
 * and "Offline" only if the server is still out of reach after OFFLINE_AFTER_MS. A refusal the server will only
 * repeat (D24) → "Offline" at once. Paused by us → "Saved": the pause waits for every change to be acknowledged.
 *
 * Refused (live, 17 Nov): the server answered an edit with "not applied" (this person may only read the simpledoc:
 * someone else holds its check-out, nobody does, or they can only view). The provider never counts such an edit as
 * saved, so the bar used to say "Saving…" for ever, or "Saved" after a re-open while the refused words were still on
 * screen. Now it says "Not saved" and stays so until the server takes this browser's changes (the person checked it
 * out) or they are discarded (a new provider).
 */

/** How long the server may stay out of reach before the bar says "Offline". */
export const OFFLINE_AFTER_MS = 15_000;

/** The part of `HocuspocusProvider` this reads (@hocuspocus/provider 4.6.0). */
export interface SaveStateProvider {
  /** True once the document has synced with the server. */
  readonly synced?: boolean;
  on(event: string, fn: (...args: never[]) => void): unknown;
  off(event: string, fn: (...args: never[]) => void): unknown;
}

export function useCollabSaveState(provider: SaveStateProvider, paused: boolean): SaveState {
  const [state, setState] = useState<SaveState>("connecting");
  /** The server refused an edit from this browser, and has not taken it since. */
  const [refused, setRefused] = useState(false);
  // A socket we paused on purpose is not out of reach: its grace never runs out into "Offline".
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const browserOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
    const settled = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    /** Not connected: say so calmly, and "Offline" only once the server has stayed out of reach. */
    const outOfReach = () => {
      if (browserOffline()) {
        setState("offline");
        return;
      }
      setState((s) => (s === "offline" ? s : "connecting"));
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        if (!pausedRef.current) setState("offline");
      }, OFFLINE_AFTER_MS);
    };

    const onStatus = ({ status }: { status: string }) => {
      if (status === "connected") {
        settled();
        setState((s) => (s === "offline" ? "saved" : s));
      } else outOfReach();
    };
    const onSynced = () => {
      settled();
      setState("saved");
    };
    const onUnsynced = ({ number }: { number: number }) =>
      setState(number > 0 ? "saving" : "saved");
    const onAuthFailed = ({ reason }: { reason?: string }) => {
      if (isTerminalAuthFailure(reason)) {
        settled();
        setState("offline");
      } else outOfReach();
    };
    /** Every incoming message: a refusal is only visible here (the provider drops it without an event). */
    const onMessage = ({ message }: { message: ReadableMessage }) => {
      if (isRefusedUpdate(message)) setRefused(true);
    };
    /** Writable again: the provider sends what the server is missing, and the server takes it. */
    const onAuthenticated = ({ scope }: { scope: string }) => {
      if (scope === "read-write") setRefused(false);
    };
    const onBrowserOffline = () => setState("offline");
    const onBrowserOnline = () => setState((s) => (s === "offline" ? "connecting" : s));

    provider.on("status", onStatus);
    provider.on("synced", onSynced);
    provider.on("unsyncedChanges", onUnsynced);
    provider.on("authenticationFailed", onAuthFailed);
    provider.on("message", onMessage);
    provider.on("authenticated", onAuthenticated);
    window.addEventListener("offline", onBrowserOffline);
    window.addEventListener("online", onBrowserOnline);
    // Already synced before this mounted; else never connected yet, which is out of reach too: the same grace.
    if (provider.synced) setState("saved");
    else outOfReach();
    return () => {
      settled();
      provider.off("status", onStatus);
      provider.off("synced", onSynced);
      provider.off("unsyncedChanges", onUnsynced);
      provider.off("authenticationFailed", onAuthFailed);
      provider.off("message", onMessage);
      provider.off("authenticated", onAuthenticated);
      window.removeEventListener("offline", onBrowserOffline);
      window.removeEventListener("online", onBrowserOnline);
    };
  }, [provider]);

  // A new provider (the document re-opened from scratch, or the changes discarded) starts with nothing refused.
  const [refusedFor, setRefusedFor] = useState(provider);
  if (refusedFor !== provider) {
    setRefusedFor(provider);
    setRefused(false);
  }

  // Refused outranks everything: the words on screen are not on the server, paused or not.
  if (refused) return "refused";
  return paused ? "saved" : state;
}
