/**
 * Humanize raw Moe / skill error strings for the analyst.
 *
 * Moe UX audit: failed runs surfaced raw machine errors in chat — e.g.
 * "firecrawl_timeout: search … exceeded 30000ms" — which mean nothing to a
 * non-technical analyst and read as the product breaking. This maps the
 * known error markers to plain, actionable English, and falls back to a calm
 * generic message (never the raw code/stack) for anything unrecognized.
 *
 * Pure, dependency-free, and string-only so it's trivially unit-tested and
 * usable from any error-rendering surface (chat error block, OnlyOffice
 * failure card, …).
 */

import { isOrgChatLine, orgRefusalLink, payLineOf } from "./org-billing-copy";
import { formatDollars } from "./money-format";

/** The chat's marker for a run stopped before its request went out (point 67): nothing was asked. */
export const MOE_NOT_STARTED = "not_started";

/** The chat's marker for a run the API refused because the sign-in lapsed (HTTP 401). */
export const MOE_SIGNED_OUT = "signed_out";

/**
 * The causes the server names (a code on the refusal, or the run's error), each with the one line that says what
 * happened and what to do. A refusal means nothing ran; a failure means the turn started and could not finish.
 * Anything not here gets the generic words, which are only for errors nobody named.
 */
const NOT_STARTED_HEADING = "Didn't start.";
const FAILED_HEADING = "Couldn't complete.";
const KNOWN: Record<string, { heading: string; line: string; action?: string }> = {
  // The request was refused: too much in it (the server names which limit, moe-run.ts).
  "invalid_request:too_many_files": {
    heading: NOT_STARTED_HEADING,
    line: "You can attach up to 5 files to one question. Remove some and send it again.",
  },
  "invalid_request:too_many_images": {
    heading: NOT_STARTED_HEADING,
    line: "You can attach up to 5 images to one question. Remove some and send it again.",
  },
  "invalid_request:prompt_too_long": {
    heading: NOT_STARTED_HEADING,
    line: "That question is over 4,000 characters, the most Moe takes at once. Shorten it and send it again.",
  },
  "invalid_request:image_too_large": {
    heading: NOT_STARTED_HEADING,
    line: "One of the images is too large. Use a smaller one and send it again.",
  },
  "invalid_request:image_type": {
    heading: NOT_STARTED_HEADING,
    line: "Moe reads PNG, JPEG, WebP and GIF images. Use one of those and send it again.",
  },
  invalid_request: {
    heading: NOT_STARTED_HEADING,
    line: "Moe couldn't read that request. Change it a little and send it again.",
  },
  payload_too_large: {
    heading: NOT_STARTED_HEADING,
    line: "That is more than Moe can take in one go. Attach fewer or smaller files and send it again.",
  },
  chat_too_long: {
    heading: NOT_STARTED_HEADING,
    line: "This chat is too long. Start a new chat to keep going.",
  },
  // The service refused: nothing to fix on the analyst's side.
  llm_not_configured: {
    heading: NOT_STARTED_HEADING,
    line: "Moe isn't available right now. Please try again in a few minutes.",
  },
  no_models_available: {
    heading: NOT_STARTED_HEADING,
    line: "Moe isn't available right now. Please try again in a few minutes.",
  },
  model_not_available: {
    heading: NOT_STARTED_HEADING,
    line: "This chat's model is no longer available. Start a new chat to keep going.",
  },
  tier_not_allowed: {
    heading: NOT_STARTED_HEADING,
    line: "That setting isn't available on your account.",
  },
  // The chat is still answering an earlier question (one run per chat): nothing was sent.
  run_running: {
    heading: NOT_STARTED_HEADING,
    line: "Moe is still answering in this chat. Send it again when that answer is done.",
  },
  // No connection: the browser could not reach us ("Failed to fetch"), so nothing was sent (B-6).
  "failed to fetch": {
    heading: "Couldn't connect.",
    line: "Couldn't reach the server. Check your connection and try again.",
  },
  // A saved chat could not be opened (its load failed): not a reply that failed (B-6).
  chat_not_loaded: {
    heading: "Couldn't open this chat.",
    line: "This chat didn't load. Check your connection, then open it again from History.",
  },
  // Billing for the account could not be set up, so the turn was not run (the server's 503).
  billing_unavailable: {
    heading: NOT_STARTED_HEADING,
    line: "Moe couldn't set up billing for your account, so it didn't start on your question. Please try again in a few minutes.",
  },
  // The turn ran and could not finish.
  model_unavailable: {
    heading: FAILED_HEADING,
    line: "Moe's model service isn't responding right now. Please try again in a few minutes.",
  },
  run_not_saved: {
    heading: "Couldn't save the answer.",
    line: "Moe finished, but the answer wasn't saved. Send your question again.",
  },
  run_interrupted: {
    heading: FAILED_HEADING,
    line: "Moe was interrupted when our server restarted. Send your question again.",
  },
  // The turn ran past its whole-turn deadline and was stopped (the server's turn_deadline): the timeout words.
  turn_deadline: {
    heading: FAILED_HEADING,
    line: "That took too long and timed out. Please try again — it usually goes through on a second attempt.",
  },
};

