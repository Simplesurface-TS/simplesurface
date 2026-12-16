"use client";

/**
 * The chat's tier ("casual" | "serious"): which model set a chat runs on. The server owns what each means
 * (GET /moe/tiers: names, models, cost, speed); the web only holds the two ids, the `$` / `$$` marks, and the
 * user's last pick.
 */

import { apiFetch } from "@/lib/api";

export type MoeTier = "casual" | "serious";
export const MOE_TIERS: readonly MoeTier[] = ["casual", "serious"];
export const DEFAULT_MOE_TIER: MoeTier = "casual";

/** What each tier is marked with on the switch. */
export const TIER_MARKS: Record<MoeTier, string> = { casual: "$", serious: "$$" };

export const isMoeTier = (v: unknown): v is MoeTier => v === "casual" || v === "serious";

const KEY = "blitz:moe-tier-v1";

/** The tier the user picked last, else the default. Storage may be blocked: then the default. */
export function loadLastTier(): MoeTier {
  if (typeof window === "undefined") return DEFAULT_MOE_TIER;
  try {
    const raw = window.localStorage.getItem(KEY);
    return isMoeTier(raw) ? raw : DEFAULT_MOE_TIER;
  } catch {
    return DEFAULT_MOE_TIER;
  }
}

export function saveLastTier(tier: MoeTier): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(KEY, tier);
  } catch {
    /* storage blocked: the pick just will not be remembered */
  }
}

/** One tier as GET /moe/tiers describes it (apps/api routes/moe/tiers.ts). */
export interface TierInfo {
  id: MoeTier;
  label: string;
  models: { role: string; name: string }[];
  cost: string;
  speed: string;
}

let cached: Promise<TierInfo[]> | null = null;

/** The tiers' descriptions, fetched once per page load. A failed or odd answer is an empty list (the switch still works). */
export function fetchTierInfo(): Promise<TierInfo[]> {
  if (!cached) {
    cached = apiFetch<{ tiers?: TierInfo[] }>("/moe/tiers")
      .then((r) => (Array.isArray(r?.tiers) ? r.tiers.filter((t) => isMoeTier(t?.id)) : []))
      .catch(() => {
        cached = null;
        return [];
      });
  }
  return cached;
}

/** For tests: forget the fetched descriptions. */
export function resetTierInfoCache(): void {
  cached = null;
}
