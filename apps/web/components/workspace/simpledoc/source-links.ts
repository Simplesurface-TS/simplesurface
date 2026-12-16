"use client";

/**
 * A plain click on a link inside a simple.doc goes to `openSourceInPane` — the one opener every source affordance
 * in the app already routes through, and the one a chat `[N]` chip uses.
 *
 * That opener decides the whole thing from the url alone: a source this workspace holds opens in the Source reader;
 * a url it doesn't hold either gets minted and read in-app or opens live, by the same flag the chip obeys, with PDF
 * interception and its own honest toasts. So a footnote in a report behaves exactly like the chip it came from, and
 * "is this a source" has one derivation rather than two.
 *
 * Every web link, not only the ones we could recognise up front: an editable Tiptap editor swallows a plain click
 * on an anchor, so recognising the url first meant an unknown one did NOTHING at all — worse than the new tab the
 * chip gives for the same source (found in the browser, 2026-09-18). The url IS the identifier, which is also why
 * the link keeps working in Word; the opener resolves it.
 */

import { openSourceInPane } from "@/components/citation/open-source";

/**
 * True for an absolute web url, or a workspace file's address (document://<id>, a Sources entry citing a file the
 * analyst uploaded: it opens that file). A mailto:, an in-page anchor or a relative href can never be a source.
 */
function isSourceUrl(href: string): boolean {
  if (/^document:\/\/[0-9a-f-]{36}$/i.test(href.trim())) return true;
  try {
    const { protocol } = new URL(href);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Handle a click inside a simple.doc. Returns true when we took it — the caller must then treat the event as
 * handled, and the editor must not also place a cursor in the link.
 *
 * Ctrl / Cmd / Shift / Alt and the middle button are the browser's own "open it over there" gestures: they stay the
 * browser's, so the live url is always one modifier away.
 */
export function handleSourceLinkClick(event: MouseEvent): boolean {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return false;
  }
  const target = event.target;
  const anchor = target instanceof Element ? target.closest<HTMLAnchorElement>("a[href]") : null;
  // The authored href, not the resolved one: the by-url lookup behind the opener matches what was written.
  const href = anchor?.getAttribute("href");
  if (!href || !isSourceUrl(href)) return false;
  event.preventDefault();
  void openSourceInPane(href);
  return true;
}