/**
 * Lines the chat writes itself for a refused turn (moe-rate-limit.ts, and the server's own sentence for another
 * question still running): already plain, so they are shown as they are.
 */
const OWN_LINES =
  /^(another of your questions|\d+ of your questions|you've reached today's limit|too many requests|rate limited)/i;
/** The server's catch-all for an internal failure (routes/moe/orchestrator.ts redactInternalErrorForChat). */
const SERVER_INTERNAL = /^moe hit an internal error/i;

const knownOf = (raw: string | null | undefined) => KNOWN[(raw ?? "").trim().toLowerCase()];

/**
 * The balance gate's own refusals (our codes, or a bare 402 from our API): the balance has run out, or the free
 * window ended. Nothing to retry; the way on is Add funds (launch B-6). A provider's "402" inside a longer error is
 * the research host's account, not the analyst's, so it is not one of these.
 */
const BALANCE_OUT =
  /^(insufficient_budget|out_of_budget|insufficient_credit|402(\s+payment required)?)$/;
const isBalanceOut = (lower: string) => BALANCE_OUT.test(lower);
const isFundsNeeded = (lower: string) => lower === "trial_expired";
/** Where Add funds goes. */
const ADD_FUNDS = { href: "/settings/billing", label: "Add funds" } as const;

/** The bold first line of a failed turn: what happened, in a few words. */
export function moeErrorHeading(raw: string | null | undefined): string {
  const lower = (raw ?? "").trim().toLowerCase();
  if (lower === MOE_NOT_STARTED) return NOT_STARTED_HEADING;
  if (lower === MOE_SIGNED_OUT) return "You're signed out.";
  const known = knownOf(raw);
  if (known) return known.heading;
  // Its own heading, never "something went wrong" (launch B-6).
  if (isBalanceOut(lower) || payLineOf(raw ?? "")) return OUT_OF_FUNDS_HEADING;
  if (isFundsNeeded(lower)) return "Funds needed.";
  if (OWN_LINES.test(lower) || isOrgChatLine(lower)) return NOT_STARTED_HEADING;
  return "Couldn't complete — something went wrong";
}

/** The heading of a turn refused for an empty balance (moeErrorHeading). */
export const OUT_OF_FUNDS_HEADING = "Out of funds.";

/**
 * Under "Out of funds." when the balance is below zero (walk 11 Nov: the chip read "$0.00 left ($0.23 over)" and the
 * card never said what happens to it): one plain sentence that the amount over comes off the next funds added. Null
 * when the balance is not over (or not known).
 */
export function balanceOverLine(balanceUsd: number | null | undefined): string | null {
  if (typeof balanceUsd !== "number" || !Number.isFinite(balanceUsd) || balanceUsd >= 0)
    return null;
  const over = Math.round(-balanceUsd * 100) / 100;
  if (over <= 0) return null;
  return `The ${formatDollars(over)} over comes off the next funds you add.`;
}

/** The failed turn's button: a turn that never started is sent again, a failed one is retried. */
export function moeErrorAction(raw: string | null | undefined): string {
  const lower = (raw ?? "").trim().toLowerCase();
  if (lower === MOE_NOT_STARTED || lower === MOE_SIGNED_OUT) return "Resend";
  const known = knownOf(raw);
  if (known?.heading === NOT_STARTED_HEADING) return "Resend";
  if (OWN_LINES.test(lower) || isOrgChatLine(lower)) return "Resend";
  return "Retry";
}

/**
 * A link under the failed turn's line, when there is one thing to go and do: an admin whose company balance isn't
 * set up (or has run out) is sent to Billing (launch A-N5); a balance that has run out, or a free window that ended,
 * gets Add funds (launch B-6). Null otherwise.
 */
