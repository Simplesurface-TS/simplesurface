# ADR-0002: Pause feature work to land a foundation track before resuming M1

- **Status**: accepted
- **Date**: 2026-04-15
- **Author**: CTPO

## Context

Mid-M1, two operational incidents surfaced the cost of missing
foundations:

1. A deploy using the `:latest` image tag served stale code with a
   CORS bug for ~30 minutes before we noticed. The fix was a one-line
   CORS change, but the root cause was "our deploy pipeline allowed
   `:latest`."
2. The Moe orchestrator exhausted its agentic loop without calling
   `create_block` even once. We couldn't tell from logs alone whether
   the model was stuck or the dispatch was broken — no structured
   traces, no token usage, no latency data.

Beyond those, the pre-foundation state had:

- No GitHub Actions CI. Nothing gated PRs on typecheck/lint/build/test.
- No test framework. Zero tests for the Zod tool contracts that are
  the boundary between the orchestrator and the UI.
- No Prettier, weak ESLint. Style drift across the codebase.
- In-memory rate limiter that under-counts under horizontal scale.
- No observability stack — not Langfuse, not Sentry, not OTEL.
- No Architecture Decision Records, no deploy runbook.

Shipping M1 (and beyond) on top of this floor would keep producing
incidents of the same shape at a higher and higher cost.

## Decision

Pause M1 feature work. Land an always-on foundation track that gives
us: CI gates, test framework, observability, deploy hygiene, rate-limit
scale, schema migration pipeline, and docs discipline. Resume M1 only
once the floor is in place.

## Rationale

- The two recent incidents would have been caught by either CI
  (typecheck on PR) or observability (Langfuse trace showing no
  `create_block` span). Fixing them in isolation doesn't address the
  next incident of the same shape.
- Foundation work compounds: every future feature rides on the CI gate,
  every future Moe change shows up in Langfuse, every future deploy goes
  through the digest-pinned pipeline. The interest rate on doing this
  now vs. later is measured in months of compounded drag.
- The user ("zero time pressure, long-term robustness and scalability")
  explicitly prioritized this over shipping speed.

## Consequences

- M1's unshipped AI-verify chip and the `create_block` dispatch bug
  remain open while foundation work is in flight. Acceptable because
  both are low-severity (AI-verify is additive; the dispatch bug
  happens in an in-progress feature most users can't yet reach).
- New disciplines become load-bearing: every PR now has to pass the
  CI gate, every deploy has to go through `deploy/cloudbuild.yaml`,
  every block shape change has to ship with a migration step in
  `packages/shared/src/migrations/blocks.ts`.
- Future decisions get documented as ADRs in `docs/adr/`. This slows
  us a little per decision but pays back every time a new engineer or
  future-self asks "why did we pick X?"

## Alternatives considered

- **Finish M1 first, then foundation.** Rejected. The incident rate
  would compound; by the time we turned to foundation, M1 would have
  accumulated new landmines of its own.
- **Pick a subset (CI only, skip observability).** Rejected. The
  `create_block` dispatch bug is the most concrete evidence that we
  can't debug the orchestrator without traces; skipping OTEL means
  flying blind on M1's hardest problem.
- **Use managed services only (Sentry SaaS, Langfuse cloud).**
  Partially adopted. Sentry is SaaS (cheap, fast signal). Langfuse is
  self-hosted (data locality; the PRD commits to self-hosted
  observability). Redis is GCP Memorystore (managed, single-region).

## References

- `.github/workflows/ci.yml`
- `deploy/cloudbuild.yaml`
- `apps/api/src/lib/telemetry.ts`
- `apps/api/src/lib/logger.ts`
- `packages/shared/src/migrations/blocks.ts`
- `deploy/langfuse-setup.md`
