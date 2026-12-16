import { toast } from "@simplesurface/ui";
import { PdfFromUrlError } from "./api";
import { useDocumentStore } from "./document-store";
import { useWorkspaceStore } from "./workspace-store";
import { useCitationFocusStore } from "./citation-focus";

/**
 * Sprint 3 (Work Item A) — click-a-PDF-link interception.
 *
 * Today, clicking a direct-PDF URL anywhere in the app opens it via a
 * plain `<a>` navigation. The shared `moeMarkdownComponents.a` override
 * already forces `target="_blank"` so this can no longer tear down the
 * SPA — but it still drops the analyst onto an external viewer instead
 * of the workspace's own PdfViewer (with its snapshot/search/citation
 * affordances), and the fetched PDF never becomes a workspace artifact
 * anyone else can find later.
 *
 * `maybeInterceptPdfLink` is the single entry point every click site
 * (markdown links, "Open original" buttons, source renderers) calls
 * instead of navigating directly. It:
 *   1. Decides — cheaply, client-side — whether the URL LOOKS like a
 *      PDF (URL-string heuristics only; no HEAD request, no
 *      content-type sniff — that's a CORS/SSRF concern that belongs
 *      server-side, see the M3-C note below).
 *   2. If not, returns `false` immediately so the caller falls back to
 *      its normal behavior (usually a new-tab open).
 *   3. If so, calls the server's fetch-and-store endpoint, shows a
 *      loading toast, and on success opens the new document in the
 *      existing PdfViewer via `useWorkspaceStore.openTab`.
 *   4. On ANY failure (SSRF-blocked, not actually a PDF, oversize,
 *      rate-limited, network error) shows a toast naming the SPECIFIC
 *      reason — never a generic "something went wrong" — and falls
 *      back to opening the original URL in a new tab so the analyst
 *      is never left stuck on a dead click.
 *
 * Sprint M3-C (Bundle B / #642 follow-up) — `looksLikePdfUrl` was
 * originally pathname-extension-only (`/\.pdf$/` against
 * `URL.pathname`), so a download proxy that carries the real filename
 * in a QUERY PARAMETER (`/download?file=report.pdf`, a common CDN /
 * CMS pattern) never even reached step 3 — it fell straight through
 * to a plain new-tab open, skipping the in-app PdfViewer entirely.
 * This is still a pure URL-string check (no network I/O): after the
 * pathname test we also scan the URL's query VALUES for the same
 * `.pdf` suffix, decoding one level (a param can itself be a nested
 * absolute URL, e.g. `?url=https%3A%2F%2Fcdn.example.com%2Fx.pdf`).
 * A false positive here is harmless by design — step 3's server-side
 * fetch (`fetchUrlAsPdf`, real Content-Type validation) rejects it
 * with the honest `not_a_pdf` toast and falls back to `openExternal`,
 * the same graceful path every other rejection reason already takes.
 *
 * What this does NOT close: a PDF served with NO textual PDF hint
 * anywhere in the URL, distinguishable only by response
 * Content-Type/Content-Disposition (e.g. `/api/assets/8f3ac1`). That
 * requires either (a) capturing content-type at crawl time so it's
 * already on the source record by click time, or (b) a NEW
 * server-side sniff round-trip before the click resolves — both are
 * real scope beyond a client-side regex broadening and are flagged in
 * the M3-C report rather than built here. A client-side HEAD/fetch
 * probe is deliberately NOT an option: most third-party hosts don't
 * expose Content-Type via CORS to a cross-origin `fetch`, so it would
 * silently fail for most real PDF hosts while still leaking the
 * user's IP/cookies to an attacker-influenced URL with none of the
 * server fetcher's SSRF guarding (DNS pinning, redirect
 * revalidation) — worse on both coverage and safety than doing
 * nothing.
 */

const PDF_EXTENSION_RE = /\.pdf$/i;

/** Does `value` look like a PDF filename/URL on its own? */
function valueLooksLikePdfFilename(value: string): boolean {
  if (PDF_EXTENSION_RE.test(value)) return true;
  // The param may itself carry a nested absolute URL (a download-proxy
  // pattern: `?url=https://cdn.example.com/report.pdf&sig=...`).
  // `URLSearchParams` already decodes the value, so this is a plain
  // `new URL()` parse — not a second decode pass.
  try {
    return PDF_EXTENSION_RE.test(new URL(value).pathname);
  } catch {
    return false;
  }
}

