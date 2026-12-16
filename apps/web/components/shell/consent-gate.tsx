"use client";

/**
 * Consent before first use (review M4, launch blocker 3). Mounted in the
 * signed-in app shell. Asks the API whether this account has a stored
 * consent to the Terms and Privacy Policy (GET /user/account/consent; the
 * API re-reads Clerk's sign-up tick box first). If not, it covers the app
 * with the consent step until the box is ticked, and records it
 * (POST /user/account/consent/accept).
 *
 * Fails open by design: if the check itself fails, or the API reports a
 * Clerk outage (`degraded`), nothing is shown and the next app load asks
 * again. A Clerk or API hiccup must never lock anyone out.
 *
 * The app is never usable before the answer (local walk, 21 Oct): the gate
 * wraps the app and keeps it `inert` (visible, but no clicks, typing or
 * focus) until the check resolves, so nothing can be sent in the moment
 * before the step covers it. The check is bounded: if the server takes longer
 * than CHECK_TIMEOUT_MS the app opens (fail open, as above). When the step
 * opens, keyboard focus moves to its tick box.
 *
 * A missing or expired sign-in token is never an answer (local walk, 22 Oct):
 * the check only goes out once Clerk has loaded a session, and a 401 (our own
 * token wait timed out, or the token lapsed) keeps the app locked and asks
 * again with a bounded backoff, and again whenever Clerk's session changes.
 * Failing open is only for a slow or failing server.
 */
import { createContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useAuth } from "@clerk/nextjs";
import { apiFetch, getActiveClerkToken } from "@/lib/api";

interface ConsentStatus {
  accepted: boolean;
  degraded?: boolean;
  /** The person agreed to an older edition: the step says the agreement has changed (LEG1). */
  updated?: boolean;
}

// TODO(copy): Joshua's wording for the consent step.
export const CONSENT_TITLE = "Before you start";
export const CONSENT_BODY =
  "Please read and agree to our Terms of Service and Privacy Policy to use Simplesurface.";
/** For someone who agreed to an older edition (LEG1, 30 Oct 2026). */
export const CONSENT_UPDATED_TITLE = "Our terms have changed";
export const CONSENT_UPDATED_BODY =
  "We've updated our Terms of Service and Privacy Policy. Please read and agree to keep using Simplesurface.";

/** How long the app waits on the consent check before opening anyway (fail open). */
export const CHECK_TIMEOUT_MS = 8000;

/** Waits between re-checks after a 401: doubling from baseMs, capped at maxMs. Mutable for tests. */
export const CONSENT_RETRY = { baseMs: 1000, maxMs: 15_000 };

/**
 * Sign-in never arrived (review of #910, SF-1): after this long without a usable Clerk token (clerk-js blocked, an
 * outage, offline), the locked screen says so, with a Retry that reloads. The app stays locked: a missing token is
 * never consent.
 */
export const SIGN_IN_STALL_MS = 15_000;

// TODO(copy): Joshua's wording.
export const SIGN_IN_STALLED_LINE =
  "We couldn't load sign-in. Check your connection and try again.";

/** Reloads the page; replaceable in tests. */
export const CONSENT_RELOAD = { reload: () => window.location.reload() };

type Phase = "checking" | "needed" | "clear";

/** A refusal for our own sign-in (no token yet, or an expired one): not an answer about consent. */
function isAuthRefusal(err: unknown): boolean {
  return (err as { status?: unknown } | null)?.status === 401;
}

/**
 * True once the consent check is clear (agreed, or the check failed open). The app renders under the gate while it
 * checks, so a page that acts on load (the invite link's join) waits for this. Outside a gate: true.
 */
export const ConsentClearContext = createContext(true);

