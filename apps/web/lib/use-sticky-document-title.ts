"use client";

import { useLayoutEffect } from "react";

/**
 * Walk bug 1 (re-walk N3 on a hard load) — keep the tab title while this page is mounted.
 *
 * Setting `document.title` once isn't enough: on a hard load Next streams the route's metadata `<title>`
 * ("Workspace · Simplesurface" from the layout) into the head AFTER the page's effect has run, and nothing set
 * the name again. This watches the head and puts the title back whenever something else replaces it, for as
 * long as the page is mounted on `pathname`. A layout effect, so it stops in the same commit that unmounts
 * the page, before the next page's title arrives.
 */
export function useStickyDocumentTitle(title: string | null, pathname: string) {
  useLayoutEffect(() => {
    if (!title || typeof document === "undefined") return;
    const apply = () => {
      if (window.location.pathname !== pathname) return; // already navigating away
      if (document.title !== title) document.title = title;
    };
    apply();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [title, pathname]);
}
