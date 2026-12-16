"use client";

import { useState } from "react";
import type { ReactNode } from "react";

/**
 * Progressive-disclosure expander. The broad, investor-friendly claim
 * stays visible; the precise mechanics live one click away behind a
 * "How it works ⌄" toggle. Uses the grid-rows 1fr/0fr trick for a
 * smooth, layout-correct height animation (no magic max-height).
 *
 * Ported from the landing-mini sandbox (2026-05-25).
 */
export function Drilldown({
  label = "How it works",
  openLabel = "Hide detail",
  children,
}: {
  label?: string;
  openLabel?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="group inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.16em] text-accent-cobalt hover:text-ink-black transition-colors cursor-pointer"
      >
        <span
          aria-hidden
          className="block w-5 h-px bg-accent-cobalt/50 group-hover:bg-ink-black/60 transition-colors"
        />
        <span>{open ? openLabel : label}</span>
        <span
          className={`transition-transform duration-300 ${open ? "rotate-180" : ""}`}
          aria-hidden
        >
          ⌄
        </span>
      </button>
      <div
        className={`grid transition-all duration-300 ease-out ${
          open ? "grid-rows-[1fr] opacity-100 mt-4" : "grid-rows-[0fr] opacity-0"
        }`}
      >
        <div className="overflow-hidden">{children}</div>
      </div>
    </div>
  );
}