export function ConsentGate({ children }: { children?: ReactNode }) {
  const [phase, setPhase] = useState<Phase>("checking");
  const [ticked, setTicked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updated, setUpdated] = useState(false);
  const tickRef = useRef<HTMLInputElement>(null);
  const { isLoaded, isSignedIn, sessionId } = useAuth();
  const [attempt, setAttempt] = useState(0);
  // Sign-in never arrived: no token within SIGN_IN_STALL_MS of the gate opening (SF-1).
  const gotToken = useRef(false);
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!gotToken.current) setStalled(true);
    }, SIGN_IN_STALL_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    // No session yet: stay locked; this runs again when Clerk has one.
    if (!isLoaded || !isSignedIn) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // No answer yet (no token, or the token was refused): stay locked (lock again even after a slow-server
    // fail-open) and ask again shortly.
    const askAgain = () => {
      setPhase((p) => (p === "needed" ? p : "checking"));
      const delay = Math.min(CONSENT_RETRY.baseMs * 2 ** attempt, CONSENT_RETRY.maxMs);
      retry = setTimeout(() => setAttempt((a) => a + 1), delay);
    };
    void (async () => {
      // The token first. Time spent waiting for Clerk never counts towards the server-slow timer (staging smoke,
      // 22 Oct: the 8 s timer ran out while the request was still waiting for Clerk, before it was even sent).
      const token = await getActiveClerkToken();
      if (cancelled) return;
      if (!token) {
        askAgain();
        return;
      }
      gotToken.current = true;
      setStalled(false);
      // Sent, with a token: from here only a slow or failing server opens the app.
      timer = setTimeout(() => {
        if (cancelled) return;
        console.warn("[consent] check is slow; not blocking");
        setPhase((p) => (p === "checking" ? "clear" : p));
      }, CHECK_TIMEOUT_MS);
      try {
        const s = await apiFetch<ConsentStatus>("/user/account/consent", { token });
        if (!cancelled) {
          setUpdated(!s.accepted && s.updated === true);
          setPhase(s.accepted ? "clear" : "needed");
        }
      } catch (err: unknown) {
        if (cancelled) return;
        if (isAuthRefusal(err)) {
          askAgain();
          return;
        }
        // Fail open on a server error: the next load checks again.
        console.warn("[consent] check failed; not blocking", err);
        setPhase("clear");
      } finally {
        clearTimeout(timer);
      }
    })();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (retry) clearTimeout(retry);
    };
  }, [isLoaded, isSignedIn, sessionId, attempt]);

  // The step takes keyboard focus as it opens.
  useEffect(() => {
    if (phase === "needed") tickRef.current?.focus();
  }, [phase]);

  const app =
    children === undefined ? null : (
      <div
        data-testid="consent-app"
        // Visible but unusable until the check answers (and while the step is up).
        inert={phase !== "clear"}
        aria-busy={phase === "checking" ? true : undefined}
        style={{ display: "contents" }}
      >
        <ConsentClearContext.Provider value={phase === "clear"}>
          {children}
        </ConsentClearContext.Provider>
      </div>
    );

  if (phase === "checking" && stalled) {
    // Still locked, but never silently: say what is wrong and offer the one thing that helps.
    return (
      <>
        {app}
        <div
          data-testid="consent-stalled"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 10000,
            background: "rgba(20, 20, 20, 0.55)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label={SIGN_IN_STALLED_LINE}
            style={{
              width: 420,
              maxWidth: "100%",
              background: "var(--color-paper-cream)",
              border: "1px solid var(--color-block-border)",
              borderRadius: 6,
              padding: 20,
              color: "var(--color-ink-dark)",
            }}
          >
            <p style={{ margin: "0 0 14px", fontSize: 13, lineHeight: 1.5 }}>
              {SIGN_IN_STALLED_LINE}
            </p>
            <button
              type="button"
              data-testid="consent-stalled-retry"
              onClick={() => CONSENT_RELOAD.reload()}
              style={{
                padding: "8px 14px",
                background: "var(--color-ink-dark)",
                color: "var(--color-paper-white)",
                border: "none",
                borderRadius: 5,
                fontSize: 13,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Retry
            </button>
          </div>
        </div>
      </>
    );
  }

  if (phase !== "needed") return app;

  const accept = async () => {
    setSaving(true);
    setError(null);
    try {
      const s = await apiFetch<ConsentStatus>("/user/account/consent/accept", { method: "POST" });
      if (s.accepted) setPhase("clear");
      // Review N1: the API answered but did not record it: say so, never a silent no-op.
      else setError("Couldn't save that. Please try again.");
    } catch {
      setError("Couldn't save that. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {app}
      <div
        data-testid="consent-gate"
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 10000,
          background: "rgba(20, 20, 20, 0.55)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 16,
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="consent-title"
          style={{
            width: 440,
            maxWidth: "100%",
            background: "var(--color-paper-cream)",
            border: "1px solid var(--color-block-border)",
            borderRadius: 6,
            padding: 20,
            color: "var(--color-ink-dark)",
          }}
        >
          <h2 id="consent-title" style={{ margin: "0 0 8px", fontSize: 16, fontWeight: 600 }}>
            {updated ? CONSENT_UPDATED_TITLE : CONSENT_TITLE}
          </h2>
          <p style={{ margin: "0 0 14px", fontSize: 13, lineHeight: 1.5 }}>
            {updated ? CONSENT_UPDATED_BODY : CONSENT_BODY}
          </p>
          <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13 }}>
            <input
              type="checkbox"
              ref={tickRef}
              data-testid="consent-tick"
              checked={ticked}
              onChange={(e) => setTicked(e.target.checked)}
              style={{ marginTop: 3 }}
            />
            <span>
              I agree to the{" "}
              <a href="/legal/terms" target="_blank" rel="noreferrer">
                Terms of Service
              </a>{" "}
              and the{" "}
              <a href="/legal/privacy" target="_blank" rel="noreferrer">
                Privacy Policy
              </a>
              .
            </span>
          </label>
          {error ? (
            <p role="alert" style={{ margin: "10px 0 0", fontSize: 12, color: "#b04040" }}>
              {error}
            </p>
          ) : null}
          <button
            type="button"
            data-testid="consent-continue"
            disabled={!ticked || saving}
            onClick={() => void accept()}
            style={{
              marginTop: 16,
              padding: "8px 14px",
              background: "var(--color-ink-dark)",
              color: "var(--color-paper-white)",
              border: "none",
              borderRadius: 5,
              fontSize: 13,
              fontWeight: 600,
              cursor: !ticked || saving ? "not-allowed" : "pointer",
              opacity: !ticked || saving ? 0.6 : 1,
            }}
          >
            Continue
          </button>
        </div>
      </div>
    </>
  );
}
