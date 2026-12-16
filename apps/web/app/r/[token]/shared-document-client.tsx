"use client";

/**
 * Shared-document reader — client logic (PR D, doc-reader-share).
 *
 * Same reader component PR C mounts at `/preview/[documentId]`
 * (`components/reader/document-reader.tsx`); this file's job is
 * resolving WHICH primary action to hand it, per the sprinter brief
 * §2's CTA table, and getting an anonymous visitor through Clerk
 * sign-up and back into their new workspace with the document
 * already there — the highest-risk item in the brief (§4.5).
 *
 * `GET /public/shares/:token` (anonymous, cacheable) resolves the
 * document itself. `GET /shares/:token/viewer-context` (authenticated)
 * is a SEPARATE, additive call made only when a session exists — the
 * public route must never vary by session (§4.3).
 *
 * Round-trip mechanism (§4.5): before sending an anonymous visitor
 * through Clerk, this tab writes a sessionStorage flag keyed by
 * token. `redirect_url` (threaded via `openClerkAuth` ->
 * `lib/open-clerk-auth.ts`'s `authRoute()`) brings them back to this
 * exact `/r/:token` URL. On return, once `useAuth()` reports a real
 * session AND viewer-context resolves to "stranger" (not "owner" —
 * the sharer themselves signing up would be a degenerate case; not
 * "already_copied" — nothing to resume), the copy fires automatically
 * and the flag is cleared. The user never has to click twice. A
 * signed-in stranger (no round trip needed) copies directly on the
 * first click — see `handlePrimaryAction` below.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SlideFigure } from "@simplesurface/shared";
import { useRouter } from "next/navigation";
import { useAuth, useClerk } from "@clerk/nextjs";
import { AlertCircle, Download, Loader2, Share2 } from "lucide-react";
import { DocumentReader } from "@/components/reader/document-reader";
import { SharedSimpleDocLazy } from "@/components/reader/shared-simpledoc-lazy";
import { SharedDeck } from "@/components/reader/shared-deck";
import type { FigureSource } from "@/components/simpleslides/figure-spots";
import { openClerkAuth } from "@/lib/open-clerk-auth";
import { COPY_FAILED_LINE, copyErrorLine, ownPersonalOrgId } from "@/lib/copy-flow";
import { setUpWorkspaceOrg } from "@/lib/personal-org";
import {
  apiGetPublicDeck,
  apiGetPublicDeckFigures,
  apiGetPublicShare,
  apiGetPublicSlideBoxes,
  apiGetPublicSimpleDoc,
  apiPostShareCounter,
  apiGetViewerContext,
  apiCopyShare,
  getActiveClerkToken,
  API_URL,
  type PublicDeck,
  type PublicShareMeta,
  type PublicSimpleDoc,
  type ViewerContext,
} from "@/lib/api";

const PENDING_COPY_KEY_PREFIX = "ss_pending_share_copy:";

// The copy flow's error lines and org choice live in lib/copy-flow.ts (shared with the Library's copy); re-exported
// here for this file's tests.
export { COPY_FAILED_LINE, copyErrorLine, ownPersonalOrgId };

/** Exported for the CTA-label unit test (§4.6) — pure, no hooks needed to exercise it. */
export function ctaLabel(ctx: ViewerContext | null): string {
  if (ctx?.relationship === "owner") return "Open in workspace";
  if (ctx?.relationship === "already_copied") return "Open your copy";
  return "Open in Simplesurface";
}

function isMissingOrgError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err as Error & { status?: number }).status === 400 &&
    err.message === "active_org_required"
  );
}

/** The loader's line when the link could not be read for a reason other than 404/410. */
export const LOAD_FAILED_LINE = "Couldn't load this link. Check your connection and try again.";

