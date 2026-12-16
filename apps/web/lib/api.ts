/**
 * API client — Sprint 7 (Clerk).
 *
 * The previous Zustand + localStorage token path is gone. `apiFetch`
 * now resolves its Bearer token from Clerk's client-side session
 * (`window.Clerk?.session?.getToken()`). Callers that used to pass
 * an explicit `token` still can — useful for server components and
 * tests — but the default path is "read from Clerk".
 *
 * On 401 we no longer invalidate a local store; Clerk manages
 * session lifecycle. Logout happens via `useClerk().signOut()` in a
 * React component or `window.Clerk.signOut()` anywhere else.
 */

import { retryAfterMsOf } from "./api-retry-after";
import { useBusyStore } from "./busy-store";
import {
  uploadTooBigLine,
  type SimpleSlidesBoxesRead,
  type SimpleSlidesFiguresRead,
} from "@simplesurface/shared";
import { UploadError, assertUploadSize, isTooBigResponse, uploadFetch } from "./upload-errors";

// Sprint 37A — exported so the image-block-node can construct
// `${API_URL}/api/images/{id}` URLs without re-reading the env var.
// Older code paths kept it module-private; nothing semantic changes
// for them.
export const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8080";

interface FetchOptions extends RequestInit {
  /**
   * Explicit Bearer token override. Normally unset — `apiFetch`
   * reaches for the active Clerk session token on every call.
   * Tests pass a fixture string; server components pass the
   * server-side Clerk auth() result.
   */
  token?: string;
}

/**
 * A function that resolves Clerk's current session token (or `null` for
 * a signed-out user). Registered by `ClerkTokenBridge`
 * (`components/shell/clerk-token-bridge.tsx`), a client component
 * mounted inside `<ClerkProvider>` that reads `useAuth()` — Clerk's own
 * React readiness signal — rather than this module polling
 * `window.Clerk` itself.
 *
 * hotfix-2026-07-24 — the previous approach polled `window.Clerk.loaded`
 * (see git history for `waitForClerkLoaded` / `ClerkClientLike`), which
 * handled "Clerk attached but session not hydrated" but missed the
 * state a TRUE cold load actually starts in: `window.Clerk` isn't
 * attached to the page AT ALL yet (clerk-js is still loading as a
 * script). `getActiveClerkToken` returned `null` instantly in that
 * state, every on-mount fetch went out with no Authorization header,
 * and the user saw a spurious "couldn't load" error with no retry ever
 * needed — Clerk was already fine by the time they clicked Retry. Every
 * test in the old regression suite pre-set `window.Clerk`, so this
 * exact state was never exercised.
 *
 * Sourcing readiness from `useAuth().isLoaded` instead of a global read
 * fixes the class of bug, not just the instance: React's context can't
 * be "not attached yet" the way a window global can — `useAuth()` is
 * either the real hook (ClerkProvider mounted, which it always is here)
 * or a build-time error, never a silent `undefined`.
 */
/** `skipCache` makes Clerk mint a new session token instead of handing back one from its cache (which may be about to expire). */
type ClerkTokenGetter = (opts?: { skipCache?: boolean }) => Promise<string | null>;

/** Bounds `getActiveClerkToken`'s wait for `ClerkTokenBridge` to register — never hang. */
const CLERK_REGISTRATION_TIMEOUT_MS = 4000;

let registeredClerkTokenGetter: ClerkTokenGetter | null = null;
let resolveClerkRegistration: (() => void) | null = null;
const clerkRegistrationSignal = new Promise<void>((resolve) => {
  resolveClerkRegistration = resolve;
});
let clerkRegistrationTimeoutReported = false;

/**
 * Called by `ClerkTokenBridge` once Clerk reports `isLoaded`, and again
 * on every `isSignedIn` / `getToken` change (sign-in, sign-out, session
 * refresh) so `apiFetch` always defers to the current session. Only the
 * FIRST call unblocks anything already waiting in `getActiveClerkToken`;
 * later calls just swap the active getter.
 */
export function registerClerkTokenGetter(getter: ClerkTokenGetter): void {
  registeredClerkTokenGetter = getter;
  resolveClerkRegistration?.();
  resolveClerkRegistration = null;
}

/**
 * Best-effort, de-duplicated telemetry for the pathological case: Clerk
 * never registered a token getter within the timeout at all (clerk-js
 * failed to load / was blocked / never initialized). NOT fired for the
 * ordinary signed-out case — that resolves via a registered `async () =>
 * null` getter, which never hits this path. See
 * `app/api/clerk-readiness-timeout/route.ts` for why this is a
 * sendBeacon POST rather than `Sentry.captureMessage` (no DSN
 * configured in this deployment — the SDK never initializes).
 */
function reportClerkRegistrationTimeout(): void {
  if (clerkRegistrationTimeoutReported) return;
  clerkRegistrationTimeoutReported = true;
  // eslint-disable-next-line no-console
  console.warn("[auth] Clerk readiness wait timed out — proceeding without a token");
  try {
    if (typeof window === "undefined") return;
    const body = JSON.stringify({ timeoutMs: CLERK_REGISTRATION_TIMEOUT_MS });
    const nav = window.navigator as Navigator & {
      sendBeacon?: (url: string, data?: BodyInit) => boolean;
    };
    if (typeof nav.sendBeacon === "function") {
      nav.sendBeacon("/api/clerk-readiness-timeout", body);
    }
  } catch {
    /* telemetry is best-effort — never let it break the caller */
  }
}

