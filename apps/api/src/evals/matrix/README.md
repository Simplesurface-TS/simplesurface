# Moe behavioral matrix

The matrix turns the [CONTRACT](../CONTRACT.md) into a checkable index. Each
**cell** is a surface × action × (state | failure-mode | tool-exit-code) that
the contract says a Moe run must honor; each cell points at the contract item
it asserts and carries a coverage status (`todo` → `red` → `covered`).

- **`cells.ts`** — the axes (`SURFACES`, `ACTIONS`, the 8 `STATES`, the 11
  `FAILURE_MODES`), the `MatrixCell` type, and the seeded `CELLS[]`. Metadata
  only — imports nothing from the runtime, changes no behavior.
- **`assert.ts`** — pure assertion helpers over `SseEvent[]` (the frames the
  frontend consumes). LOCK tests build event arrays and run these helpers.
- **`tool-exit-codes.test.ts`** (2c) — walks `src/registry-tools/` with the TS
  compiler API and fails the build when a `throw` / `{ ok: false }` code has no
  cell (`toolExitCodes`). Derives the failure-mode enumeration from the code so
  a hand-maintained list can't fall behind it (CONTRACT Layer 3b).
- **LOCK tests** (`*.test.ts`) — each pins CURRENT behavior for a priority cell;
  the chunk that fixes the underlying bug inverts the test.

## Status meaning

| status    | meaning                                                             |
| --------- | ------------------------------------------------------------------- |
| `todo`    | no LOCK test yet                                                    |
| `red`     | a LOCK test pins current (buggy) behavior; a later chunk inverts it |
| `covered` | a passing test asserts the target behavior                          |

## For Joshua

One command:

- `pnpm --filter @simplesurface/api matrix:status` — **free**, prints the
  coverage table (covered / red / todo). No API calls, no cost.

CI runs the structural + LOCK tests automatically on every PR into `main` (`pnpm test` +
the DB-integration job). (The paid `eval:provenance` command was removed with
`evals/provenance/`, 22 Oct 2026.)
