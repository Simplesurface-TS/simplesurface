# ADR-0006: Browser bundle budget — code-split heavy panels

- **Status**: accepted
- **Date**: 2026-04-15
- **Author**: CTPO

## Context

The first production build of `/workspace/[id]` shipped at **1.32 MB
First Load JS** (1.04 MB route-specific). The page is the entire
product surface for an analyst — every block type, ReactFlow, the
Plate document editor with ~15 plugin packages, the Moe side panel,
the Tiptap inline editors. All of it loaded synchronously on the
first paint, even though the analyst typically opens the doc panel
and the Moe panel zero-or-once per session.

That's a UX problem (slow first paint on the workspace, especially
on India-region connections we expect to serve), a money problem
(Cloud Run egress isn't free), and a maintenance problem (the
bundle keeps growing as we add features and there's no signal when
a new dependency is heavier than expected).

## Decision

1. **Lazy-load on-demand panels.** `DocPanel` and `MoePrompt`
   are imported via `next/dynamic` with `ssr: false` (both rely on
   browser-only APIs). They render `null` while loading. The chunks
   download in the background while the analyst is on the canvas,
   so opening the panel feels instant in practice but doesn't pay
   the cost on first paint.
2. **Bundle analyzer wired in.** `pnpm build:analyze` runs the
   production build with `@next/bundle-analyzer` enabled, producing
   visualizations under `.next/analyze/`. Off by default — only
   on-demand when investigating bundle drift.
3. **Bundle-size budget tracked in this ADR.** Workspace page First
   Load JS must stay **under 600 kB**. Crossing that line gets a
   discussion in this ADR (or an ADR-0006bis) before merging.

After this change:

- Workspace page First Load JS: **1.32 MB → 477 kB (-64%)**
- Workspace page route size: **1.04 MB → 200 kB (-81%)**

## Rationale

- **`next/dynamic` over manual `import()` calls.** Next.js auto-
  generates chunk boundaries, handles SSR opt-out, and gives us a
  loading state hook. Manual `import()` would work but reinvents
  the wheel.
- **`ssr: false` on both panels.** Plate touches `document` /
  `window` / `ResizeObserver` at module-evaluation time. Moe panel
  reads from the auth store on mount. Neither is meaningful to
  render server-side.
- **`loading: () => null`.** Both panels are collapsed by default.
  A skeleton would flash visible whenever the user toggles them
  open during a slow load — `null` is honest about "nothing here
  yet" and the panel pops in cleanly.
- **Bundle analyzer always available, never on by default.**
  Always-on analyze adds build minutes for zero benefit during
  routine builds. Env-gated keeps it free.

## Consequences

- New panels added in the future (e.g. an "Insights" panel, a
  "Sources" panel) follow the same lazy-load pattern by default.
  PR reviewers should flag any new top-level workspace import
  that pulls a heavy graph.
- The bundle budget belongs in CI as a hard gate (right now it's
  a manual review responsibility). Followup: add a Next.js
  bundle-size assertion script that fails CI if `/workspace/[id]`
  First Load JS exceeds the budget.
- Sentry / OpenTelemetry frontend should track Time to Interactive
  on the workspace page so we know whether the deferred chunks
  load fast enough in real conditions.
- Plate's plugin graph (~600 kB gzipped) is still the heaviest
  single chunk. Future work: investigate replacing plugins we
  don't use, or moving some Plate features into deeper lazy
  boundaries.

## Alternatives considered

- **Just use `loading.tsx` route segments.** Rejected. Loading
  segments only help with route transitions, not with deferring
  chunks within a single route.
- **Component-level lazy load every block type.** Rejected for
  now. Block components are small individually; the panels were
  the >80% chunk by mass. We can revisit if block code grows.
- **Server components for the panels.** Rejected. They're
  interactive editors, not server-renderable.
- **Manual webpack split-chunks tuning.** Rejected. Next handles
  this well for the dynamic-import pattern; tuning splitChunks
  manually invites bundling regressions on every Next upgrade.

## References

- `apps/web/components/workspace/doc-panel-lazy.tsx`
- `apps/web/components/workspace/moe-prompt-lazy.tsx`
- `apps/web/next.config.ts` (bundle-analyzer wiring)
- `apps/web/package.json` (`build:analyze` script)