/**
 * Client-side reader for Clerk's active session token. Waits (bounded)
 * for `ClerkTokenBridge` to register a getter, then defers to it. A
 * signed-out user's registered getter resolves to `null` immediately —
 * no additional wait beyond the shared registration gate every caller
 * pays once per page load.
 *
 * Clerk's `getToken()` returns a JWT whose `sub` is the Clerk user id
 * and `org_id` is the currently-active org (if one is selected). Our
 * backend's `clerk-auth` plugin verifies it and lazy-upserts the
 * `users` row on first hit.
 *
 * Exported for callers that need the raw token without going through
 * `apiFetch` (e.g. `use-authed-image-url.ts`'s manual `fetch` +
 * `blob()` handling). hotfix-2026-07-24: this used to be duplicated
 * inline in that file with its own independent (and independently
 * cold-load-buggy) `window.Clerk` read — reuse this one instead of
 * maintaining a second copy of the same readiness logic.
 */
export async function getActiveClerkToken(opts: { fresh?: boolean } = {}): Promise<string | null> {
  if (typeof window === "undefined") return null;

  if (!registeredClerkTokenGetter) {
    const timedOut = await Promise.race([
      clerkRegistrationSignal.then(() => false),
      new Promise<boolean>((resolve) =>
        setTimeout(() => resolve(true), CLERK_REGISTRATION_TIMEOUT_MS)
      ),
    ]);
    if (timedOut) {
      reportClerkRegistrationTimeout();
      return null;
    }
  }

  if (!registeredClerkTokenGetter) return null; // unreachable in practice — defensive only
  return readClerkToken(registeredClerkTokenGetter, opts.fresh === true);
}

/**
 * Asks Clerk for the token. `fresh` skips Clerk's cache (a token the server just refused). A getter that throws (a
 * background tab's refresh failing for a moment) is asked once more with the cache skipped before the answer is "no
 * token": a long bench run read that as a signed-out user ("signed_out") although the session was fine.
 */
async function readClerkToken(getter: ClerkTokenGetter, fresh: boolean): Promise<string | null> {
  try {
    return await (fresh ? getter({ skipCache: true }) : getter());
  } catch {
    if (fresh) return null;
    try {
      return await getter({ skipCache: true });
    } catch {
      return null;
    }
  }
}

/**
 * How long a request that went out without a token (Clerk was not ready within
 * CLERK_REGISTRATION_TIMEOUT_MS) and came back 401 waits for Clerk before its
 * one retry. Staging smoke, 22 Oct: a slow or background tab sent token-less
 * requests on every load, and their 401s reached the screen. Mutable for tests.
 */
export const LATE_CLERK_WAIT = { ms: 30_000 };

/**
 * The token for a retry after a token-less 401: waits (bounded) for Clerk to
 * register, then asks it. Null when Clerk never arrives or the user is signed
 * out (the 401 then stands).
 */
async function lateClerkToken(signal?: AbortSignal | null): Promise<string | null> {
  if (typeof window === "undefined") return null;
  if (!registeredClerkTokenGetter) {
    // Review of #910, N1: a caller that aborts (unmounts) stops the wait at once, with no timer left behind.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const arrived = await Promise.race([
      clerkRegistrationSignal.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), LATE_CLERK_WAIT.ms);
      }),
      new Promise<boolean>((resolve) => {
        if (!signal) return;
        if (signal.aborted) return resolve(false);
        onAbort = () => resolve(false);
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]).finally(() => {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    });
    if (!arrived || signal?.aborted) return null;
  }
  if (!registeredClerkTokenGetter) return null;
  return readClerkToken(registeredClerkTokenGetter, false);
}

/**
 * Sprint 19 PR 3 — impersonation token storage.
 *
 * The admin's active impersonation token (if any) is held in
 * sessionStorage so it survives reloads inside the same tab without
 * outliving the browser session. Anything that reads / writes the
 * token goes through these helpers so the storage key stays in one
 * place.
 *
 * Stripped automatically for `/admin/impersonate/*` calls so the
 * frontend never accidentally locks an admin into an impersonated
 * shell — the auth plugin has a matching server-side whitelist
 * for belt-and-braces, but the frontend strip removes the round
 * trip.
 */
const IMPERSONATE_TOKEN_KEY = "ss:admin:impersonate-token";

export function getImpersonateToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(IMPERSONATE_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setImpersonateToken(token: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (token) {
      window.sessionStorage.setItem(IMPERSONATE_TOKEN_KEY, token);
    } else {
      window.sessionStorage.removeItem(IMPERSONATE_TOKEN_KEY);
    }
  } catch {
    // sessionStorage can throw in incognito with quota=0; ignore.
  }
}

function isImpersonationManagementPath(path: string): boolean {
  const trimmed = path.split("?", 1)[0];
  return trimmed === "/admin/impersonate" || trimmed.startsWith("/admin/impersonate/");
}

