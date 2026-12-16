"use client";

/**
 * The foot of the editor's three whole-document values (the word count, "N parts new since you last looked" and the
 * plan bar "k of n parts have material"), worked out together and off the keystroke.
 *
 * Each used to be worked out on every change, each from its own copy of the whole document as JSON: about 25–30 ms of
 * script per key in a 6,555-word simpledoc (18 Nov curation investigation), so typing in a long document lagged. Now
 * one copy serves all three, and it is made only once typing pauses (or every couple of seconds of steady typing), in
 * the browser's idle time. A change that only sets a block's attributes (Keep, Mark as seen) shows at once: it is a
 * click, not a key, and the bar should answer it. So does the simpledoc arriving in an empty editor.
 */
import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import { wordCount, type SimpleDocJSON } from "@simplesurface/simpledoc";
import { newPartsCount, planState, type PlanState } from "./filing-marks";

type PMNode = Editor["state"]["doc"];
type Transaction = Editor["state"]["tr"];

interface DocStats {
  /** Words, as Moe counts the simpledoc (@simplesurface/simpledoc `wordCount`). */
  words: number;
  /** Parts holding blocks Moe filed that the analyst has not looked at. */
  fresh: number;
  plan: PlanState;
}

/** How long typing must pause before the values are worked out again. */
export const SETTLE_MS = 400;
/** The longest the values wait while typing goes on without a pause. */
export const MAX_WAIT_MS = 2_000;
/** How long the browser may hold the work for idle time once it is due. */
const IDLE_TIMEOUT_MS = 500;

const cache = new WeakMap<PMNode, DocStats>();

/** The three values for the editor's document now: one JSON copy of it, once per document state. */
export function docStatsOf(editor: Pick<Editor, "state" | "getJSON">): DocStats {
  const doc = editor.state.doc;
  const hit = cache.get(doc);
  if (hit) return hit;
  const json = editor.getJSON();
  const stats: DocStats = {
    words: wordCount(json as SimpleDocJSON),
    fresh: newPartsCount(json),
    plan: planState(json),
  };
  cache.set(doc, stats);
  return stats;
}

const sameStats = (a: DocStats | null, b: DocStats) =>
  !!a &&
  a.words === b.words &&
  a.fresh === b.fresh &&
  a.plan.total === b.plan.total &&
  a.plan.filled === b.plan.filled;

/** Whether a transaction replaced any content (typing, a paste, a remote edit), rather than only setting attributes. */
function replacesContent(tr: Transaction): boolean {
  for (const map of tr.mapping.maps) {
    let any = false;
    map.forEach(() => {
      any = true;
    });
    if (any) return true;
  }
  return false;
}

type IdleWindow = {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
};

/**
 * The editor's {@link DocStats}, worked out when the editor arrives, at once after a change of attributes only, and
 * otherwise after typing settles (see {@link SETTLE_MS}, {@link MAX_WAIT_MS}). Null without an editor.
 */
export function useDocStats(editor: Editor | null): DocStats | null {
  const [stats, setStats] = useState<DocStats | null>(() =>
    editor && !editor.isDestroyed ? docStatsOf(editor) : null
  );

  useEffect(() => {
    if (!editor) {
      setStats(null);
      return;
    }
    const w = (typeof window === "undefined" ? {} : window) as IdleWindow;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let idle: number | undefined;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    /** When the oldest change not yet counted was made (0: none waiting). */
    let waitingSince = 0;
    /** The last values worked out were for an empty document (the editor before the simpledoc has loaded). */
    let empty = true;

    const cancel = () => {
      clearTimeout(timer);
      clearTimeout(idleTimer);
      if (idle !== undefined) w.cancelIdleCallback?.(idle);
      timer = idleTimer = idle = undefined;
    };
    const run = () => {
      cancel();
      waitingSince = 0;
      if (editor.isDestroyed) return;
      const next = docStatsOf(editor);
      empty = next.words === 0 && next.plan.total === 0;
      setStats((prev) => (sameStats(prev, next) ? prev : next));
    };
    const whenIdle = () => {
      timer = undefined;
      if (w.requestIdleCallback) idle = w.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
      else idleTimer = setTimeout(run, 0);
    };
    const schedule = () => {
      const now = Date.now();
      if (!waitingSince) waitingSince = now;
      if (idle !== undefined || idleTimer !== undefined) return;
      clearTimeout(timer);
      timer = setTimeout(
        whenIdle,
        Math.max(0, Math.min(SETTLE_MS, waitingSince + MAX_WAIT_MS - now))
      );
    };
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      // The simpledoc arriving (an empty document filled) is counted at once, so the bar never shows "0 words" first.
      if (replacesContent(transaction) && !empty) schedule();
      else run();
    };

    run();
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
      cancel();
    };
  }, [editor]);

  return stats;
}
