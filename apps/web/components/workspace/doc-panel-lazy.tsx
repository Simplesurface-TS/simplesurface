"use client";

import dynamic from "next/dynamic";

/**
 * Lazy wrapper for the document editor panel.
 *
 * DocPanel pulls in Plate.js and its ~15 plugin packages (tables,
 * lists, markdown, docx, media, slash commands, …). That graph is
 * roughly 600 kB gzipped and is not needed on initial workspace
 * load — the analyst has to explicitly open the doc panel.
 *
 * We dynamic-import it with a tiny placeholder so:
 *   - The initial First Load JS on /workspace/[id] drops dramatically.
 *   - The chunk loads in the background while the user is on the
 *     canvas so opening the panel feels instant.
 *   - SSR is disabled because Plate relies on browser-only APIs
 *     (range selection, ResizeObserver, etc.).
 */
export const DocPanel = dynamic(
  () => import("./doc-panel").then((m) => ({ default: m.DocPanel })),
  {
    ssr: false,
    loading: () => null, // the panel is collapsed by default; no skeleton needed
  }
);