/** The request never got an answer — the browser could not reach the API. */
export class ApiUnreachableError extends Error {
  constructor(cause: unknown) {
    super("Couldn't reach Simplesurface. Check your connection and try again.");
    this.name = "ApiUnreachableError";
    this.cause = cause;
  }
}

export async function apiFetch<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const { token: explicitToken, headers: customHeaders, ...rest } = options;
  const token = explicitToken ?? (await getActiveClerkToken()) ?? undefined;

  const headers: Record<string, string> = {
    ...((customHeaders as Record<string, string>) || {}),
  };
  // Sprint 8: only set Content-Type when a body is present. Fastify's
  // default JSON body parser 400s on "Content-Type: application/json"
  // with an empty body — which is exactly what every DELETE path
  // would send under the previous unconditional header. Callers that
  // need a custom Content-Type still win via `customHeaders`.
  if (rest.body && !headers["Content-Type"] && !headers["content-type"]) {
    headers["Content-Type"] = "application/json";
  }

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  // Sprint 19 PR 3 — attach the impersonation token (if any), EXCEPT
  // for /admin/impersonate/* routes where the admin must always
  // appear as themselves to manage their own session.
  const impersonateToken = getImpersonateToken();
  if (impersonateToken && !headers["x-impersonate-token"] && !isImpersonationManagementPath(path)) {
    headers["x-impersonate-token"] = impersonateToken;
  }

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      headers,
      ...rest,
    });
    // Sent without a token because Clerk was not ready yet, and refused for it: wait for Clerk, then retry ONCE with
    // the token, so that first 401 never reaches the screen (staging smoke, 22 Oct). The server refused the request
    // before doing anything, so repeating it is safe. A signed-out user (no token to get) keeps the 401.
    if (res.status === 401 && !token) {
      const late = await lateClerkToken(rest.signal);
      if (late) {
        res = await fetch(`${API_URL}${path}`, {
          headers: { ...headers, Authorization: `Bearer ${late}` },
          ...rest,
        });
      }
    }
    // Sent with a token and refused for it (401: the session token expired between Clerk's cache and the server, as
    // on a long bench run in one tab): ask Clerk for a new one and retry ONCE. Only when the new token differs from
    // the one refused, and never for a token the caller supplied. The request was refused before anything ran.
    if (res.status === 401 && token && !explicitToken) {
      const renewed = await getActiveClerkToken({ fresh: true });
      if (renewed && renewed !== token) {
        res = await fetch(`${API_URL}${path}`, {
          headers: { ...headers, Authorization: `Bearer ${renewed}` },
          ...rest,
        });
      }
    }
  } catch (err) {
    // S4 (D21) — the browser could not complete the request at all
    // (connection dropped, offline, DNS). `fetch` reports that as a
    // TypeError whose message is the browser's own ("Failed to fetch"),
    // and every caller toasts `err.message`, so the analyst was shown
    // that raw string. Say what happened instead. Not retried here: the
    // request may have reached the API before the connection died, and
    // repeating a POST could create the thing twice. Aborts pass
    // through untouched — callers cancel on purpose.
    if (err instanceof TypeError) throw new ApiUnreachableError(err);
    throw err;
  }

  if (!res.ok) {
    // Defensive shape-coercion. The API's error responses have
    // historically been a mix of:
    //   - { error: "stable_key" }
    //   - { error: "stable_key", message: "user-facing copy" }
    //   - { error: "stable_key", details: <Zod flatten() object> }
    //   - { error: <Zod flatten() object> }    ← the bug shape that
    //                                            surfaced as
    //                                            "[object Object]"
    //                                            in toasts because
    //                                            `new Error(object)`
    //                                            stringifies via
    //                                            `String(object)`.
    //
    // Rules below, in order:
    //   1. If body.error is a string, use it as the base message.
    //   2. If body.details exists, console.error it so dev tools
    //      shows the full Zod tree.
    //   3. If body.details has a `fieldErrors`, pull the first
    //      field's first message and append it to the toast so the
    //      analyst sees something actionable instead of just
    //      "invalid_request".
    //   4. If body.error is an object (the legacy bug shape),
    //      console.error it and fall back to "HTTP <status>".
    const body = await res.json().catch(() => ({}) as Record<string, unknown>);
    const rawError = (body as { error?: unknown }).error;
    const details = (body as { details?: unknown }).details;

    if (details !== undefined) {
      // Surface the full server response to dev tools for diagnosis.
      // eslint-disable-next-line no-console
      console.error("apiFetch error details", { path, status: res.status, body });
    }

    let message: string;
    if (typeof rawError === "string") {
      message = rawError;
      // Append the first field error if present — turns
      // "invalid_request" into "invalid_request: name — String must
      // contain at least 1 character(s)".
      const fieldErrors = (details as { fieldErrors?: Record<string, string[]> } | undefined)
        ?.fieldErrors;
      if (fieldErrors) {
        const firstField = Object.keys(fieldErrors)[0];
        const firstMsg = firstField ? fieldErrors[firstField]?.[0] : undefined;
        if (firstField && firstMsg) {
          message = `${message}: ${firstField} — ${firstMsg}`;
        }
      }
    } else if (rawError !== undefined && rawError !== null) {
      // Legacy bug shape: { error: <object> }. Don't stringify it (that
      // becomes "[object Object]" in a toast) and don't log it: the log
      // line fired on every bench load and every docked-chat send. The
      // HTTP status is the message; a validation tree belongs in `details`.
      message = `HTTP ${res.status}`;
    } else {
      message = `HTTP ${res.status}`;
    }
    // Attach the HTTP status to the thrown error (additive — existing
    // callers read `.message` and are unaffected). Lets callers branch
    // on status without re-parsing the message string, e.g. the landing
    // edit-gate distinguishing 403 (not a platform admin) from a 5xx.
    const err = new Error(message) as Error & {
      status: number;
      body?: unknown;
      retryAfterMs?: number;
    };
    err.status = res.status;
    // The parsed body too (additive), for callers that show the server's own `message` (release #73 file jobs).
    err.body = body;
    // A 429 says how long to wait (additive): pollers wait that long instead of failing.
    if (res.status === 429) {
      const ms = retryAfterMsOf(res.headers.get("Retry-After"), body);
      if (ms !== null) err.retryAfterMs = ms;
      // Asked too often (not a daily cap or a run limit): the shell's one busy line, and the retrying reads, wait.
      if (rawError === "rate_limited") useBusyStore.getState().markBusy(ms);
    }
    throw err;
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return res.json();
}

