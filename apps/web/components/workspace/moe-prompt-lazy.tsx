"use client";

import dynamic from "next/dynamic";
import type { ComponentProps, ComponentType } from "react";
import type { MoePrompt as MoePromptComponent } from "./moe-prompt";

/**
 * Lazy wrapper for the Moe side panel.
 *
 * MoePrompt pulls in the SSE client + event rendering surface that
 * is only needed when the user actually opens the panel. We defer
 * the chunk so it doesn't bloat the initial workspace page.
 *
 * Typed via ComponentProps<typeof MoePromptComponent> so the lazy
 * wrapper's prop surface stays in sync with the underlying
 * component — when MoePrompt adds props (Pass 16 added containerRef),
 * consumers are type-checked against the real signature rather than
 * silently accepting anything.
 */
export const MoePrompt = dynamic(
  () => import("./moe-prompt").then((m) => ({ default: m.MoePrompt })),
  {
    ssr: false,
    loading: () => null,
  }
) as ComponentType<ComponentProps<typeof MoePromptComponent>>;
