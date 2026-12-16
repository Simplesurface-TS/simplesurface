"use client";

import { useCallback, useSyncExternalStore } from "react";

/** Phone width: below Tailwind's `md` breakpoint. */
export const PHONE_QUERY = "(max-width: 767px)";

/** A narrow phone: below Tailwind's `sm` breakpoint (the top bar moves Search, the bell and light/dark into the menu). */
export const NARROW_PHONE_QUERY = "(max-width: 639px)";

/** Whether a media query matches now; false on the server and where matchMedia is missing. */
export function useMediaQuery(query: string): boolean {
  // Review N-12 — a stable subscribe, so React doesn't unsubscribe and resubscribe on every render.
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query]
  );
  return useSyncExternalStore(
    subscribe,
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(query).matches,
    () => false
  );
}

export const useIsPhone = () => useMediaQuery(PHONE_QUERY);
