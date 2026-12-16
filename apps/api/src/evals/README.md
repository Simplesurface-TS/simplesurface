# Moe evals

- **[CONTRACT.md](./CONTRACT.md)** — the behavioral contract: 18 product tenets,
  the Layer-1 provenance guarantees, the 8 run states, the 11 failure modes, and
  known debt (a–f) with file pointers. The single source of truth for what a Moe
  run must guarantee.
- **`matrix/`** — surface×action×state×failure LOCK cells + assertion helpers
  that pin current behavior; each behavior-changing chunk flips a named cell.
  See `matrix/README.md` for the (free) `matrix:status` command and the
  flag ↔ LOCK-cell map.

These live in the API workspace (not a separate `evals/` workspace) so they
share the API's test runner and can import internal modules directly.

## When to add a new eval

- After fixing a production incident — add a regression eval that would have
  caught it.
- Before merging a system-prompt change — add an eval that locks in the expected
  behavior with the new prompt (so a future edit can't silently regress it).
- When shipping a new tool — add an eval covering the happy path.

## When NOT to add an eval

- Unit-level logic belongs in `*.test.ts` next to the code (`loop-control`,
  `untrusted-content`, `cost-caps` all have traditional unit tests).
- Tests that require calling the real Anthropic API belong in a separate
  `evals:live` suite (deferred until Langfuse is up so we can inspect failures).
