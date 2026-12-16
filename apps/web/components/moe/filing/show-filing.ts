/**
 * "Show" on a filed line: open the report and go to what that filing wrote.
 *
 * The chat has no handle on the simple.doc editor, so each mounted editor registers a scroller here that scrolls to
 * the first block carrying a filing id (or the given section) and returns false when its document has no such block.
 * The chat calls `showFiling`; when the report is not the open tab yet, it is opened first and the scrollers are
 * tried again over a few frames while the editor mounts. Every mounted editor stays registered, so a filing is found
 * whichever simple.doc tab is in front.
 */
import type { Filing } from "@simplesurface/shared";
import { useDocumentStore } from "@/lib/document-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

export type FilingScroller = (filingId: string, sid?: string | null) => boolean;

const scrollers = new Set<FilingScroller>();

/** Register the scroller of a mounted editor. Returns the unregister function (call it on unmount). */
export function registerFilingScroller(fn: FilingScroller): () => void {
  scrollers.add(fn);
  return () => {
    scrollers.delete(fn);
  };
}

/** Scroll the open editor that holds `filingId` to it. False when no mounted editor carries that id. */
export function scrollToFilingInEditor(filingId: string, sid: string | null = null): boolean {
  for (const fn of scrollers) if (fn(filingId, sid)) return true;
  return false;
}

/** How long to keep trying while the editor mounts (frames of ~16ms). */
const MAX_TRIES = 90;

/**
 * A page that shows filings itself instead of the workspace's document panel: the Moe bench, whose docked chat has no
 * document panel and shows the report in its own Document tab. Returns true when it took the request.
 */
export type FilingShowHost = (documentId: string, filingId: string, sid: string | null) => boolean;

let showHost: FilingShowHost | null = null;

/** The bench installs its host while it is up; the returned function removes it. */
export function setFilingShowHost(fn: FilingShowHost): () => void {
  showHost = fn;
  return () => {
    if (showHost === fn) showHost = null;
  };
}

export function showFiling(documentId: string, filingId: string, sid: string | null = null): void {
  if (showHost?.(documentId, filingId, sid)) return;
  const ds = useDocumentStore.getState();
  const ws = useWorkspaceStore.getState();
  const alreadyOpen = ds.activeDocumentId === documentId && ws.docPanelOpen;
  const tryScroll = (triesLeft: number) => {
    if (scrollToFilingInEditor(filingId, sid)) return;
    if (triesLeft <= 0) return;
    requestAnimationFrame(() => tryScroll(triesLeft - 1));
  };
  if (alreadyOpen) {
    tryScroll(MAX_TRIES);
    return;
  }
  void ds.openCreatedDocument(documentId).then((opened) => {
    if (!opened) return;
    useWorkspaceStore.getState().setDocPanelOpen(true);
    tryScroll(MAX_TRIES);
  });
}

/**
 * Why a report is opened: `created`, the server just made it for a filing (the no-report path); `asked`, the analyst
 * asked to see it (a nudge's link).
 */
export type ReportOpenReason = "created" | "asked";

/**
 * A page that opens reports itself instead of the workspace's document panel: the Moe bench (its Document tab).
 * Returns true when it took the request.
 */
export type ReportOpenHost = (documentId: string, reason: ReportOpenReason) => boolean;

let reportOpenHost: ReportOpenHost | null = null;

/** The bench installs its host while it is up; the returned function removes it. */
export function setReportOpenHost(fn: ReportOpenHost): () => void {
  reportOpenHost = fn;
  return () => {
    if (reportOpenHost === fn) reportOpenHost = null;
  };
}

/** Opens the report as a tab (the one the aim just created, for instance). */
export function openReport(documentId: string, reason: ReportOpenReason = "asked"): void {
  if (reportOpenHost?.(documentId, reason)) return;
  void useDocumentStore
    .getState()
    .openCreatedDocument(documentId)
    .then((opened) => {
      if (opened) useWorkspaceStore.getState().setDocPanelOpen(true);
    });
}

/**
 * The report took a filing back on its own (Remove on the last block the filing wrote, in the editor): the chat's
 * filed line for it should read "Taken back" without waiting for a reload. The editor says so here; the chat listens.
 */
export const FILING_UNDONE_EVENT = "simplesurface:filing-undone";

export function announceFilingUndone(filing: Filing): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(FILING_UNDONE_EVENT, { detail: { filing } }));
}