/**
 * Does this URL look like a direct PDF link? String-only heuristics —
 * pathname extension, or a `.pdf`-suffixed query value (see the
 * Sprint M3-C note above). Never performs network I/O.
 */
export function looksLikePdfUrl(url: string): boolean {
  try {
    const parsed = new URL(url, typeof window !== "undefined" ? window.location.href : undefined);
    if (PDF_EXTENSION_RE.test(parsed.pathname)) return true;
    for (const value of parsed.searchParams.values()) {
      if (valueLooksLikePdfFilename(value)) return true;
    }
    return false;
  } catch {
    // Not a parseable absolute/relative URL — treat as "not a PDF link"
    // rather than throwing; the caller's normal navigation handles it.
    return false;
  }
}

function openExternal(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}

/** Human-readable, honest reason per server error code — never a generic fallback message. */
function describeFailure(err: unknown): string {
  if (err instanceof PdfFromUrlError) {
    switch (err.code) {
      case "not_a_pdf":
        return err.actualContentType
          ? `That link isn't a PDF (server saw "${err.actualContentType}") — opening it directly.`
          : "That link isn't actually a PDF — opening it directly.";
      case "file_exceeds_upload_limit":
        return "That PDF is larger than the 30 MB limit — opening it directly.";
      case "ssrf_blocked":
        return "That link points somewhere Blitz can't safely fetch from — opening it directly.";
      case "egress_blocked":
        return "That link couldn't be sent for safety reasons — opening it directly.";
      case "pdf_fetch_rate_limit_exceeded":
        return "Too many PDF fetches this hour — opening it directly.";
      case "too_many_redirects":
        return "That link redirected too many times — opening it directly.";
      case "timeout":
        return "Fetching that PDF timed out — opening it directly.";
      default:
        return `Couldn't fetch that PDF (${err.message}) — opening it directly.`;
    }
  }
  const message = err instanceof Error ? err.message : String(err);
  return `Couldn't fetch that PDF (${message}) — opening it directly.`;
}

export interface MaybeInterceptPdfLinkOptions {
  /**
   * Workspace to fetch/store into. Optional — when omitted, falls back
   * to the ambient active workspace (`useWorkspaceStore.activeWorkspace`),
   * the same source `openSourceInPane` uses for click-time workspace
   * scoping. Pass explicitly from components that already have the id
   * in scope (avoids a redundant store read).
   */
  workspaceId?: string;
  /** The page a citation names: the viewer opens on it instead of page 1. */
  page?: number;
}

/**
 * Intercept a click on `url` if it looks like a direct PDF link.
 * Returns `true` if handled (the caller should call `preventDefault()`
 * and NOT navigate); `false` if the caller should fall back to its
 * normal click behavior (the URL doesn't look like a PDF).
 */
export async function maybeInterceptPdfLink(
  url: string,
  opts: MaybeInterceptPdfLinkOptions = {}
): Promise<boolean> {
  if (!looksLikePdfUrl(url)) return false;

  const workspaceId = opts.workspaceId ?? useWorkspaceStore.getState().activeWorkspace?.id;
  if (!workspaceId) {
    // No workspace in scope (shouldn't happen inside the workspace
    // shell, but fail safe rather than throw on a click handler) —
    // fall back to normal navigation rather than silently no-op'ing.
    return false;
  }

  const toastId = toast.loading("Fetching PDF…");
  try {
    const docId = await useDocumentStore.getState().createDocumentFromUrl(url);
    if (!docId) {
      // workspaceId became unset between the check above and the call
      // (store race, e.g. workspace switch mid-click) — same fallback
      // posture as any other failure: honest toast, then get the
      // analyst to the content some way.
      toast.dismiss(toastId);
      toast.error("Couldn't fetch that PDF — opening it directly.");
      openExternal(url);
      return true;
    }
    toast.dismiss(toastId);
    toast.success("PDF added to this workspace");
    if (opts.page) useCitationFocusStore.getState().requestPdfPage(docId, opts.page);
    useWorkspaceStore.getState().openTab(docId, "pdf");
    return true;
  } catch (err) {
    toast.dismiss(toastId);
    toast.error(describeFailure(err));
    openExternal(url);
    return true;
  }
}