export function moeErrorLink(
  raw: string | null | undefined
): { href: string; label: string } | null {
  const text = (raw ?? "").trim();
  const org = orgRefusalLink(text);
  if (org) return org;
  // K6: my own balance is empty → Add funds; the workspace's is the owner's to top up (the line names them).
  const pay = payLineOf(text);
  if (pay) return pay === "me_empty" ? { ...ADD_FUNDS } : null;
  const lower = text.toLowerCase();
  return isBalanceOut(lower) || isFundsNeeded(lower) ? { ...ADD_FUNDS } : null;
}

/**
 * Whether the failed turn offers Retry (or Resend). Not when the balance has run out or funds are needed: sending
 * again cannot work, and Add funds takes its place (launch B-6).
 */
export function moeErrorRetryable(raw: string | null | undefined): boolean {
  const lower = (raw ?? "").trim().toLowerCase();
  return !isBalanceOut(lower) && !isFundsNeeded(lower) && !payLineOf(raw ?? "");
}

export function humanizeMoeError(raw: string | null | undefined): string {
  const text = (raw ?? "").trim();
  if (!text) return "Something went wrong. Please try again.";
  const lower = text.toLowerCase();

  // "Didn't start." and the Resend button say it all: no line under the heading repeating the button.
  if (lower === MOE_NOT_STARTED) return "";
  if (lower === MOE_SIGNED_OUT) return "Sign in again, then resend.";
  const known = knownOf(raw);
  if (known) return known.line;
  if (OWN_LINES.test(text) || SERVER_INTERNAL.test(text) || isOrgChatLine(text) || payLineOf(text))
    return text;

  // Billing / access: only OUR gate's own codes, or a bare 402 from our API, say the analyst's balance is the
  // problem. A provider's "402 / insufficient credits" in a longer error text is the research host's account, not
  // the analyst's, and a transient provider failure (5xx, timeout, network) is never a balance message: those fall
  // through to the "try again" lines below.
  if (lower === "trial_expired") {
    // Dollars and added funds only on screen (decision 7 Oct): adding funds clears the gate.
    return "Add funds to keep running research.";
  }
  if (isBalanceOut(lower)) {
    return "Your balance has run out. Add funds to keep going.";
  }

  // The server's own reasons (run:errored, or the run's stop reason after a reload).
  if (lower === "retry_running") {
    return "Moe is already trying this question again. The answer will appear here when it's ready.";
  }
  if (lower === "run_errored") {
    return "Moe couldn't finish that reply. Please try again.";
  }

  // MO-3: what the new research engine can't do yet.
  if (lower.includes("agents_paused")) {
    return "Custom agents are paused while Moe moves to its new research engine. Start a new chat with Moe.";
  }

  // Retrieval / transient.
  if (lower.includes("firecrawl_timeout")) {
    return "The web search took too long and timed out. Please try again — it usually goes through on a second attempt.";
  }
  if (
    /\b(timeout|timed out|etimedout|deadline exceeded)\b/.test(lower) ||
    (lower.includes("timeout") && lower.includes("exceeded"))
  ) {
    return "That took too long and timed out. Please try again — it usually goes through on a second attempt.";
  }
  if (lower.includes("rate") && lower.includes("limit")) {
    return "Moe is briefly rate-limited. Give it a moment, then try again.";
  }
  if (lower.includes("aborted") || lower.includes("cancelled") || lower.includes("canceled")) {
    return "Stopped.";
  }

  // Server / network.
  if (
    /\b5\d\d\b/.test(text) ||
    lower.includes("network") ||
    lower.includes("fetch failed") ||
    lower.includes("econn")
  ) {
    return "Something went wrong on our side. Please try again in a moment.";
  }

  // Unknown — a calm, generic message, never the raw code/stack, and never blaming the wording.
  return "Moe couldn't finish that reply. Please try again.";
}

/**
 * The line to show for a failed request outside the chat (History, toasts): the server's own `message` when it sent
 * one, else `fallback` when all we have is a code ("run_running", "thread_not_found", "HTTP 404"), else the error's
 * text. Never a raw code on screen (B-6). Callers that branch on the code still read `err.message`.
 */
export function plainError(err: unknown, fallback: string): string {
  const body = (err as { body?: { message?: unknown } } | null)?.body;
  if (body && typeof body.message === "string" && body.message.trim()) return body.message.trim();
  if (err instanceof TypeError && /fetch/i.test(err.message))
    return "Couldn't reach the server. Check your connection and try again.";
  const text = err instanceof Error ? err.message.trim() : "";
  if (!text || /^[a-z0-9_.:-]+$/.test(text) || /^HTTP \d+$/.test(text)) return fallback;
  return text;
}