export function SharedDocumentClient({ token }: { token: string }) {
  const router = useRouter();
  const clerk = useClerk();
  const { isLoaded, isSignedIn, orgId } = useAuth();

  const [meta, setMeta] = useState<PublicShareMeta | null>(null);
  /** A shared simpledoc's content, read with the metadata (the page shows both or neither). */
  const [simpleDoc, setSimpleDoc] = useState<PublicSimpleDoc | null>(null);
  /** A shared deck's pages, read with the metadata like a simpledoc's content. */
  const [deck, setDeck] = useState<PublicDeck | null>(null);
  const [notFound, setNotFound] = useState(false);
  // Reader-polish brief §2.5/§2.6 — expired is a DISTINCT state from
  // notFound. Revoked and never-existed still collapse into notFound
  // (404, anti-enumeration); expired announces itself (410) so a
  // recipient knows to ask the owner to reactivate, not assume they
  // mistyped the link.
  const [expired, setExpired] = useState(false);
  /** Network or server trouble (anything but 404/410): offered a Retry, never "isn't available". */
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [viewerContext, setViewerContext] = useState<ViewerContext | null>(null);
  const [ctaBusy, setCtaBusy] = useState(false);
  const [ctaError, setCtaError] = useState<string | null>(null);
  const resumedRef = useRef(false);
  /** A shared deck's figures, with the passage each comes from (3.5.14): read once the deck is, never blocking it. */
  const [deckFigures, setDeckFigures] = useState<Record<string, SlideFigure> | null>(null);
  useEffect(() => {
    if (!deck) return;
    let cancelled = false;
    void apiGetPublicDeckFigures(token).then((r) => {
      if (!cancelled && r) setDeckFigures(r.figures);
    });
    return () => {
      cancelled = true;
    };
  }, [token, deck]);
  const deckBoxes = useCallback(
    (s: { id: string }) => apiGetPublicSlideBoxes(token, s.id).then((r) => r?.boxes ?? null),
    [token]
  );
  const figureSource = useMemo<FigureSource>(
    () => ({ figures: deckFigures, boxes: deckBoxes }),
    [deckFigures, deckBoxes]
  );

  // Public metadata — anonymous, no session, resolves independently
  // of everything below.
  useEffect(() => {
    let cancelled = false;
    setLoadFailed(false);
    apiGetPublicShare(token)
      .then(async (m) => {
        const content = m.format === "simpledoc" ? await apiGetPublicSimpleDoc(token) : null;
        const pages = m.format === "simpleslides" ? await apiGetPublicDeck(token) : null;
        if (cancelled) return;
        setSimpleDoc(content);
        setDeck(pages);
        setMeta(m);
      })
      .catch((err) => {
        if (cancelled) return;
        const status = (err as { status?: number } | null)?.status;
        if (status === 410) setExpired(true);
        else if (status === 404) setNotFound(true);
        // A dropped connection (no status) or a server error is not "this link is gone".
        else setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [token, loadAttempt]);

  // Viewer context — additive, fetched only once a session exists.
  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    let cancelled = false;
    void getActiveClerkToken().then((authToken) =>
      apiGetViewerContext(token, authToken ?? undefined)
        .then((ctx) => {
          if (!cancelled) setViewerContext(ctx);
        })
        .catch(() => {
          // Leave null — the CTA falls back to the stranger label,
          // which is always safe (worst case: an owner/already-copied
          // visitor sees one extra click before landing in the same place).
        })
    );
    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn, token]);

  /**
   * The copy route needs an active org, and a session can have none: a brand-new account back from sign-up (only the
   * dashboard used to make the personal org), or an existing account that arrived here without one selected (one
   * that works in other people's workspaces by invitation, say). Pick it here first, then copy with a fresh token
   * (the cached one has no org in it):
   *   1. the account's own personal org, when it has one — never another person's org;
   *   2. otherwise the dashboard's own choice (`setUpWorkspaceOrg`: the server returns the company the account
   *      belongs to, else its personal org, else makes one).
   */
  const setUpOrg = useCallback(async () => {
    await clerk.user?.reload().catch(() => undefined);
    const own = ownPersonalOrgId(clerk.user?.organizationMemberships);
    if (own) {
      await clerk.setActive({ organization: own });
    } else {
      const firstName = clerk.user?.firstName;
      await setUpWorkspaceOrg({
        name: firstName ? `${firstName}'s workspace` : "My workspace",
        setActive: (params) => clerk.setActive(params),
        reloadUser: () => clerk.user?.reload() ?? Promise.resolve(),
      });
    }
    return getActiveClerkToken({ fresh: true });
  }, [clerk]);

  const performCopy = useCallback(async () => {
    setCtaBusy(true);
    setCtaError(null);
    try {
      let authToken = orgId ? await getActiveClerkToken() : await setUpOrg();
      let result;
      try {
        result = await apiCopyShare(token, authToken ?? undefined);
      } catch (err) {
        // The token said there was an org but the server saw none (a stale token): set it up once and retry.
        if (!isMissingOrgError(err)) throw err;
        authToken = await setUpOrg();
        result = await apiCopyShare(token, authToken ?? undefined);
      }
      if (typeof window !== "undefined") {
        window.sessionStorage.removeItem(`${PENDING_COPY_KEY_PREFIX}${token}`);
      }
      router.push(`/workspace/${result.workspaceId}?doc=${result.documentId}`);
    } catch (err) {
      setCtaError(copyErrorLine(err));
      setCtaBusy(false);
    }
  }, [token, router, orgId, setUpOrg]);

  // §4.5 — resume an interrupted copy after the sign-up round trip.
  useEffect(() => {
    if (resumedRef.current) return;
    if (!isLoaded || !isSignedIn || !viewerContext) return;
    if (viewerContext.relationship !== "stranger") return;
    if (typeof window === "undefined") return;
    const key = `${PENDING_COPY_KEY_PREFIX}${token}`;
    if (!window.sessionStorage.getItem(key)) return;
    resumedRef.current = true;
    // The flag stays until the copy succeeds (performCopy clears it), so a failed attempt resumes on reload.
    void performCopy();
  }, [isLoaded, isSignedIn, viewerContext, token, performCopy]);

  const handlePrimaryAction = useCallback(() => {
    if (!isLoaded) return;

    if (
      viewerContext?.relationship === "owner" ||
      viewerContext?.relationship === "already_copied"
    ) {
      if (viewerContext.workspaceId) router.push(`/workspace/${viewerContext.workspaceId}`);
      return;
    }

    void apiPostShareCounter(token, "copy-click");

    if (isSignedIn) {
      // Signed-in stranger — copy directly. No auth detour.
      void performCopy();
      return;
    }

    // Anonymous — mark this tab so the copy resumes automatically on
    // return, then thread /r/:token through as the Clerk redirect target.
    if (typeof window !== "undefined") {
      window.sessionStorage.setItem(`${PENDING_COPY_KEY_PREFIX}${token}`, "1");
    }
    openClerkAuth(clerk, "signUp", {
      clerkOptions: {
        redirectUrl: typeof window !== "undefined" ? window.location.pathname : `/r/${token}`,
      },
    });
  }, [isLoaded, isSignedIn, viewerContext, clerk, token, performCopy, router]);

  const handleShare = useCallback(() => {
    void apiPostShareCounter(token, "onward");
    if (typeof window === "undefined") return;
    const url = window.location.href;
    if (navigator.share) {
      navigator.share({ url, title: meta?.title }).catch(() => {
        /* user-cancelled share sheet — not an error */
      });
    } else {
      void navigator.clipboard.writeText(url);
    }
  }, [token, meta]);

  if (expired) {
    // Distinct from notFound (§2.5/§2.6) — expired announces itself so
    // the recipient knows to ask the owner to reactivate, rather than
    // assume the link was always dead or mistyped.
    return (
      <div
        data-testid="reader-expired-state"
        className="flex h-screen flex-col items-center justify-center gap-2 bg-paper-cream px-4 text-center"
      >
        <AlertCircle size={22} className="text-ink-light" />
        <p className="text-[13px] text-ink-dark">This link has expired.</p>
        <p className="text-[12px] text-ink-light">Ask the owner to reactivate it.</p>
      </div>
    );
  }

  if (notFound) {
    // Deliberately identical for "never existed" and "revoked" — the
    // API already collapses the two (see routes/public/shares.ts);
    // distinguishing them here would undo that anti-enumeration
    // guarantee at the UI layer.
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-2 bg-paper-cream px-4 text-center">
        <AlertCircle size={22} className="text-ink-light" />
        <p className="text-[13px] text-ink-dark">This link isn&apos;t available.</p>
        <p className="text-[12px] text-ink-light">
          It may have been revoked, or the link may be incorrect.
        </p>
      </div>
    );
  }

  if (loadFailed) {
    return (
      <div
        data-testid="reader-load-failed"
        className="flex h-screen flex-col items-center justify-center gap-3 bg-paper-cream px-4 text-center"
      >
        <AlertCircle size={22} className="text-ink-light" />
        <p className="text-[13px] text-ink-dark">{LOAD_FAILED_LINE}</p>
        <button
          type="button"
          onClick={() => setLoadAttempt((n) => n + 1)}
          data-testid="reader-load-retry"
          className="rounded-md border border-paper-parchment bg-paper-white px-3 py-1.5 text-[12px] font-medium text-ink-dark hover:bg-paper-sand"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!meta) {
    return (
      <div className="flex h-screen items-center justify-center bg-paper-cream">
        <Loader2 size={20} className="animate-spin text-ink-light" />
      </div>
    );
  }

  const downloadHref = `${API_URL}/public/shares/${encodeURIComponent(token)}/download`;
  const subline = "You'll get your own copy — the original stays with the sender.";

  // A simpledoc and a deck: read-only, live (as they are now), under one header with the PDF reader's actions.
  const liveHeader = (download: { href: string; label: string }) => (
    <header className="flex flex-shrink-0 flex-col gap-1 border-b border-paper-parchment bg-paper-white px-4 py-2.5">
      {/* On a phone the title has its own line and the actions go under it (3.5.14: a reader on any screen; at 375px the
          actions left the title no room and the page scrolled sideways). */}
      <div
        data-testid="reader-live-header-row"
        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5"
      >
        <span
          className="min-w-0 flex-1 basis-full truncate text-[13px] font-medium text-ink-dark sm:basis-0"
          title={meta.title}
        >
          {meta.title}
        </span>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          {meta.allowOriginalDownload && (
            <a
              href={download.href}
              data-testid="reader-download-original"
              className="flex flex-shrink-0 items-center gap-1.5 rounded-md border border-paper-parchment px-2.5 py-1.5 text-[12px] text-ink-medium hover:bg-paper-sand"
            >
              <Download size={13} />
              {download.label}
            </a>
          )}
          <button
            type="button"
            onClick={handleShare}
            data-testid="reader-share-button"
            className="flex flex-shrink-0 items-center gap-1.5 rounded-md border border-paper-parchment px-2.5 py-1.5 text-[12px] text-ink-medium hover:bg-paper-sand"
          >
            <Share2 size={13} />
            Share
          </button>
          <button
            type="button"
            onClick={handlePrimaryAction}
            disabled={ctaBusy}
            data-testid="reader-primary-action"
            className="flex-shrink-0 rounded-md bg-accent-amber px-3 py-1.5 text-[12px] font-medium text-on-accent hover:brightness-95 disabled:opacity-50"
          >
            {ctaLabel(viewerContext)}
          </button>
        </div>
      </div>
      <div className="flex justify-end">
        <span className="text-[11px] text-ink-medium">{subline}</span>
      </div>
      {ctaError && (
        <p className="text-right text-[12px] text-semantic-error" role="alert">
          {ctaError}
        </p>
      )}
    </header>
  );

  if (meta.format === "simpledoc" && simpleDoc) {
    return (
      <div data-testid="shared-simpledoc-reader" className="flex h-screen flex-col bg-paper-cream">
        {liveHeader({ href: downloadHref, label: "Download .docx" })}
        <main className="min-h-0 flex-1 overflow-y-auto">
          <SharedSimpleDocLazy token={token} json={simpleDoc.json} />
        </main>
      </div>
    );
  }

  if (meta.format === "simpleslides" && deck) {
    return (
      <div data-testid="shared-deck-reader" className="flex h-dvh flex-col bg-paper-cream">
        {liveHeader({
          href: `${API_URL}/public/shares/${encodeURIComponent(token)}/pdf`,
          label: "Download PDF",
        })}
        <main className="min-h-0 flex-1 py-4">
          <SharedDeck deck={deck} figures={figureSource} />
        </main>
      </div>
    );
  }

  if (meta.format === "xlsx") {
    // Download/edit-only, locked product decision — no fallback
    // renderer. Same primary-action model as the PDF path below,
    // just no in-page preview.
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 bg-paper-cream px-4 text-center">
        <p className="text-[13px] text-ink-dark">{meta.title}</p>
        <p className="text-[12px] text-ink-light">Spreadsheet — no in-browser preview.</p>
        {meta.allowOriginalDownload && (
          <a href={downloadHref} className="text-[12px] text-accent-amber underline">
            Download
          </a>
        )}
        <button
          type="button"
          onClick={handlePrimaryAction}
          disabled={ctaBusy}
          data-testid="reader-primary-action"
          className="mt-2 rounded-md bg-accent-amber px-3 py-1.5 text-[12px] font-medium text-on-accent hover:brightness-95 disabled:opacity-50"
        >
          {ctaLabel(viewerContext)}
        </button>
        {ctaError && <p className="text-[11px] text-semantic-error">{ctaError}</p>}
      </div>
    );
  }

  return (
    <div className="relative h-screen">
      <DocumentReader
        title={meta.title}
        pdfUrl={`${API_URL}/public/shares/${encodeURIComponent(token)}/rendition`}
        primaryAction={{
          label: ctaLabel(viewerContext),
          onClick: handlePrimaryAction,
          disabled: ctaBusy,
        }}
        onShare={handleShare}
        download={meta.allowOriginalDownload ? { href: downloadHref } : undefined}
        subline={subline}
      />
      {ctaError && (
        <p className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-md bg-paper-white px-3 py-1.5 text-[12px] text-semantic-error shadow-elevation-2">
          {ctaError}
        </p>
      )}
    </div>
  );
}
