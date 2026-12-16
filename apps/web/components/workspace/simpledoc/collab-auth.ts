/**
 * D24 — which collaboration auth refusals are worth asking about again.
 *
 * `authenticationFailed` fires, the server closes the socket, and the
 * Hocuspocus provider reconnects on a timer. For a refusal the server
 * can only repeat, that is an endless loop: production logs of
 * 2026-09-19 show 315 refused connections from one analyst in 28
 * minutes, six simple.docs, each starting ~25 s after that document was
 * deleted and ending only when the browser tab closed.
 *
 * The client is deliberately not told WHICH refusal it was — deleted,
 * missing or not a member all arrive as one reason (see
 * `apps/api/src/lib/simpledoc/hocuspocus.ts`). It only needs to know
 * that asking again is pointless.
 */

/**
 * Refusals the server will keep giving: only the one it says outright.
 *
 * Seen on local staging 09-19 against an API that did not yet send
 * reasons: a brand-new document was refused for the per-user connection
 * cap, the provider filled in its own fallback ("permission-denied"),
 * and treating that fallback as terminal told the analyst their new
 * document "is no longer available". A missing reason means we do not
 * know why — so we keep asking, as before. "unauthorized" stays
 * retryable too: it covers an expired token, and the next attempt
 * fetches a fresh one.
 */
const TERMINAL_AUTH_REASONS: ReadonlySet<string> = new Set(["forbidden"]);

/**
 * True when reconnecting could only be refused again.
 *
 * `too_many_connections` is deliberately absent: that clears the moment
 * another editor gives its slot back, so retrying is right. So is a
 * local token failure, which the provider reports as "Failed to get
 * token during sendToken(): …" — the next attempt may well get one.
 */
export function isTerminalAuthFailure(reason: unknown): boolean {
  return typeof reason === "string" && TERMINAL_AUTH_REASONS.has(reason);
}
