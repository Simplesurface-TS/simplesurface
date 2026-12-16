"use client";

import { SWITCHER_COPY } from "@/lib/home/home-copy";

/** A calm pulse ring: Moe is working in this workspace (the switcher's Recent and All workspaces). */
export function WorkingMark() {
  return (
    <span
      className="relative ml-auto inline-flex h-2 w-2 shrink-0"
      title={SWITCHER_COPY.working}
      data-testid="switcher-working"
    >
      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent-amber opacity-60 motion-reduce:animate-none" />
      <span className="relative inline-flex h-2 w-2 rounded-full border-[1.5px] border-accent-amber-dark" />
      <span className="sr-only">{SWITCHER_COPY.working}</span>
    </span>
  );
}
