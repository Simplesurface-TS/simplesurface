/**
 * Wave 1 (Club U1.5) — copy + icon registry for the EmptyState primitive.
 *
 * Each entry in this map is the canonical empty-state copy for one
 * surface. Surfaces opt in by importing the relevant key and passing
 * the entry to <EmptyState />:
 *
 *   import { EmptyState } from "@simplesurface/ui";
 *   import { EMPTY_STATE_VARIANTS } from "@/lib/empty-state-variants";
 *   <EmptyState {...EMPTY_STATE_VARIANTS.canvas} />
 *
 * Centralising the copy here means a copy edit is a one-liner and
 * every surface stays in lockstep. The component is NOT mounted in
 * any surface in Wave 1; Wave 2 will replace each surface's ad-hoc
 * empty state with this primitive + its config entry.
 */

import { LayoutGrid, MessageSquare, History, Sparkles, Coins, FolderOpen } from "lucide-react";
import type { LucideIcon } from "lucide-react";

interface EmptyStateVariant {
  icon: LucideIcon;
  title: string;
  description: string;
}

export const EMPTY_STATE_VARIANTS = {
  canvas: {
    icon: LayoutGrid,
    title: "Empty canvas",
    description: "Drag a block in or ask Moe to spin one up.",
  },
  chat: {
    icon: MessageSquare,
    title: "Start a conversation",
    description: "Ask anything. Moe will route it to the right skill or just answer.",
  },
  history: {
    icon: History,
    title: "No runs yet",
    description: "Skill runs and conversations will appear here once you start.",
  },
  skills: {
    icon: Sparkles,
    title: "No skills available",
    description: "Skills appear here as they're added to your workspace.",
  },
  spend: {
    icon: Coins,
    title: "No spend recorded yet",
    description: "Cost per run shows up here as you use Moe.",
  },
  workspaces: {
    icon: FolderOpen,
    title: "No workspaces yet",
    description: "Create your first workspace to get started.",
  },
} as const satisfies Record<string, EmptyStateVariant>;

export type EmptyStateVariantKey = keyof typeof EMPTY_STATE_VARIANTS;
