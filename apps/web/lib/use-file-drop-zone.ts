"use client";

/**
 * A drop zone for files from the analyst's computer (the empty document panel, the sidebar).
 *
 * - Only real file drags count: `dataTransfer.types` has "Files". (The sidebar's own document rows are no longer
 *   draggable, so nothing inside the app starts a drag that could light it up.)
 * - dragenter/dragleave fire for every child the pointer crosses, so a counter (not a boolean) decides when the
 *   pointer has really left; the highlight doesn't flicker.
 * - Review S-4: the counter alone can stick. A file dragged from the desktop never fires `dragend` in the page,
 *   a drop outside the window fires nothing, and an element removed mid-drag never gets its `dragleave`. The
 *   browser sends `dragover` continuously while a drag is over the zone, so the highlight also clears once
 *   DRAG_IDLE_MS pass with no `dragover`; and on drop, Escape and the window losing focus.
 */

import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";

/**
 * No `dragover` for this long means the drag has left (or ended somewhere we can't hear). Not 200 ms: while the
 * pointer is held still the HTML spec has browsers repeat `dragover` only every 350 ms (plus or minus 200 ms),
 * so anything under ~550 ms would blink the highlight off and on during a still hover.
 */
export const DRAG_IDLE_MS = 600;

export function isFileDrag(dataTransfer: DataTransfer | null | undefined): boolean {
  return Array.from(dataTransfer?.types ?? []).includes("Files");
}

export interface FileDropZone {
  dragging: boolean;
  handlers: {
    onDragEnter: (e: DragEvent<HTMLElement>) => void;
    onDragOver: (e: DragEvent<HTMLElement>) => void;
    onDragLeave: (e: DragEvent<HTMLElement>) => void;
    onDrop: (e: DragEvent<HTMLElement>) => void;
  };
}

export function useFileDropZone({
  onFiles,
  enabled = true,
}: {
  onFiles: (files: File[]) => void;
  enabled?: boolean;
}): FileDropZone {
  const [dragging, setDragging] = useState(false);
  const depthRef = useRef(0);
  const idleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;

  const reset = useCallback(() => {
    depthRef.current = 0;
    if (idleRef.current) clearTimeout(idleRef.current);
    idleRef.current = null;
    setDragging(false);
  }, []);

  /** Re-armed on every dragenter/dragover: when they stop arriving, the drag is gone. */
  const armIdle = useCallback(() => {
    if (idleRef.current) clearTimeout(idleRef.current);
    idleRef.current = setTimeout(reset, DRAG_IDLE_MS);
  }, [reset]);

  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") reset();
    };
    window.addEventListener("dragend", reset);
    window.addEventListener("drop", reset);
    window.addEventListener("blur", reset);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("dragend", reset);
      window.removeEventListener("drop", reset);
      window.removeEventListener("blur", reset);
      window.removeEventListener("keydown", onKey);
    };
  }, [dragging, reset]);

  useEffect(() => {
    if (!enabled) reset();
  }, [enabled, reset]);

  useEffect(
    () => () => {
      if (idleRef.current) clearTimeout(idleRef.current);
    },
    []
  );

  const onDragEnter = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!enabled || !isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      depthRef.current += 1;
      setDragging(true);
      armIdle();
    },
    [enabled, armIdle]
  );
  const onDragOver = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!enabled || !isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      // A dragover after the idle reset (the pointer never left) lights it again.
      setDragging(true);
      armIdle();
    },
    [enabled, armIdle]
  );
  const onDragLeave = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!enabled || !isFileDrag(e.dataTransfer)) return;
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0) reset();
    },
    [enabled, reset]
  );
  const onDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!enabled || !isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      reset();
      const files = Array.from(e.dataTransfer.files ?? []);
      if (files.length > 0) onFilesRef.current(files);
    },
    [enabled, reset]
  );

  return { dragging, handlers: { onDragEnter, onDragOver, onDragLeave, onDrop } };
}
