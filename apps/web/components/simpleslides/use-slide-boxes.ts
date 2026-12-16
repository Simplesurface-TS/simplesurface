"use client";

/**
 * Editing on the slide: the current slide's boxes, as the server measured its stored page (GET …/simpleslides/boxes),
 * asked again each time the slide is drawn again (a save of typed words, a change by Moe), so the targets follow the
 * words.
 *
 *   - "ready": boxes that belong to the page they were asked for (the editor's own reading of it, words.ts, matches
 *     theirs run by run). While the next ones are measured, these stay: the picture moved only as far as the words did.
 *   - "none": the server can't measure now (no renderer, down, or from before measuring), or its boxes don't match the
 *     page. The editor types in its list instead (phase 1), which always works.
 *   - "loading": nothing measured yet.
 *
 * An answer for an older drawing never replaces a newer one.
 */

import { useEffect, useRef, useState } from "react";
import type { SlideBoxes } from "@simplesurface/shared";
import { apiSlideBoxes } from "@/lib/api-simpleslides";
import { boxesMatch } from "./overlay";
import { wordRuns } from "./words";

type BoxesState =
  | { status: "loading" }
  | { status: "none" }
  | { status: "ready"; boxes: SlideBoxes; html: string };

export function useSlideBoxes(
  documentId: string,
  slide: { id: string; html: string },
  on: boolean
): BoxesState {
  const [state, setState] = useState<BoxesState>({ status: "loading" });
  const asked = useRef(0);
  const held = useRef(0);
  const { id, html } = slide;

  useEffect(() => {
    if (!on) return;
    const seq = ++asked.current;
    apiSlideBoxes(documentId, id)
      .then((r) => {
        // An older drawing's answer never replaces a newer one's.
        if (seq < held.current) return;
        const boxes = r?.boxes ?? null;
        if (boxes && boxesMatch(boxes, wordRuns(html))) {
          held.current = seq;
          setState({ status: "ready", boxes, html });
        } else setState((s) => (s.status === "ready" ? s : { status: "none" }));
      })
      .catch(() => setState((s) => (s.status === "ready" ? s : { status: "none" })));
  }, [documentId, id, html, on]);

  return state;
}