/**
 * Sprint 12.5h — file/document API helpers.
 *
 * Pre-12.5h these were keyed by `fileId` and hit `/workspaces/:w/
 * files/:f/...`. After the unification migration the canonical
 * shape is `/workspaces/:w/documents/:d/...` keyed by document id.
 *
 * Two compat helpers (apiDownloadFile, apiGetFileSignedUrl) are
 * retained for callers that still receive a `fileId` from Moe
 * (read_pdf returns `file_id`). They hit the documents-route
 * compat shim under /files/:fileId/* — slated for retirement
 * once the inline citation system fully threads docId through.
 */

/** Document row as returned by GET /workspaces/:w/documents. */
export interface DocumentApiShape {
  id: string;
  workspaceId: string;
  title: string;
  format: "docx" | "pptx" | "xlsx" | "pdf" | "image" | "other" | "simpledoc" | "simpleslides";
  mimeType: string;
  sizeBytes: number;
  storagePath: string | null;
  fileId: string | null;
  position: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string | null;
  /**
   * Sprint 13 (A5): timestamp of the most recent OnlyOffice
   * save-callback failure (DS status 3 / 7). Null when no recent
   * failure. The doc panel reads this on open and surfaces a
   * "Last save failed" warning when non-null and within the last
   * hour. Cleared on the next successful save.
   */
  lastSaveError?: string | null;
  /** simplesheets phase 1: an xlsx Moe built as a simplesheet (Moe can change it; each change is a version). */
  simplesheet?: boolean;
  /** A file made from a deck (Open as PPTX, 24 Nov): the deck's id; the editor shows "Made from <deck>". */
  madeFromDocumentId?: string;
}

/**
 * Download bytes for a document.
 *
 * Retries a transient empty/5xx response. The content endpoint can
 * momentarily return a 200 with a 0-byte body (or a retryable 502)
 * for a just-uploaded object whose bytes aren't readable yet — pdf.js
 * then dead-ends with "The PDF file is empty". A real upload is never
 * 0 bytes, so an empty body is always transient; re-fetch a few times
 * with short backoff before surfacing an error. The common case
 * (bytes on the first read) pays no retry cost. The API now guards
 * this server-side too (see streamDocumentBytes / readFullObjectWithRetry);
 * this is the client-side safety net so the viewer recovers seamlessly
 * instead of showing a dead-end error the user has to manually retry.
 */
/** Statuses worth asking again: the server's own passing failures. 501, 400, 403, 404… are answers. */
const RETRYABLE_DOWNLOAD_STATUS = new Set([500, 502, 503, 504]);
/** How long a document's non-retryable failure is remembered, so a remount doesn't ask again (walk H9). */
export const DOWNLOAD_FAILURE_MEMO_MS = 30_000;

type DownloadError = Error & { status?: number };
const downloadsInFlight = new Map<string, Promise<ArrayBuffer>>();
const downloadFailures = new Map<string, { error: DownloadError; at: number }>();

/** Tests only: forget shared downloads and remembered failures. */
export function forgetDocumentDownloads() {
  downloadsInFlight.clear();
  downloadFailures.clear();
}

/**
 * Walk H9 — a document whose content request was refused for good (501 `document_download_requires_gcs`, 400,
 * 403, 404…) was asked for 16 times: four tries per request and a request per mount. Now only 500/502/503/504
 * and an empty body are tried again; any other refusal fails at once, a request already in flight for the same
 * document is shared, and a refusal is remembered for DOWNLOAD_FAILURE_MEMO_MS so the viewers show their
 * error once instead of asking again.
 */
