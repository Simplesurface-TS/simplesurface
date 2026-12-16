# ADR-0007: Product analytics via typed event catalog

- **Status**: accepted
- **Date**: 2026-04-15
- **Author**: CTPO

## Context

We have backend observability (pino + OpenTelemetry → Langfuse) for
"how does the system run." We don't have **product analytics** for
"how do users interact with the product" — funnel completion,
feature usage, retention, time-to-value. The two are different
disciplines: dev observability optimises for incidents and
performance; product analytics optimises for understanding and
prioritising features.

Without product analytics we're guessing at:

- Which block types analysts actually create
- How often Moe runs vs. how often analysts use the editor directly
- Where users drop off in onboarding
- Which workspaces are active vs. abandoned

We'd rather not build M3+ blind.

## Decision

A typed product-analytics layer wrapping `posthog-js`:

- **One enum-shaped event catalog** in `apps/web/lib/analytics.ts`.
  Adding an event means editing the discriminated union in one
  place. Compile-time enforcement that `track(name, props)` matches
  the catalog — no string typos, no shape drift.
- **PostHog as the backend.** OSS, self-hostable, generous SaaS
  free tier, well-typed SDK. We start on the EU SaaS
  (`https://eu.i.posthog.com`) and migrate to self-host once we
  have >1 dev using the dashboard daily.
- **Off by default.** Activates only when `NEXT_PUBLIC_POSTHOG_KEY`
  is set at build time. No key = every `track()` call is a typed
  no-op. Local dev and PR previews stay silent.
- **Opt-in by user.** PostHog's `opt_out_capturing_by_default: true`
  means anonymous visitors aren't tracked at all. We call
  `identifyUser` only after a successful sign-in, which both
  identifies them and opts them in.
- **Explicit page tracking.** `autocapture: false` and we route
  pageviews through `trackPageview` rather than relying on
  PostHog's implicit click capture. The catalog is the single
  source of truth.

## Rationale

- **Typed events catch a whole class of bug at compile time.** The
  alternative — string event names sprinkled through the codebase
  — drifts within a quarter and the dashboard fills with
  `MoeRunStarted` vs. `moe_run_started` vs. `moerun_started`.
- **Privacy first.** Default-opt-out means we never track an
  anonymous user without their action. We never include block
  content in events. Email goes in identify so funnels work, but
  no other PII in event properties.
- **PostHog over Mixpanel.** Self-hostable when we want it,
  cheaper at our expected scale, and the SDK's TypeScript story
  is solid. We can migrate later if needed because the catalog
  is a thin abstraction.
- **Dynamic-imported SDK.** The PostHog client is `import("posthog-js")`
  inside `initAnalytics`, so it never lands in the initial bundle.
  Adds ~30 kB to a deferred chunk only if the user is on a build
  with the key set.

## Consequences

- New events go into the catalog, not as inline strings. PR
  reviewers reject inline event names.
- Dashboards reference catalog event names. When we deprecate an
  event, we remove it from the catalog only after dashboards have
  migrated to a successor — which means deprecation is visible
  rather than silent.
- We need to wire `initAnalytics()` + `identifyUser()` at the
  app shell level (root layout / auth flow) so events fire from
  any signed-in screen. Followup task in this session.
- Backlog item: agree event names with PM before the first analyst
  beta. Current catalog is a starting point, not a final contract.
- Future: per-user analytics opt-out toggle in account settings,
  surfaced once we have non-team users.

## Alternatives considered

- **Mixpanel SaaS.** Rejected — closed-source, not self-hostable,
  and our cost projections were ~3× PostHog at our 12-month
  scale.
- **Plain Google Analytics 4.** Rejected — the data model
  (sessions, screens) is built for marketing sites, not for
  product analytics inside an authenticated app.
- **Build it ourselves.** Rejected — we'd reinvent funnels,
  cohorts, retention curves, and dashboarding. PostHog's free
  tier covers the next year of usage.
- **Mix telemetry types into the OTEL pipeline.** Rejected — the
  audiences are different (engineers vs. PM), the retention
  policies are different (90 days vs. 24 months), and the
  query patterns are different (traces vs. funnels). Conflating
  them serves neither well.

## References

- `apps/web/lib/analytics.ts` (catalog + provider)
- `apps/web/lib/analytics.test.ts`
- `apps/web/.env.example` (NEXT_PUBLIC_POSTHOG_KEY documentation)
