"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** How close to the bottom (px) still counts as "at the bottom". */
export const FOLLOW_BOTTOM_PX = 80;

/**
 * The chat thread's follow-the-bottom behaviour.
 *
 * - Reader at (or within FOLLOW_BOTTOM_PX of) the bottom: new content keeps the view at the bottom.
 * - Reader scrolled up: nothing moves their view. When something new arrives, `showJump` turns on so the panel can
 *   offer "Jump to latest"; it turns off by itself when they scroll back to the bottom.
 * - `followNow()` (a send) puts the reader back at the bottom: the next update scrolls down and the button hides.
 * - `resetKey` (the open chat) changing starts at the bottom again, so a freshly opened chat lands on its latest
 *   message.
 *
 * It scrolls the thread's own scroll box (`scrollTop`), never `scrollIntoView`, which would also scroll every
 * ancestor and move the whole panel or page.
 *
 * `trigger` is anything that changes when the thread is touched (the messages array). `signature` is a short string
 * that changes only when something new is visibly there (so a re-read of the same thread does not offer a jump).
 */
export function useFollowBottom({
  scrollRef,
  trigger,
  signature,
  streaming,
  resetKey,
}: {
  scrollRef: RefObject<HTMLElement | null>;
  trigger: unknown;
  signature: string;
  streaming: boolean;
  resetKey: string | null;
}) {
  const followRef = useRef(true);
  const lastSignatureRef = useRef(signature);
  const [showJump, setShowJump] = useState(false);

  // Declared before the follow effect, so a new chat is at the bottom before its messages arrive. A brand-new chat
  // getting its id while its first answer streams (null -> id) is the same chat, not a switch: the reader who has
  // scrolled up since sending stays where they are.
  const previousKeyRef = useRef(resetKey);
  const streamingRef = useRef(streaming);
  streamingRef.current = streaming;
  useEffect(() => {
    const previous = previousKeyRef.current;
    previousKeyRef.current = resetKey;
    if (previous === null && resetKey !== null && streamingRef.current) return;
    followRef.current = true;
    lastSignatureRef.current = "";
    setShowJump(false);
  }, [resetKey]);

  useEffect(() => {
    const el = scrollRef.current;
    const changed = signature !== lastSignatureRef.current;
    lastSignatureRef.current = signature;
    if (followRef.current) {
      if (el) el.scrollTop = el.scrollHeight;
      setShowJump(false);
      return;
    }
    if (changed) setShowJump(true);
  }, [scrollRef, trigger, signature, streaming]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_BOTTOM_PX;
    followRef.current = atBottom;
    if (atBottom) setShowJump(false);
  }, [scrollRef]);

  /** The reader sent something: the next update brings the view to the bottom. */
  const followNow = useCallback(() => {
    followRef.current = true;
    setShowJump(false);
  }, []);

  const jumpToLatest = useCallback(() => {
    followRef.current = true;
    setShowJump(false);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [scrollRef]);

  return { showJump, onScroll, followNow, jumpToLatest };
}
