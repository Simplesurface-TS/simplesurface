"use client";

/**
 * ImpersonationBanner — Sprint 19 (Admin role) PR 3.
 *
 * Renders a fixed top-of-shell banner when the current admin has an
 * active impersonation session. Shown ONLY for admins who are
 * actively impersonating someone — never to analysts.
 *
 * On mount, hits GET /admin/impersonate/current.
 *   - 200 with `session` → render the banner and store the token
 *     in sessionStorage so subsequent apiFetch calls attach it
 *     automatically.
 *   - 200 with `session: null` → no banner; clear any stale token.
 *   - 403 (caller isn't an admin) → no banner, swallow silently.
 *
 * The "Stop" button POSTs /admin/impersonate/stop. On success we
 * clear the in-memory + sessionStorage token and reload the page —
 * the simplest way to flush any cached impersonated state in
 * any open route.
 *
 * The countdown is purely cosmetic — the server enforces the
 * 15-minute cap via `expires_at`.
 *
 * Who asks, and when (collab S1, quiet tabs): the check used to run
 * every 30 s on every signed-in page for every user, and a non-admin's
 * 403 still counted against their request budget. Now it is asked once
 * per page, and only when it can matter: the user is a platform admin
 * (the one shared GET /admin/me answer, lib/use-is-platform-admin.ts),
 * or this tab holds an impersonation token. The token check is needed
 * because, while impersonating, every call but /admin/impersonate/* is
 * answered as the impersonated user, so /admin/me says "not an admin".
 * While a session is active, it is asked once more at its expiry time.
 */

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { apiFetch, getImpersonateToken, setImpersonateToken } from "@/lib/api";
import { fetchIsPlatformAdmin } from "@/lib/use-is-platform-admin";

interface ActiveSession {
  id: string;
  token: string;
  startedAt: string;
  expiresAt: string;
  target: { id: string; email: string; name: string };
}

interface CurrentResponse {
  session: ActiveSession | null;
}

function msUntil(expiresAtIso: string): number {
  const ms = new Date(expiresAtIso).getTime() - Date.now();
  return ms > 0 ? ms : 0;
}

function formatRemaining(ms: number): string {
  if (ms <= 0) return "expired";
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, "0")}`;
}

export function ImpersonationBanner() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [session, setSession] = useState<ActiveSession | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(0);
  const [stopping, setStopping] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await apiFetch<CurrentResponse>("/admin/impersonate/current");
      if (res.session) {
        setSession(res.session);
        setImpersonateToken(res.session.token);
        setRemainingMs(msUntil(res.session.expiresAt));
      } else {
        setSession(null);
        setImpersonateToken(null);
      }
    } catch {
      // 403 (non-admin) or transient — drop into "no banner" state
      // and clear any stale token so we don't keep attaching one.
      setSession(null);
      setImpersonateToken(null);
    }
  }, []);

  // Once per page: an admin, or a tab holding a token (see the header).
  // Everyone else never asks. This also covers a stale token left in
  // sessionStorage: the answer clears it.
  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    let live = true;
    void (async () => {
      const ask = getImpersonateToken() !== null || (await fetchIsPlatformAdmin());
      if (live && ask) await refresh();
    })();
    return () => {
      live = false;
    };
  }, [clerkLoaded, isSignedIn, refresh]);

  // Countdown tick — pure UI, server enforces the expiry.
  useEffect(() => {
    if (!session) return;
    const tick = setInterval(() => {
      const ms = msUntil(session.expiresAt);
      setRemainingMs(ms);
      if (ms <= 0) {
        // The server already considers the session dead: clear it here,
        // and ask once to confirm (the one call a session makes after
        // the mount check). The tick stops now, not at the next render.
        clearInterval(tick);
        setSession(null);
        setImpersonateToken(null);
        void refresh();
      }
    }, 1_000);
    return () => clearInterval(tick);
  }, [session, refresh]);

  const onStop = useCallback(async () => {
    if (!session || stopping) return;
    setStopping(true);
    try {
      await apiFetch("/admin/impersonate/stop", { method: "POST" });
    } catch {
      // Tolerate: even if the network call errored, we want the
      // local state cleared.
    } finally {
      setImpersonateToken(null);
      setSession(null);
      setStopping(false);
      // Reload to flush any cached impersonated reads in open
      // routes. Simpler than threading a "stopped" event through
      // every consumer.
      if (typeof window !== "undefined") {
        window.location.reload();
      }
    }
  }, [session, stopping]);

  if (!session) return null;

  return (
    <div
      role="alert"
      aria-live="polite"
      className="flex items-center justify-between gap-3 bg-amber-500 px-4 py-2 text-sm text-white"
    >
      <div className="flex items-center gap-3">
        <span className="rounded bg-white px-1.5 py-0.5 text-xs font-bold uppercase tracking-wider text-amber-700">
          Impersonating
        </span>
        <span>
          You are viewing as <strong>{session.target.email}</strong> (read-only).
        </span>
      </div>
      <div className="flex items-center gap-3">
        <span className="font-mono text-xs opacity-90">{formatRemaining(remainingMs)} left</span>
        <button
          type="button"
          disabled={stopping}
          onClick={() => void onStop()}
          className="rounded bg-amber-700 px-2 py-1 text-xs font-medium text-white hover:bg-amber-800 disabled:opacity-50"
        >
          {stopping ? "Stopping…" : "Stop"}
        </button>
      </div>
    </div>
  );
}
