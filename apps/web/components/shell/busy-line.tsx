"use client";

/**
 * Collaboration S2: the shell's one line while the server asks the app to wait (lib/busy-store.ts). The words are
 * copy:collab.LINES `busy` (the Bench's), fetched only while the line shows; {{count}} is the seconds left, counted
 * down. Gone when the wait ends. Nothing else on the page changes: readers keep what they show and ask again then.
 */

import { useEffect, useState } from "react";
import { COLLAB_LINES_DEFAULT } from "@simplesurface/shared";
import { useBusyStore } from "@/lib/busy-store";
import { fillLine, useCollabLines } from "@/lib/collab/use-collab";

export function BusyLine() {
  const until = useBusyStore((s) => s.until);
  const clear = useBusyStore((s) => s.clear);
  const [now, setNow] = useState(() => Date.now());
  const busy = until !== null && until > now;
  const lines = useCollabLines(busy);

  useEffect(() => {
    if (until === null) return;
    setNow(Date.now());
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (n >= until) {
        clearInterval(t);
        clear();
      }
    }, 1000);
    return () => clearInterval(t);
  }, [until, clear]);

  if (!busy) return null;
  const seconds = Math.max(1, Math.ceil((until - now) / 1000));
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="busy-line"
      className="bg-paper-parchment px-4 py-1.5 text-center text-xs text-ink-dark"
    >
      {fillLine(lines.busy ?? COLLAB_LINES_DEFAULT.busy, { count: seconds })}
    </div>
  );
}
