"use client";

/**
 * Spreadsheet viewer / editor — Pass 31.
 *
 * Post-Univer retirement, Blitz spreadsheets render through the same
 * OnlyOffice iframe as docs and slides. The `-lazy` suffix is kept in
 * the filename for historic compatibility with the doc-panel import
 * path, but there's nothing lazy about it anymore.
 *
 * On mount we publish our OnlyOffice handle to the module-scope editor
 * ref registry under the "cell" slot so Moe's `write_to_sheet` tool
 * dispatch can reach the live editor without prop-drilling.
 */

import { useCallback, useRef } from "react";
import { setEditorRef } from "@/lib/document-editor-ref";
import { OnlyOfficeEditor, type OnlyOfficeEditorHandle } from "./onlyoffice-editor";

export interface XlsxViewerProps {
  fileId: string;
  fileName: string;
  workspaceId: string;
  /**
   * Sprint 31 (A.2 multi-mount): when true the wrapper passes through
   * to OnlyOfficeEditor, which then runs no editor (it lets go of one
   * it had a few seconds after the tab is hidden) and skips editor-ref
   * registration. Used by the doc-panel's off-screen mounts — inactive
   * live tabs render at `position:absolute; left:-200vw`, and they shouldn't claim
   * the active "cell" slot in the editor-ref registry while hidden.
   */
  isHidden?: boolean;
}

export function XlsxViewer({ isHidden, ...props }: XlsxViewerProps) {
  const handleRef = useRef<OnlyOfficeEditorHandle | null>(null);

  // Sprint 31 (A.2): only register with the editor-ref registry when
  // this mount is the visible one. An off-screen mount writing to the
  // "cell" slot would clobber the active tab's handle, breaking Moe's
  // write_to_sheet routing.
  const refCallback = useCallback(
    (handle: OnlyOfficeEditorHandle | null) => {
      handleRef.current = handle;
      if (!isHidden) setEditorRef("cell", handle);
    },
    [isHidden]
  );

  // Sprint 17.5.1-fix — the floating fullscreen overlay that lived
  // here is retired. Same rationale as pptx-viewer.tsx: the unified
  // doc-panel chrome owns the fullscreen + close affordances for all
  // four viewer kinds, so analysts get one consistent UI.
  //
  // `hideHeader` matches doc-panel.tsx's docx branch — the doc-panel's
  // unified chrome already shows the file-name + title-edit + save
  // status strip, so the OnlyOfficeEditor's own internal cream
  // file-name strip is redundant and renders as a visible duplicate
  // above the spreadsheet. Pre-fix: xlsx had THREE strips above content
  // (Blitz dark + OnlyOfficeEditor cream + green ONLYOFFICE toolbar)
  // while docx had TWO (Blitz dark + blue ONLYOFFICE toolbar).
  return (
    <OnlyOfficeEditor ref={refCallback} {...props} kind="cell" hideHeader isHidden={isHidden} />
  );
}