export function apiDownloadDocument(
  workspaceId: string,
  docId: string,
  token?: string
): Promise<ArrayBuffer> {
  const key = `${workspaceId}/${docId}`;
  const failed = downloadFailures.get(key);
  if (failed && Date.now() - failed.at < DOWNLOAD_FAILURE_MEMO_MS)
    return Promise.reject(failed.error);
  const pending = downloadsInFlight.get(key);
  if (pending) return pending;
  const request = downloadDocumentNow(workspaceId, docId, token)
    .catch((err: DownloadError) => {
      if (typeof err.status === "number" && !RETRYABLE_DOWNLOAD_STATUS.has(err.status))
        downloadFailures.set(key, { error: err, at: Date.now() });
      throw err;
    })
    .finally(() => downloadsInFlight.delete(key));
  downloadsInFlight.set(key, request);
  return request;
}

/**
 * The person's own Download of a document's bytes (the chat file card): the same read, marked `?download=1` so the
 * server counts it as their export (the admin cohort's first_export_at). Never shared with an editor's load.
 */
export function apiDownloadDocumentAsFile(
  workspaceId: string,
  docId: string
): Promise<ArrayBuffer> {
  return downloadDocumentNow(workspaceId, docId, undefined, "?download=1");
}

async function downloadDocumentNow(
  workspaceId: string,
  docId: string,
  token?: string,
  query = ""
): Promise<ArrayBuffer> {
  const bearer = token ?? (await getActiveClerkToken()) ?? "";
  const url = `${API_URL}/workspaces/${workspaceId}/documents/${docId}/content${query}`;
  const maxAttempts = 4;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 200 * attempt));

    const res = await fetch(url, { headers: { Authorization: `Bearer ${bearer}` } });
    const isLastAttempt = attempt === maxAttempts - 1;

    if (!res.ok) {
      // 500/502/503/504 are passing — retry. Anything else (400, 403, 404, 501…) is an answer — surface it now.
      if (RETRYABLE_DOWNLOAD_STATUS.has(res.status) && !isLastAttempt) continue;
      const body = await res.json().catch(() => ({ error: "Download failed" }));
      const error: DownloadError = new Error(body.error || `HTTP ${res.status}`);
      error.status = res.status;
      throw error;
    }

    const buffer = await res.arrayBuffer();
    if (buffer.byteLength === 0 && !isLastAttempt) continue; // transient empty body
    return buffer;
  }

  // Unreachable: the loop either returns a buffer or throws above.
  throw new Error("Download failed");
}

/**
 * Relay the editor's "Save Copy as…" through our API.
 *
 * OnlyOffice's `onRequestSaveAs` event hands the client a URL to a file
 * Document Server just generated. We do NOT fetch that URL from the
 * browser: DS's own bytes skip the pptx master/theme repair that makes
 * a deck openable in Microsoft PowerPoint (and the URL points at the DS
 * host, which the browser has no business talking to directly). The API
 * fetches it, normalises it, and returns the corrected bytes.
 *
 * Returns the blob plus the filename the API chose, ready to hand to a
 * browser save.
 */
export async function apiSaveCopyAs(
  workspaceId: string,
  docId: string,
  payload: { url: string; fileType?: string; title?: string }
): Promise<{ blob: Blob; filename: string }> {
  const bearer = (await getActiveClerkToken()) ?? "";
  const res = await fetch(
    `${API_URL}/workspaces/${workspaceId}/documents/${docId}/onlyoffice-saveas`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: "Save copy failed" }));
    throw new Error(error.error || `HTTP ${res.status}`);
  }

  // Prefer the server's filename; fall back to the DS-reported title.
  const disposition = res.headers.get("content-disposition") ?? "";
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match?.[1]
    ? decodeURIComponent(match[1])
    : payload.title || `document.${payload.fileType || "bin"}`;

  return { blob: await res.blob(), filename };
}

// Sprint 13 (C3): apiDownloadFile retired. Pre-13 it hit the
// documents route's /files/:fileId/content compat shim for Moe
// tool flows that surfaced a file_id in their output. The shim
// itself retired in C3 too — every caller now uses
// apiDownloadDocument with a documents row id.

export interface ExtractedTable {
  columns: Array<{ id: string; name: string; type: string }>;
  rows: Array<{ id: string; cells: Record<string, string> }>;
  pageNumber: number;
}

/* ── Sprint 15 — extract-region (PDF box-select) ──────────────── */

import type {
  ExtractRegionRequest,
  ExtractRegionResponse,
  SimpleDocVersion,
} from "@simplesurface/shared";

/**
 * Sprint 15 — Call the extract-region endpoint with a (page, bbox,
 * kind) selection. Returns either a structured table or an image
 * with signed URL.
 *
 * The bbox in the request is in PDF point space (top-left origin);
 * the response's bboxNormalized is in [0, 1] (top-left). Both are
 * documented in `packages/shared/src/validation/pdf-extraction.ts`.
 *
 * Errors:
 *   - 400 invalid_request: Zod validation failed (caller passed bad
 *     bbox or unknown kind).
 *   - 404 document_not_found: stale doc id.
 *   - 429 extraction_rate_limit_exceeded: per-workspace per-hour
 *     ceiling hit. The preview UI should surface this as
 *     "Extraction limit reached — try again at the top of the hour".
 *   - 501 documentai_not_configured: env vars missing in the
 *     deployed API. Production-deploy issue, not user-fixable.
 *   - 502 documentai_call_failed: Document AI service error.
 */
