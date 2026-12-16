"use client";

import { useEffect, useState } from "react";
import { sendKeyChip, type MoeSendMode } from "@/lib/moe-send-mode";

/** The same send-key chip as Moe's box: Enter, or Ctrl↵ (⌘↵ on a Mac). */
export function HomeSendKey({ mode }: { mode: MoeSendMode }) {
  const [apple, setApple] = useState(false);
  useEffect(() => {
    const nav = typeof navigator === "undefined" ? undefined : navigator;
    const platform = nav?.platform ?? "";
    const ua = nav?.userAgent ?? "";
    setApple(/Mac|iPhone|iPad|iPod/i.test(platform) || /Mac OS|iPhone|iPad/i.test(ua));
  }, []);
  return (
    <span
      data-testid="home-send-key"
      className="pointer-events-none absolute bottom-3.5 right-14 text-[10px] text-ink-light"
    >
      {sendKeyChip(mode, apple)}
    </span>
  );
}
