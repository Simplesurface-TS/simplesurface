"use client";

/**
 * Where a sign-up came from (lib/signup-attribution.ts). Mounted once in the root layout; renders nothing.
 *
 *   1. First page in a tab: the arrival record goes into sessionStorage. Nothing is sent.
 *   2. A click on a link to the app host carries the record in the link's fragment (the app host has its own
 *      sessionStorage).
 *   3. Signed in with an account made in the last day: the record is sent once and the tab is marked done. An older
 *      account (someone signing back in) is marked done without a request.
 */
import { useEffect } from "react";
import { useUser } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";
import {
  captureArrival,
  carryToAppHost,
  isNewAccount,
  markDone,
  pendingRecord,
  withoutCarriedRecord,
} from "@/lib/signup-attribution";

const APP_ORIGIN = (() => {
  try {
    return process.env.NEXT_PUBLIC_APP_URL ? new URL(process.env.NEXT_PUBLIC_APP_URL).origin : "";
  } catch {
    return "";
  }
})();

let sending = false;

export function SignupAttribution(): null {
  const { isLoaded, isSignedIn, user } = useUser();

  useEffect(() => {
    captureArrival(window.sessionStorage, window.location.href, document.referrer);
    // The carried record is in sessionStorage now; take it out of the address bar.
    try {
      const clean = withoutCarriedRecord(window.location.href);
      if (clean !== window.location.href)
        window.history.replaceState(window.history.state, "", clean);
    } catch {
      // Leave the address as it is.
    }

    if (!APP_ORIGIN || APP_ORIGIN === window.location.origin) return;
    const carry = (event: Event) => {
      const link = (event.target as Element | null)?.closest?.(
        "a[href]"
      ) as HTMLAnchorElement | null;
      if (!link) return;
      const next = carryToAppHost(
        link.href,
        pendingRecord(window.sessionStorage),
        window.location.origin,
        APP_ORIGIN
      );
      if (next !== link.href) link.href = next;
    };
    // Before the browser follows the link: mouse and touch (pointerdown), keyboard (keydown), middle click (auxclick).
    const events = ["pointerdown", "keydown", "auxclick"] as const;
    for (const name of events) document.addEventListener(name, carry, true);
    return () => {
      for (const name of events) document.removeEventListener(name, carry, true);
    };
  }, []);

  const createdAt = user?.createdAt ?? null;
  useEffect(() => {
    if (!isLoaded || !isSignedIn || sending) return;
    const record = pendingRecord(window.sessionStorage);
    if (!record) return;
    if (!isNewAccount(createdAt)) {
      markDone(window.sessionStorage);
      return;
    }
    sending = true;
    apiFetch("/user/attribution", { method: "POST", body: JSON.stringify(record) })
      .then(() => markDone(window.sessionStorage))
      // Left in place: the next page load in this tab tries once more.
      .catch(() => undefined)
      .finally(() => {
        sending = false;
      });
  }, [isLoaded, isSignedIn, createdAt]);

  return null;
}