export async function apiExtractRegion(
  workspaceId: string,
  docId: string,
  body: ExtractRegionRequest,
  token?: string
): Promise<ExtractRegionResponse> {
  const bearer = token ?? (await getActiveClerkToken()) ?? "";
  const res = await fetch(
    `${API_URL}/workspaces/${workspaceId}/documents/${docId}/extract-region`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify(body),
    }
  );

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: "extract_region_failed" }));
    const err = new Error(errBody.error || `HTTP ${res.status}`) as Error & {
      status: number;
      details?: unknown;
    };
    err.status = res.status;
    if (errBody.details) err.details = errBody.details;
    throw err;
  }

  return (await res.json()) as ExtractRegionResponse;
}

export async function apiExtractTables(
  workspaceId: string,
  docId: string,
  token?: string
): Promise<{ fileName: string; tables: ExtractedTable[]; tableCount: number }> {
  const bearer = token ?? (await getActiveClerkToken()) ?? "";
  const res = await fetch(
    `${API_URL}/workspaces/${workspaceId}/documents/${docId}/extract-tables`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bearer}`,
      },
    }
  );

  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: "Table extraction failed" }));
    throw new Error(error.error || `HTTP ${res.status}`);
  }

  return res.json();
}

/**
 * Fetch a GCS V4 signed URL for an image document so <img> tags in
 * the doc editor can render without re-routing through our
 * Bearer-authenticated /content endpoint. Server returns a URL
 * that is good for ~7 days.
 */
export async function apiGetDocumentSignedUrl(
  workspaceId: string,
  docId: string,
  token?: string
): Promise<{ url: string; expiresAt: string }> {
  const bearer = token ?? (await getActiveClerkToken()) ?? "";
  const res = await fetch(`${API_URL}/workspaces/${workspaceId}/documents/${docId}/signed-url`, {
    headers: { Authorization: `Bearer ${bearer}` },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: "Signed URL fetch failed" }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

// Sprint 13 (C3): apiGetFileSignedUrl retired alongside the
// /files/:fileId/signed-url shim. Every consumer migrated to
// apiGetDocumentSignedUrl(workspaceId, docId).

/**
 * Upload a file as a new document (Sprint 12.5h: was POST /files,
 * now POST /documents/upload — every uploaded artifact creates a
 * documents row whose `format` is derived from the MIME type).
 */
export async function apiUploadFile(
  workspaceId: string,
  file: File,
  token?: string
): Promise<DocumentApiShape> {
  // Over the limit: never sent (Cloud Run refuses a request over 32 MiB, and the browser then sees only "Failed to fetch").
  assertUploadSize(file);
  const bearer = token ?? (await getActiveClerkToken()) ?? "";
  const formData = new FormData();
  formData.append("file", file);

  const res = await uploadFetch(
    `${API_URL}/workspaces/${workspaceId}/documents/upload`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${bearer}` },
      body: formData,
    },
    file.name
  );

  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: "Upload failed" }));
    if (isTooBigResponse(res.status, error))
      throw new UploadError("too_big", uploadTooBigLine(file.name, file.size));
    throw new Error(error.error || `HTTP ${res.status}`);
  }

  return res.json();
}

/**
 * Sprint 3 (Work Item A) — thrown by {@link apiCreateDocumentFromUrl}
 * on any failure. Carries the server's stable error `code` (e.g.
 * `not_a_pdf`, `ssrf_blocked`, `file_exceeds_upload_limit`,
 * `pdf_fetch_rate_limit_exceeded`) so the caller can show a specific,
 * honest toast per failure kind instead of a generic message — no
 * failure path is allowed to look like every other one.
 */
export class PdfFromUrlError extends Error {
  readonly code: string;
  readonly actualContentType?: string;
  constructor(code: string, message: string, actualContentType?: string) {
    super(message);
    this.name = "PdfFromUrlError";
    this.code = code;
    this.actualContentType = actualContentType;
  }
}

/**
 * Sprint 3 (Work Item A) — fetch a PDF URL server-side and store it as
 * a new workspace document. Backs the "click a PDF link" intercept
 * (see lib/pdf-link-intercept.ts): the server does the SSRF-guarded
 * fetch + content-type validation, so the client never touches the
 * remote URL directly.
 */
