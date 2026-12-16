# Contributing to Simplesurface

Thank you for wanting to help. The short version: CI is the contract. The
rest of this page is there so CI passes on your first push.

## Licence and sign-off

The project is licensed under the GNU Affero General Public License v3
([LICENSE](LICENSE)). By contributing, you agree that your contributions are
licensed to us under the same terms (inbound = outbound). You retain copyright
in your contributions.

Every commit must carry a Developer Certificate of Origin sign-off. Use
`git commit -s` (or add a `Signed-off-by: Your Name <you@example.com>` trailer
yourself). The sign-off certifies that you have the right to submit the work
under the project licence (see https://developercertificate.org/).

Please also follow our [Code of Conduct](CODE_OF_CONDUCT.md). To report a
security problem, see [SECURITY.md](SECURITY.md); do not open a public issue.

## Local setup

```bash
# Requires Node 22.20+ (see .nvmrc) and pnpm 10.34.4+
pnpm install
docker compose up -d      # PostgreSQL and Redis
```

Then follow the quick start in [README.md](README.md): create the database
roles, copy the environment files, build the workspace packages, migrate
and run `pnpm dev`. Rebuild a workspace package after you edit it.

[`docs/setup.md`](docs/setup.md) covers the database roles, Clerk keys and the
other services (OnlyOffice, the file box, the slide renderer).

## Before you push

```bash
pnpm format
pnpm lint
pnpm typecheck
pnpm test
```

The pre-commit hook does nothing on purpose (auto-formatting on commit once
lost someone's unstaged edits). The pre-push hook runs `pnpm typecheck` and
`pnpm format:check`; both only read.

## Pull request checklist

- [ ] CI is green (`.github/workflows/ci.yml`)
- [ ] Tests added for any new Zod schema, any migration, any helper
- [ ] If you touched a block shape: migration step added to
      `packages/shared/src/migrations/blocks.ts` and
      `CURRENT_BLOCK_SCHEMA_VERSION` bumped
- [ ] If you made a substantive architectural decision, open an ADR
      under `docs/adr/` (follow `TEMPLATE.md`)
- [ ] If you added an env var, update `.env.example`
- [ ] If you changed what a user sees, update the help page it belongs to
      in `packages/shared/help` (see `docs/DOCS-SYSTEM.md`)

## Commit messages

Imperative mood, small first line, optional body explaining _why_:

```
Add block-shape migration pipeline

We were going to need this the moment any block gained a field.
Adding it up-front means future shape changes don't need a
maintenance window.
```

Tag-prefixed scopes (`fix:`, `feat:`) are not required. Clear English
beats a prefix convention every time.

## Code style

- TypeScript strict everywhere. No `any` in new code unless commented
  with the reason.
- Prefer `import type` for types-only imports; the ESLint rule will
  warn otherwise.
- Comments explain _why_, not _what_. If the code is unclear without
  prose, refactor instead of commenting.
- New dependencies must carry a licence the gate accepts
  (`pnpm check:licenses`).

## Testing

Tests sit beside the code they cover as `*.test.ts` / `*.test.tsx`
(Vitest). `pnpm test` from the root runs every workspace through Turbo.
API tests that need PostgreSQL run when `DATABASE_URL` is set (for
`packages/simple-data`: `TEST_DATABASE_URL`); set `SKIP_DB_TESTS=1` to
skip them.

## A note on the comments

This code was written in the open only recently. Many comments refer to
internal sprint notes, design briefs, runbooks and a `deploy/` folder
that are not part of this repository. Treat those as history; where a
comment and the code disagree, the code is right.
