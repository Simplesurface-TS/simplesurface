"use client";

import type {
  OnlyOfficeEditorHandle,
  OnlyOfficeEditorKind,
} from "@/components/workspace/onlyoffice-editor";

/**
 * Global registry of active OnlyOffice editor handles, keyed by kind
 * (word / cell / slide). Used by Moe (to programmatically insert
 * content), the canvas block context menu ("Send to doc"), and the
 * slash menu.
 *
 * Kept as a module singleton rather than prop-drilling through the
 * component tree because the right-pane panel mounts each editor
 * lazily and there's only ever one of each kind active at a time.
 *
 * The `OnlyOfficeEditor` component self-registers on mount and clears
 * its slot on unmount. Consumers should treat any handle returned here
 * as potentially nullable and await `handle.waitForReady()` before
 * sending commands.
 *
 * Backward-compat: `setDocumentEditorRef` still targets the "word"
 * slot so pre-Pass-31 callers keep working.
 */

type EditorRefMap = Record<OnlyOfficeEditorKind, OnlyOfficeEditorHandle | null>;

const refs: EditorRefMap = {
  word: null,
  cell: null,
  slide: null,
};

export function setEditorRef(kind: OnlyOfficeEditorKind, ref: OnlyOfficeEditorHandle | null): void {
  refs[kind] = ref;
}

export function getEditorRef(kind: OnlyOfficeEditorKind): OnlyOfficeEditorHandle | null {
  return refs[kind];
}

/**
 * Sprint 31 (A.4) — clear a kind slot only if the currently-registered
 * handle matches the one passed in. Used by hidden-tab cleanup so we
 * don't stomp another tab's registration when the active tab changes
 * across a re-render.
 *
 * Call sites: the wrapper components (xlsx-viewer-lazy, pptx-viewer,
 * doc-panel) own this — they gate `setEditorRef` on `isHidden` and
 * use this helper to release the slot when their tab becomes hidden,
 * leaving any other tab that has since claimed the slot intact.
 */
export function clearEditorRefIfMatches(
  kind: OnlyOfficeEditorKind,
  handle: OnlyOfficeEditorHandle | null
): void {
  if (refs[kind] === handle) {
    refs[kind] = null;
  }
}

/** Convenience: whichever editor is currently mounted in the right pane. */
export function getAnyEditorRef(): OnlyOfficeEditorHandle | null {
  return refs.word ?? refs.cell ?? refs.slide;
}

/* ── Backward-compat shims (pre-Pass-31 callers) ──────────────── */

export function setDocumentEditorRef(ref: OnlyOfficeEditorHandle | null): void {
  refs.word = ref;
}