export async function apiCreateDocumentFromUrl(
  workspaceId: string,
  url: string,
  token?: string
): Promise<DocumentApiShape> {
  const bearer = token ?? (await getActiveClerkToken()) ?? "";

  const res = await fetch(`${API_URL}/workspaces/${workspaceId}/documents/from-url`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${bearer}`,
    },
    body: JSON.stringify({ url }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: "fetch_failed" }));
    const code = typeof body.error === "string" ? body.error : "fetch_failed";
    const message = typeof body.message === "string" ? body.message : `HTTP ${res.status}`;
    throw new PdfFromUrlError(code, message, body.actualContentType);
  }

  return res.json();
}

/**
 * Replace the bytes of an existing document in-place. The
 * storagePath, fileId, mimeType stay the same; only the body +
 * sizeBytes + updatedAt change server-side. Used by the OnlyOffice
 * autosave loop.
 */
export async function apiReplaceDocumentContent(
  workspaceId: string,
  docId: string,
  body: Blob,
  fileName: string,
  token?: string
): Promise<{ ok: true; docId: string; sizeBytes: number; savedAt: string }> {
  const file = body instanceof File ? body : new File([body], fileName, { type: body.type });
  assertUploadSize(file);
  const bearer = token ?? (await getActiveClerkToken()) ?? "";
  const formData = new FormData();
  formData.append("file", file);

  const res = await uploadFetch(
    `${API_URL}/workspaces/${workspaceId}/documents/${docId}/content`,
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${bearer}` },
      body: formData,
    },
    file.name,
    "save"
  );

  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: "Save failed" }));
    if (isTooBigResponse(res.status, error))
      throw new UploadError("too_big", uploadTooBigLine(file.name, file.size));
    throw new Error(error.error || `HTTP ${res.status}`);
  }

  return res.json();
}

// Sprint 13 (C2): apiReplaceFileBody alias retired. Every caller
// migrated to apiReplaceDocumentContent during 12.5h; the alias
// was kept for one release as defense-in-depth. Removed here as
// part of the C2 naming-cleanup pass.

/**
 * Sprint 37A — image-as-canvas-primitive upload.
 *
 * POSTs the file to /workspaces/:wsid/images/upload and returns
 * the row metadata the canvas-area handler needs to spawn an
 * `image` block (imageId, gcsPath, dimensions). Distinct from
 * apiUploadFile because images aren't documents — they're canvas
 * primitives. See `images` Drizzle table in apps/api/src/db/schema.ts.
 */
export interface ImageUploadResponse {
  imageId: string;
  gcsPath: string;
  mimeType: string;
  sizeBytes: number;
  widthPx: number;
  heightPx: number;
}

export async function apiUploadImage(
  workspaceId: string,
  file: File,
  token?: string
): Promise<ImageUploadResponse> {
  assertUploadSize(file);
  const bearer = token ?? (await getActiveClerkToken()) ?? "";
  const formData = new FormData();
  formData.append("file", file);

  const res = await uploadFetch(
    `${API_URL}/workspaces/${workspaceId}/images/upload`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${bearer}` },
      body: formData,
    },
    file.name
  );

  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: "Image upload failed" }));
    throw new Error(error.error || `HTTP ${res.status}`);
  }

  return res.json();
}

/* ── Doc-reader (PR C, sprinter brief: doc-reader §3) ──────────── */

/** Fetch a single document's metadata (title/format/workspaceId/version). */
export async function apiGetDocument(docId: string, token?: string): Promise<DocumentApiShape> {
  return apiFetch<DocumentApiShape>(`/documents/${docId}`, { token });
}

/* ── simple.docs — agent read ──────────────────── */

export interface SimpleDocContent {
  /** The document as Markdown. */
  markdown: string;
  /** The document as ProseMirror JSON (the canonical shape). */
  json: unknown;
  /** Monotonic version — pass as `baseVersion` to the edit call for
   *  optimistic concurrency. */
  version: number;
  wordCount: number;
}

/** GET /documents/:id/simpledoc — read a simple.doc's content. */
export async function apiGetSimpleDoc(
  documentId: string,
  token?: string
): Promise<SimpleDocContent> {
  return apiFetch<SimpleDocContent>(`/documents/${documentId}/simpledoc`, { token });
}

/* ── simple.docs — the version list (one is saved before every write by Moe, undo and restore) ── */

/** GET /documents/:id/simpledoc/versions — newest first, at most 50. */
export async function apiListSimpleDocVersions(
  documentId: string,
  token?: string
): Promise<SimpleDocVersion[]> {
  return apiFetch<SimpleDocVersion[]>(`/documents/${documentId}/simpledoc/versions`, { token });
}

/** POST /documents/:id/simpledoc/versions/:vid/restore — snapshots the current state ("Before restore") first. */
export async function apiRestoreSimpleDocVersion(
  documentId: string,
  versionId: string,
  token?: string
): Promise<{ versionId: string; version: number }> {
  return apiFetch<{ versionId: string; version: number }>(
    `/documents/${documentId}/simpledoc/versions/${versionId}/restore`,
    { method: "POST", token }
  );
}

export interface ShareResponse {
  id: string;
  documentId: string;
  publishedVersion: number;
  renditionAvailable: boolean;
  renditionBytes: number;
  allowOriginalDownload: boolean;
  revoked: boolean;
  /** Reader-polish brief §2.1 — separate from `revoked`: automatic, reversible via `apiReactivateShare`. */
  expired: boolean;
  viewCount: number;
  downloadCount: number;
  onwardShareCount: number;
  copyClickCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Owner-only. Creates a new share link for the document; the plaintext token is returned exactly once. */
export async function apiCreateShare(
  docId: string,
  options: { allowOriginalDownload?: boolean } = {}
): Promise<ShareResponse & { token: string }> {
  return apiFetch(`/documents/${docId}/share`, {
    method: "POST",
    body: JSON.stringify(options),
  });
}

/** Owner-only. Lists this document's share links — no token/hash, safe to render. */
export async function apiListShares(docId: string): Promise<{ shares: ShareResponse[] }> {
  return apiFetch(`/documents/${docId}/shares`);
}

/** Owner-only. Revokes a share link — permanently kills the URL. */
export async function apiRevokeShare(docId: string, shareId: string): Promise<void> {
  return apiFetch(`/documents/${docId}/shares/${shareId}`, { method: "DELETE" });
}

/** Owner-only. Clears an expired share's `expiredAt` — the recipient's existing URL works again. 404s if the share is revoked (reader-polish brief §2.6). */
export async function apiReactivateShare(docId: string, shareId: string): Promise<void> {
  return apiFetch(`/documents/${docId}/shares/${shareId}/reactivate`, { method: "POST" });
}

/* ── Doc-reader share surface (PR D, sprinter brief §4) ────────── */

export interface PublicShareMeta {
  title: string;
  format: DocumentApiShape["format"];
  allowOriginalDownload: boolean;
  renditionAvailable: boolean;
  revoked: boolean;
}

/** No-auth. Resolves a share token to its public metadata (§4.2). 404/revoked both throw with status 404; an expired share throws with status 410 (reader-polish brief §2.5) — callers must distinguish the two. */
export async function apiGetPublicShare(token: string): Promise<PublicShareMeta> {
  const res = await fetch(`${API_URL}/public/shares/${encodeURIComponent(token)}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: "share_not_found" }));
    const err = new Error(body.error || `HTTP ${res.status}`) as Error & { status: number };
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export interface PublicSimpleDoc {
  title: string;
  /** The simpledoc's content (ProseMirror JSON), as it is now. */
  json: Record<string, unknown>;
}

