"use client";

/**
 * The marketing chrome's account links, aware of the session (local walk, 21 Oct): a signed-in visitor on /pricing
 * or /legal/* saw "Sign in" and the start CTA. Signed in, they get one "Open the app" link instead.
 *
 * The server render and the first client render show NO visible account links, only their reserved space (final
 * walk F1, 22 Oct: on a hard load the server's signed-out guess flashed the signed-out links before "Open the app").
 * Visitors without JavaScript, and crawlers, get the signed-out links through <noscript>.
 */
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { useAuth } from "@clerk/nextjs";
import { marketingStartCta } from "@/components/marketing/pricing-copy";

import { OPEN_APP_LABEL } from "@/components/marketing/marketing-labels";

export { OPEN_APP_LABEL };

const LINK =
  "inline-flex min-h-11 items-center rounded-lg border border-paper-parchment px-4 text-[14px] text-ink-black no-underline hover:border-ink-medium";
const CTA =
  "inline-flex min-h-11 items-center rounded-lg bg-accent-amber px-4 text-[14px] font-semibold text-on-accent no-underline hover:bg-accent-amber-light";

/** How long the slot waits for Clerk before showing the signed-out links anyway (review of #910, SF-2). */
export const AUTH_SLOT_WAIT_MS = 2000;

/**
 * Who the visitor is, as far as Clerk knows yet. While Clerk loads, the slot renders NOTHING visible (staging smoke,
 * 22 Oct: a signed-in visitor saw the signed-out links flash before "Open the app"). The signed-out markup is kept
 * in the page, invisible and out of the tab order, so the layout does not jump when the real links appear.
 *
 * Never blank for good (SF-2): if Clerk has not answered within AUTH_SLOT_WAIT_MS (a slow or blocked clerk-js), the
 * signed-out links show; if Clerk later says the visitor is signed in, they swap to "Open the app".
 *
 * Only Clerk in the browser decides (F1): on the server, useAuth can report "loaded, signed out" for a statically
 * rendered page, which is a guess, not an answer. Until this component has mounted, the slot stays "loading".
 */
function useAuthSlot(): "loading" | "in" | "out" {
  const { isLoaded, isSignedIn } = useAuth();
  const [mounted, setMounted] = useState(false);
  const [waitedEnough, setWaitedEnough] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (isLoaded) return;
    const timer = setTimeout(() => setWaitedEnough(true), AUTH_SLOT_WAIT_MS);
    return () => clearTimeout(timer);
  }, [isLoaded]);
  if (!mounted) return "loading";
  if (!isLoaded) return waitedEnough ? "out" : "loading";
  return isSignedIn === true ? "in" : "out";
}

/**
 * Signed-in content, signed-out content, or (for up to AUTH_SLOT_WAIT_MS while Clerk loads) nothing visible in the
 * signed-out content's space. Without JavaScript the signed-out content shows (noscript).
 */
export function AuthSlot({ signedIn, signedOut }: { signedIn: ReactNode; signedOut: ReactNode }) {
  const state = useAuthSlot();
  if (state === "in") return <>{signedIn}</>;
  if (state === "out") return <>{signedOut}</>;
  return (
    <>
      {/* Inline visibility too, so the links are hidden even before any stylesheet applies (F1). */}
      <span
        aria-hidden="true"
        className="invisible contents"
        style={{ visibility: "hidden" }}
        data-testid="auth-slot-pending"
      >
        {signedOut}
      </span>
      <noscript>{signedOut}</noscript>
    </>
  );
}

/** Nav: "Sign in" + start CTA; "Open the app" when signed in. Same treatment on every width (landing chrome). */
export function NavAccountLinks({
  signInHref,
  signUpHref,
  appHomeHref,
}: {
  signInHref: string;
  signUpHref: string;
  appHomeHref: string;
}) {
  const startCta = marketingStartCta();
  const signedIn = (
    <Link href={appHomeHref} className={CTA} data-testid="nav-open-app">
      {OPEN_APP_LABEL}
    </Link>
  );
  const signedOut = (
    <>
      <Link href={signInHref} className={LINK} data-testid="nav-sign-in">
        Sign in
      </Link>
      <Link href={signUpHref} className={CTA} data-testid="nav-start-cta">
        {startCta}
      </Link>
    </>
  );
  return <AuthSlot signedIn={signedIn} signedOut={signedOut} />;
}

/**
 * A call to action that reads "Open the app" for a signed-in visitor (review N5: the /pricing card's start CTA
 * sat next to the nav's "Open the app"). Signed out: `children`. While Clerk loads: nothing visible in `children`'s
 * space, for at most AUTH_SLOT_WAIT_MS, then `children` (and "Open the app" if Clerk later says signed in). Without
 * JavaScript: `children`.
 */
export function SignedInSwap({ signedIn, children }: { signedIn: ReactNode; children: ReactNode }) {
  return <AuthSlot signedIn={signedIn} signedOut={children} />;
}
