"use client";

/**
 * Sprint M3-B (B2) — canvas artifact links open the Sources panel.
 *
 * `moeMarkdownComponents.a` (chat) intentionally always opens a new tab —
 * navigating the chat pane away would tear down an in-flight run. Canvas
 * note/report bodies don't have that hazard, and the roadmap asks for
 * parity with the table `CitationPill`, which never leaves the workspace.
 * `openSourceInPane` is the single choke point every other source
 * affordance (inline `[N]` markers, the source strip, the in-run drawer)
 * already routes through — it resolves the URL to a `workspace_sources`
 * row (minting one on a miss) and handles PDF interception, so this is a
 * thin click-intercepting wrapper, not a reimplementation. `target`/`rel`
 * stay on the anchor as a graceful-degradation fallback (middle-click,
 * or if the click handler doesn't run for some reason).
 */

import type { ComponentPropsWithoutRef } from "react";
import { openSourceInPane } from "@/components/citation/open-source";

export function CanvasSourceLink({ href, children, ...rest }: ComponentPropsWithoutRef<"a">) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        if (!href) return;
        e.preventDefault();
        // The note body's click-to-edit row (InteractiveRow) has no
        // link-awareness of its own — without stopping propagation, this
        // click would also bubble up and flip the note into its raw
        // textarea editor at the same moment it opens the Sources panel.
        e.stopPropagation();
        void openSourceInPane(href);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}

export const canvasMarkdownLinkComponents = { a: CanvasSourceLink };