/** No-auth. A shared simpledoc's live content. Throws with `status` like `apiGetPublicShare`; a dropped connection throws a TypeError. */
export async function apiGetPublicSimpleDoc(token: string): Promise<PublicSimpleDoc> {
  const res = await fetch(`${API_URL}/public/shares/${encodeURIComponent(token)}/simpledoc`, {
    cache: "no-store",
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: "share_not_found" }));
    const err = new Error(body.error || `HTTP ${res.status}`) as Error & { status: number };
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export interface PublicDeck {
  title: string;
  /** The deck's stylesheet: one for every page. */
  css: string;
  /** Every page, in order: the server's HTML, shown only inside a sandboxed frame (components/simpleslides/slide-frame). */
  slides: { id: string; html: string }[];
}

/** No-auth. A shared deck's figures, with the passage each comes from (3.5.14); null when they can't be read. */
export async function apiGetPublicDeckFigures(
  token: string
): Promise<SimpleSlidesFiguresRead | null> {
  const res = await fetch(
    `${API_URL}/public/shares/${encodeURIComponent(token)}/simpleslides/figures`,
    { cache: "no-store" }
  ).catch(() => null);
  return res?.ok ? ((await res.json().catch(() => null)) as SimpleSlidesFiguresRead | null) : null;
}

/** No-auth. Where a shared deck's page draws its figures; null when it can't be measured now. */
export async function apiGetPublicSlideBoxes(
  token: string,
  slide: string
): Promise<SimpleSlidesBoxesRead | null> {
  const res = await fetch(
    `${API_URL}/public/shares/${encodeURIComponent(token)}/simpleslides/boxes?slide=${encodeURIComponent(slide)}`,
    { cache: "no-store" }
  ).catch(() => null);
  return res?.ok ? ((await res.json().catch(() => null)) as SimpleSlidesBoxesRead | null) : null;
}

/** No-auth. A shared deck's pages as stored now. Throws with `status` like `apiGetPublicShare`. */
export async function apiGetPublicDeck(token: string): Promise<PublicDeck> {
  const res = await fetch(`${API_URL}/public/shares/${encodeURIComponent(token)}/simpleslides`, {
    cache: "no-store",
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: "share_not_found" }));
    const err = new Error(body.error || `HTTP ${res.status}`) as Error & { status: number };
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/** No-auth, fire-and-forget. The caller doesn't await this meaningfully. */
export async function apiPostShareCounter(
  token: string,
  kind: "onward" | "copy-click"
): Promise<void> {
  await fetch(`${API_URL}/public/shares/${encodeURIComponent(token)}/${kind}`, { method: "POST" });
}

export interface ViewerContext {
  relationship: "owner" | "already_copied" | "stranger";
  workspaceId?: string;
}

/** Authenticated. Resolves the caller's relationship to a share for CTA routing (§4.3). */
export async function apiGetViewerContext(
  token: string,
  authToken?: string
): Promise<ViewerContext> {
  return apiFetch(`/shares/${encodeURIComponent(token)}/viewer-context`, { token: authToken });
}

export interface CopyShareResponse {
  workspaceId: string;
  documentId: string;
}

/** Authenticated — the one route in the share family requiring a session (§4.4). */
export async function apiCopyShare(token: string, authToken?: string): Promise<CopyShareResponse> {
  return apiFetch(`/public/shares/${encodeURIComponent(token)}/copy`, {
    method: "POST",
    token: authToken,
  });
}
