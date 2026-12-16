# ADR-0003: Version canvas-block data and migrate on read

- **Status**: accepted
- **Date**: 2026-04-15
- **Author**: CTPO

## Context

Canvas blocks persist as JSONB payloads inside the `blocks.data`
column. The shape of each payload is a discriminated union keyed by
`data.type`. Drizzle ORM handles the relational schema, but nothing
enforces evolution of the JSON payloads themselves.

As Blitz evolves, block shapes will change — e.g. notes gain a
`contentHtml` alongside `contentMarkdown`, tables gain a `computedColumns`
field, agent results gain a `modelTier`. Without a migration discipline,
two failure modes become inevitable:

1. **Read crashes**: the UI expects v2 shape, reads a v1 row, crashes.
2. **Silent data loss**: a v1 block is written back without the v2
   fields, so v2-only data gets clobbered.

## Decision

Every canvas block carries a `schemaVersion: number` field and passes
through `migrateBlock()` on read. Missing `schemaVersion` is treated as
v1. Shape changes bump `CURRENT_BLOCK_SCHEMA_VERSION` and register a
step in `BLOCK_MIGRATIONS[targetVersion]` that transforms `vN` → `vN+1`.
Migrations are applied on read, pure, and idempotent.

## Rationale

- **Rollouts are safe.** New code can deploy while the DB still has
  old rows; the read path upgrades them on the fly.
- **Rollbacks are loud, not silent.** If a block is saved at a higher
  `schemaVersion` than the running app, `migrateBlock` throws. Better
  to surface "client is out of date" than to silently drop fields.
- **Append-only history.** Migrations are never edited or removed, so
  the tree of past shape evolutions stays inspectable.
- **No offline-only migrations.** We avoid the "shut down everything,
  run `pnpm migrate:data:fixup-notes`, bring back up" pattern; every
  shape change ships live-compatible.

## Consequences

- Every shape change costs three files: the TypeScript type in
  `types/canvas.ts`, the Zod validator in `validation/canvas.ts`, and
  the migration step in `migrations/blocks.ts`. Reviewers check for all
  three.
- Reading a block is slightly more expensive (one migration pass). At
  today's block counts (millions, tops) this is invisible. If it ever
  becomes hot, a background job can re-persist blocks at the current
  version to amortize.
- Tests live in `migrations/blocks.test.ts`. Every new migration adds a
  test confirming `vN → vN+1` is idempotent and preserves existing data.

## Alternatives considered

- **One-shot migrations run via `pnpm migrate:data`.** Rejected. Forces
  a maintenance window per migration, risks partial state when the
  script dies halfway through.
- **No migration pipeline — just handle old shapes in the reader.**
  Rejected. This is what we had before; every read site ends up with
  ad-hoc "if field missing, default to X" logic that accumulates bugs.
- **Store shapes by reference (each block points at a shape doc).**
  Rejected. Adds a join, and we'd still need a migration pipeline for
  the shape docs themselves.

## References

- `packages/shared/src/migrations/blocks.ts`
- `packages/shared/src/migrations/blocks.test.ts`
- `packages/shared/src/types/canvas.ts` (`CURRENT_BLOCK_SCHEMA_VERSION`)
