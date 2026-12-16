"use client";

/**
 * Sprint 39E (B2) — useAuthedImageUrl hook.
 *
 * # Why this exists
 *
 * The user-uploaded / Moe-generated image proxy
 * `GET /api/images/:imageId` is gated by `fastify.authenticate` (a
 * Bearer-token check). A native browser `<img src="...">` request
 * cannot carry a Bearer token — image elements always issue a
 * credential-less GET — so the proxy returned 401 and ImageBlockNode's
 * onError fired into the "Image preview unavailable" fallback.
 *
 * The architectural fix would be to either (a) bake a short-lived
 * signed token into the URL or (b) move auth onto same-origin
 * cookies. Both are backend / infra changes, which the Sprint 39E
 * brief specifically scopes out for this agent ("If B2 turns out
 * to be infra, STOP and report"). So we apply a fully client-side
 * fix instead:
 *
 *   1. Fetch the proxy URL via `apiFetch`-style code that puts the
 *      Bearer in an Authorization header.
 *   2. Convert the response to a Blob.
 *   3. URL.createObjectURL(blob) gives us a `blob:` URL that any
 *      `<img>` can render without auth (the browser owns the bytes
 *      now).
 *   4. Revoke the URL on unmount or imageId change so we don't leak
 *      detached blobs.
 *
 * The Sprint-15 PDF-extract path is unchanged: it returns a presigned
 * GCS URL that the `<img>` can fetch directly without auth. The hook
 * is a no-op when the source isn't an authed proxy URL (i.e. it
 * passes the URL through and the existing `<img src>` flow handles
 * it).
 *
 * hotfix-2026-07-24: this hook used to inline its own copy of
 * `getActiveClerkToken` (reading `window.Clerk` directly) "so the hook
 * stays self-contained." That copy carried the exact same cold-load
 * bug api.ts's version had — `window.Clerk` isn't attached at all on a
 * true cold load — and, being a duplicate, didn't get fixed alongside
 * it; CI caught it live when this hook's own test started failing
 * after api.ts's `window.Clerk` read was removed. Now imports the
 * shared, ClerkTokenBridge-backed `getActiveClerkToken` from api.ts
 * instead of maintaining a second copy of the same logic.
 */

import { useEffect, useState } from "react";
import { API_URL, getActiveClerkToken } from "./api";

/**
 * Detect whether a URL needs Bearer-authenticated fetch instead of
 * direct `<img src>`. Today this is exactly the `/api/images/:id`
 * proxy on our own API origin — pre-signed GCS URLs and other
 * absolute URLs go through the pass-through path.
 */
export function needsAuthedFetch(url: string): boolean {
  return url.startsWith(`${API_URL}/api/images/`);
}

/**
 * Fetch an authed image with the signed-in user's Bearer token and return a `blob:` URL for it. The caller owns the
 * URL and must revoke it. Shared by this hook (canvas image blocks) and the simple.doc image view.
 */
export async function fetchAuthedImageUrl(srcUrl: string, signal: AbortSignal): Promise<string> {
  const token = (await getActiveClerkToken()) ?? "";
  const res = await fetch(srcUrl, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return URL.createObjectURL(await res.blob());
}

export interface UseAuthedImageUrlResult {
  /**
   * The URL to put in `<img src>`. For pass-through URLs this equals
   * `srcUrl`; for authed proxy URLs this is a `blob:` URL pointing
   * to the fetched bytes (or `null` while loading / on error).
   */
  url: string | null;
  /** True while the authed fetch is in flight. */
  loading: boolean;
  /**
   * Set to a non-null Error instance when the authed fetch failed
   * (network error, 4xx/5xx, or aborted). Consumers render their
   * existing fallback when this is set.
   */
  error: Error | null;
}

/**
 * Resolve an image URL to something an `<img>` can render. For URLs
 * that need Bearer auth we fetch the bytes ourselves and hand back
 * a blob URL; for everything else we pass the URL straight through.
 *
 * The `srcUrl` argument may be `null` while a parent is still
 * computing the URL (e.g. ImageBlockNode's pickImageSrc returns null
 * when no signedUrl + no imageId is available); the hook returns
 * `{url: null}` in that case.
 */
export function useAuthedImageUrl(srcUrl: string | null): UseAuthedImageUrlResult {
  const [url, setUrl] = useState<string | null>(() =>
    srcUrl && !needsAuthedFetch(srcUrl) ? srcUrl : null
  );
  const [loading, setLoading] = useState<boolean>(
    () => srcUrl !== null && needsAuthedFetch(srcUrl)
  );
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (!srcUrl) {
      setUrl(null);
      setLoading(false);
      setError(null);
      return;
    }

    if (!needsAuthedFetch(srcUrl)) {
      // Pass-through path. Direct `<img src>` works.
      setUrl(srcUrl);
      setLoading(false);
      setError(null);
      return;
    }

    let blobUrl: string | null = null;
    let cancelled = false;
    const controller = new AbortController();

    setLoading(true);
    setError(null);

    (async () => {
      try {
        const fetched = await fetchAuthedImageUrl(srcUrl, controller.signal);
        if (cancelled) {
          URL.revokeObjectURL(fetched);
          return;
        }
        blobUrl = fetched;
        setUrl(blobUrl);
        setLoading(false);
      } catch (e) {
        if (cancelled) return;
        if (e instanceof DOMException && e.name === "AbortError") return;
        setError(e instanceof Error ? e : new Error("image_fetch_failed"));
        setUrl(null);
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
      }
    };
  }, [srcUrl]);

  return { url, loading, error };
}
