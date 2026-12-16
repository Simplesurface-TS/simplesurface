"use client";

/**
 * Presentation viewer / editor — Pass 31.
 *
 * All three editor kinds (word/cell/slide) share the unified
 * OnlyOfficeEditor. This wrapper additionally registers the live
 * OnlyOffice handle with the module-scope editor-ref registry under
 * the "slide" slot so Moe's `write_to_slide` tool dispatch can reach
 * the active deck.
 */

import { useCallback, useRef } from "react";
import { setEditorRef } from "@/lib/document-editor-ref";
import { OnlyOfficeEditor, type OnlyOfficeEditorHandle } from "./onlyoffice-editor";

export interface PptxViewerProps {
  fileId: string;
  fileName: string;
  workspaceId: string;
  /**
   * Sprint 31 (A.2 multi-mount): when true the wrapper passes through
   * to OnlyOfficeEditor, which then runs no editor (it lets go of one
   * it had a few seconds after the tab is hidden) and skips editor-ref
   * registration. Used by the doc-panel's off-screen mounts — inactive
   * live tabs render at `position:absolute; left:-200vw`, and they shouldn't claim
   * the active "slide" slot in the editor-ref registry while hidden.
   */
  isHidden?: boolean;
}

export function PptxViewer({ isHidden, ...props }: PptxViewerProps) {
  const handleRef = useRef<OnlyOfficeEditorHandle | null>(null);

  // Sprint 31 (A.2): only claim the "slide" registry slot when visible.
  // See xlsx-viewer-lazy.tsx for the full rationale.
  const refCallback = useCallback(
    (handle: OnlyOfficeEditorHandle | null) => {
      handleRef.current = handle;
      if (!isHidden) setEditorRef("slide", handle);
    },
    [isHidden]
  );

  // Sprint 17.5.1-fix — the floating fullscreen overlay that lived
  // here is retired. The unified doc-panel chrome above this viewer
  // now owns the fullscreen + close affordances for all four viewer
  // kinds (Word/PDF/PPT/Excel), so analysts get the same UI on every
  // artifact. OnlyOffice still owns its own toolbar inside the iframe.
  //
  // `hideHeader` matches doc-panel.tsx's docx branch — the doc-panel's
  // unified chrome already shows the file-name + title-edit + save
  // status strip, so the OnlyOfficeEditor's own internal cream
  // file-name strip is redundant and renders as a visible duplicate
  // above the slides. Pre-fix: pptx had THREE strips above content
  // (Blitz dark + OnlyOfficeEditor cream + red ONLYOFFICE toolbar)
  // while docx had TWO (Blitz dark + blue ONLYOFFICE toolbar).
  return (
    <OnlyOfficeEditor ref={refCallback} {...props} kind="slide" hideHeader isHidden={isHidden} />
  );
}
