/**
 * Typed product-analytics layer for Blitz.
 *
 * Wraps posthog-js with a strict event catalog so we can't ship
 * misspelled event names or drift property shapes over time.
 *
 * Activation: requires NEXT_PUBLIC_POSTHOG_KEY at build time.
 * Without it, every `track()` call is a typed no-op — no SDK loaded,
 * no requests, no console noise. Local dev stays quiet.
 *
 * Privacy:
 *
 *   - We never send block content, user PII beyond what's already
 *     in the JWT (user id, email — both are intentional identity
 *     properties for funnel analysis).
 *   - We use PostHog's `opt_out_capturing_by_default: true` and
 *     opt-in explicitly when the user signs in. This makes the
 *     anonymous-visitor path zero-tracking by default.
 *   - Self-hostable: NEXT_PUBLIC_POSTHOG_HOST overrides the default
 *     SaaS endpoint when we stand up our own PostHog instance.
 */

import type { PostHog } from "posthog-js";

/**
 * The complete event catalog.
 *
 * Add new events here, never inline at the call site. The TS
 * type system enforces that `track(name, props)` matches one of
 * these definitions.
 */
export type AnalyticsEvent =
  | { name: "workspace_opened"; props: { workspaceId: string } }
  | {
      name: "moe_run_started";
      props: { workspaceId: string; promptLength: number; triggerKind: "panel" | "block" };
    }
  | {
      name: "moe_run_completed";
      props: {
        workspaceId: string;
        runId: string;
        roundsUsed: number;
        sourcesCollected: number;
        // Sprint 12.5g: `sawMutation` removed. Mutations were
        // retired with the create_block/write_to_* tool surface;
        // chat-only Moe never reports a mutation. Analytics
        // consumers that gated on this field treat it as absent.
        durationMs: number;
      };
    }
  | {
      name: "moe_run_failed";
      props: { workspaceId: string; runId: string; errorCategory: string };
    }
  | {
      name: "block_created";
      props: {
        workspaceId: string;
        kind: "text" | "table" | "note" | "researchPrompt" | "file" | "group";
        source: "user" | "moe" | "template" | "paste";
      };
    }
  | { name: "document_opened"; props: { workspaceId: string } }
  | { name: "template_applied"; props: { workspaceId: string; templateId: string } }
  | {
      name: "ai_verify_chip_dismissed";
      props: { workspaceId: string; blockId: string };
    };

type EventName = AnalyticsEvent["name"];
type PropsFor<N extends EventName> = Extract<AnalyticsEvent, { name: N }>["props"];

let posthogClient: PostHog | null = null;
let initialised = false;

/**
 * Initialize the PostHog client. Safe to call multiple times —
 * later calls are no-ops. Should be invoked once from a top-level
 * client component (e.g. the root layout's client wrapper).
 */
export async function initAnalytics(): Promise<void> {
  if (typeof window === "undefined") return;
  if (initialised) return;
  initialised = true;

  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    // Quiet by design: no key = product analytics is not configured
    // for this environment. Local dev and PR previews stay silent.
    return;
  }

  // Dynamic-import so posthog-js is never in the initial bundle.
  // Adds ~30 kB to the deferred chunk; it stays out of First Load JS.
  const mod = await import("posthog-js");
  posthogClient = mod.default;

  posthogClient.init(key, {
    api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://eu.i.posthog.com",
    capture_pageview: false, // we route page events explicitly, see trackPageview
    capture_pageleave: true,
    autocapture: false, // event catalog only — no implicit click capture
    opt_out_capturing_by_default: true,
    persistence: "localStorage+cookie",
    disable_session_recording: true, // turn on per-session if we need it
  });
}

/**
 * Bind analytics to a signed-in user. Opts the session in to
 * tracking and identifies them for funnel analysis. Idempotent.
 */
export function identifyUser(userId: string, email: string): void {
  if (!posthogClient) return;
  posthogClient.opt_in_capturing();
  posthogClient.identify(userId, { email });
}

/**
 * Clear the analytics identity (e.g. on logout). Future events
 * will be anonymous until `identifyUser` is called again.
 */
export function resetAnalytics(): void {
  if (!posthogClient) return;
  posthogClient.reset();
  posthogClient.opt_out_capturing();
}

/**
 * Track a typed event. Compile-time enforced — you can't pass
 * an event name that isn't in the AnalyticsEvent catalog, and
 * the props object must match the named event's shape exactly.
 */
export function track<N extends EventName>(name: N, props: PropsFor<N>): void {
  if (!posthogClient) return;
  posthogClient.capture(name, props as Record<string, unknown>);
}

/**
 * Track a page view. Called from a Next-router-aware effect at
 * the layout level. We model pageviews explicitly rather than
 * relying on PostHog's autocapture so the catalog stays the
 * single source of truth.
 */
export function trackPageview(path: string): void {
  if (!posthogClient) return;
  posthogClient.capture("$pageview", { path });
}

/**
 * Test hook: synchronous accessor for whether analytics is live.
 * Useful for UI like "Privacy: tracking enabled" badges.
 */
export function isAnalyticsActive(): boolean {
  return Boolean(posthogClient);
}
