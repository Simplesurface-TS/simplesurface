"use client";

/**
 * "Open in Simplesurface" for one published Library item: the share reader's copy flow
 * (app/r/[token]/shared-document-client.tsx), pointed at the Library's copy route.
 *
 *   - Signed in: copy now, then open the copy in the app.
 *   - Signed out: mark this tab (sessionStorage `ss_pending_library_copy:<itemId>`), open sign-up, and come back to this
 *     same page; once the session exists the copy runs by itself, so the reader never clicks twice. That copy tells the
 *     server it followed a sign-up (the funnel's sign-up step).
 *   - Already copied: the same button goes to it.
 *
 * The button always reads "Open in Simplesurface", as the landing's preview of the Library and the page's own words
 * name it (walk 27 Nov: a reader who had a copy saw "Open your copy" while the page said "Open in Simplesurface").
 *
 * The copy route needs an active org; a brand-new account has none yet, so it is set up first exactly as the share
 * reader does (its own personal org, else the dashboard's choice). Opening and editing a copy is free.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth, useClerk } from "@clerk/nextjs";
import { getActiveClerkToken } from "@/lib/api";
import { openClerkAuth } from "@/lib/open-clerk-auth";
import { setUpWorkspaceOrg } from "@/lib/personal-org";
import { appUrl } from "@/lib/public-demo-host";
import {
  apiCopyLibraryItem,
  apiMyLibraryCopy,
  libraryVisitorId,
  sendLibraryEvent,
  type LibraryCopy,
} from "@/lib/library";
import { copyErrorLine, ownPersonalOrgId } from "@/lib/copy-flow";

export const PENDING_LIBRARY_COPY_PREFIX = "ss_pending_library_copy:";

/** The button's words, one for every reader: whether they have a copy yet or not, the click opens theirs. */
export const LIBRARY_CTA = "Open in Simplesurface";

function isMissingOrgError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err as Error & { status?: number }).status === 400 &&
    err.message === "active_org_required"
  );
}

export function useLibraryCopy(slug: string, itemId: string) {
  const router = useRouter();
  const clerk = useClerk();
  const { isLoaded, isSignedIn, orgId } = useAuth();
  const [mine, setMine] = useState<LibraryCopy | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resumed = useRef(false);
  const key = `${PENDING_LIBRARY_COPY_PREFIX}${itemId}`;

  /** The copy in the app: same host as this page when it is the app's, else the app's own address. */
  const openCopy = useCallback(
    (c: LibraryCopy) => {
      const path = `/workspace/${c.workspaceId}?doc=${c.documentId}`;
      const target = appUrl(path);
      if (typeof window !== "undefined" && new URL(target).origin !== window.location.origin) {
        window.location.assign(target);
      } else {
        router.push(path);
      }
    },
    [router]
  );

  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    let cancelled = false;
    void getActiveClerkToken().then((t) =>
      apiMyLibraryCopy(slug, itemId, t ?? undefined).then((c) => {
        if (!cancelled) setMine(c);
      })
    );
    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn, slug, itemId]);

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

  const performCopy = useCallback(
    async (viaSignup: boolean) => {
      setBusy(true);
      setError(null);
      try {
        const body = { visitorId: libraryVisitorId(), ...(viaSignup ? { viaSignup: true } : {}) };
        let token = orgId ? await getActiveClerkToken() : await setUpOrg();
        let made: LibraryCopy;
        try {
          made = await apiCopyLibraryItem(slug, itemId, body, token ?? undefined);
        } catch (err) {
          if (!isMissingOrgError(err)) throw err;
          token = await setUpOrg();
          made = await apiCopyLibraryItem(slug, itemId, body, token ?? undefined);
        }
        try {
          window.sessionStorage.removeItem(key);
        } catch {
          /* storage unavailable: nothing to clear */
        }
        setMine(made);
        openCopy(made);
      } catch (err) {
        setError(copyErrorLine(err));
        setBusy(false);
      }
    },
    [slug, itemId, key, orgId, setUpOrg, openCopy]
  );

  // Back from sign-up with this tab marked: copy by itself.
  useEffect(() => {
    if (resumed.current || !isLoaded || !isSignedIn) return;
    let pending: string | null = null;
    try {
      pending = window.sessionStorage.getItem(key);
    } catch {
      pending = null;
    }
    if (!pending) return;
    resumed.current = true;
    void performCopy(pending === "signup");
  }, [isLoaded, isSignedIn, key, performCopy]);

  const open = useCallback(() => {
    if (!isLoaded) return;
    if (mine) {
      openCopy(mine);
      return;
    }
    sendLibraryEvent(slug, "open_clicked", { itemId });
    if (isSignedIn) {
      void performCopy(false);
      return;
    }
    try {
      window.sessionStorage.setItem(key, "signup");
    } catch {
      /* without storage the copy won't resume by itself; the reader clicks once more */
    }
    openClerkAuth(clerk, "signUp", {
      clerkOptions: { redirectUrl: window.location.pathname },
    });
  }, [isLoaded, isSignedIn, mine, slug, itemId, key, clerk, performCopy, openCopy]);

  return { label: LIBRARY_CTA, open, busy, error };
}
