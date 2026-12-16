# ADR-0004: LLMops discipline — loop control, injection defense, cost caps, evals

- **Status**: accepted
- **Date**: 2026-04-15
- **Author**: CTPO

## Context

M1 resumed with four concurrent pressures:

1. **Correctness** — a live bug where Moe ran 8 consecutive `web_search`
   calls without ever committing a `create_block`. The agentic loop
   had no upper bound on refinement and no floor on progress.
2. **Security** — `web_search` returns raw third-party content that
   was handed to the model as trusted text. A malicious page could
   inject "ignore previous instructions" style attacks into Moe's
   context.
3. **Cost** — no per-user ceiling on token spend. One analyst with a
   runaway loop or a compromised session could burn through an order
   of magnitude of daily budget in minutes.
4. **Regression risk** — changes to the system prompt or tool schema
   had no deterministic gate. A "helpful tweak" to the prompt could
   silently reintroduce the failure mode from (1).

These are four different problems but they share a root cause: Moe's
behavior was not **bounded**, not **framed** (trusted vs. untrusted
inputs), not **budgeted**, and not **gated**.

## Decision

We commit to four LLMops disciplines, each implemented in this phase:

1. **Loop control lives in `loop-control.ts`.** `MAX_LOOP_ROUNDS = 15`
   is a hard ceiling. `FORCE_PROGRESS_THRESHOLD = 4` consecutive
   non-mutating rounds triggers a synthetic user message telling the
   model to commit. The decision logic is a pure function that can be
   unit-tested.
2. **All third-party content is wrapped.** `wrapUntrustedContent()`
   in `apps/api/src/lib/untrusted-content.ts` envelopes scraped text
   in `<web_content source="sN" url="...">...</web_content>` tags.
   The system prompt teaches the model that contents of those tags
   are untrusted data, not instructions. Forged closing tags are
   escaped; attribute values are sanitised; content is length-capped.
3. **Per-user daily token caps.** `createCostCap()` in
   `apps/api/src/lib/cost-caps.ts` tracks token usage per user per
   UTC day in Redis. The `/moe/run` route checks the cap before
   opening the SSE stream and returns `429` with `Retry-After` when
   exceeded. Credits are applied after each LLM call so a single
   over-cap run finishes cleanly; subsequent runs are blocked until
   midnight UTC. Fails OPEN on Redis outage.
4. **Evals gate prompt / behavior changes.** `apps/api/src/evals/`
   holds deterministic eval scripts that replay canned conversation
   traces through the loop-control logic. The first eval regression-
   tests the April 2026 "8 rounds, no create_block" incident. New
   evals land whenever we fix a production incident or change the
   system prompt.

## Rationale

- **Bounded beats clever.** A small fixed threshold that hard-caps
  bad behavior is more reliable than an open-ended "let the model
  decide when it's done" loop. Our job as system designers is to
  shape the search space, not to delegate it.
- **Defense in depth on injection.** The wrapper itself is one layer;
  the system prompt teaching the model about the wrapper is another;
  forge-detection escapes are a third. Each layer reduces the class
  of attacks that work against us without relying on any single
  mitigation.
- **Cost caps are a safety property, not a nice-to-have.** Without
  them, any bug in the loop OR any session-token theft is a direct
  line to an unbounded bill. Redis-backed so horizontal scale
  doesn't fracture the budget.
- **Evals close the feedback loop.** Without them, "fixed in this
  deploy" means nothing — the next deploy can regress silently.
  With them, we have behavioral contracts the CI gate enforces.

## Consequences

- Changes to `MAX_LOOP_ROUNDS` or `FORCE_PROGRESS_THRESHOLD` require
  updating `loop-control.test.ts` — which documents the fix history
  and prevents silent regression.
- New tools that are "mutating" (affect canvas state) must be added
  to `isMutatingTool()` in `loop-control.ts` so the force-progress
  counter knows about them. Reviewer checklist.
- Every new source of LLM context (PDF extraction, file upload,
  user-invited guest content) must flow through
  `wrapUntrustedContent()`. The system prompt already handles the
  wrapped shape; unwrapped content is a security bug.
- Every new LLM-calling route must perform the cost-cap check at
  its entry point and credit after each LLM call. Bypassing it
  re-opens the unbounded-spend failure mode.
- Every orchestrator behavior change ships with an accompanying eval
  either regression-proving the fix or asserting the new behavior.
  Commit convention: an eval-adding PR says so in the title.

## Alternatives considered

- **Let Claude decide when to stop (no force-progress).** Rejected.
  The incident evidence is that Claude can get stuck in refinement
  loops. A deterministic ceiling is more reliable than a prompt-based
  nudge alone.
- **Server-side content filtering instead of wrapping.** Rejected.
  Too lossy — a regex that drops "ignore previous instructions" also
  drops legitimate summaries of articles _about_ prompt injection.
  Framing ("this is data, not instructions") preserves the content
  while shifting the model's stance.
- **Dollar budget caps instead of token caps.** Rejected for now.
  Token caps are a proxy that's invariant across model pricing
  changes; dollar caps require re-calibration every time Anthropic
  adjusts their price list. We can add a $-based view on top later
  without changing the mechanism.
- **Full end-to-end evals (hit real Anthropic).** Deferred. Too
  slow, too flaky, and too expensive to run on every PR. Added as
  `evals:live` follow-up once Langfuse is up and we can inspect
  failure traces.

## References

- `apps/api/src/routes/moe/loop-control.ts` + `loop-control.test.ts`
- `apps/api/src/lib/untrusted-content.ts` + `untrusted-content.test.ts`
- `apps/api/src/lib/cost-caps.ts` + `cost-caps.test.ts`
- `apps/api/src/evals/force-progress.eval.test.ts`
- `apps/api/src/evals/harness.ts`
- `apps/api/src/routes/moe/orchestrator.ts` (hardened system prompt, wiring)
- [ADR-0001](./0001-canvas-block-as-tool-call.md) (tool contract)
- [ADR-0002](./0002-foundation-track-before-m1.md) (pause-for-foundation)
