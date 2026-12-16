# apps/api/Dockerfile — Sprint 42 (api runtime image diet)
#
# No `# syntax=` line (2026-10-22): the deploy builds with the daemon's own BuildKit frontend, the same one the web
# image uses, so the two builds produce the same steps for their shared stages and BuildKit runs them once. Nothing
# here needs a newer Dockerfile syntax.
#
# Replaces the pre-Sprint-42 multi-COPY runner stage that shipped a
# full hoisted dev install from the builder (~100 MB of next.js +
# react + tailwind + tsx + esbuild + every devDep) with a single
# COPY of `pnpm --filter=@simplesurface/api deploy --prod --legacy /prod`.
#
# History (each line is a sprint COPY this rewrite supersedes):
#   - Deployment Sprint:   /app/node_modules + /app/apps/api/node_modules +
#                          /app/packages/shared/node_modules; /app/apps/api/{dist,
#                          src,package.json,tsconfig.json,drizzle}; tsx@4.21.0
#                          installed globally so registry could dynamic-import
#                          tools/*.ts at runtime.
#   - Sprint 16 §3.2:      /app/packages/registry/{node_modules,dist,src,package.json}
#                          + /app/packages/knowledge/{node_modules,dist,src,
#                          package.json} after ERR_MODULE_NOT_FOUND on first
#                          request hitting facts.ts in Cloud Run.
#   - Sprint 16 §3.3:      /app/pnpm-workspace.yaml + /app/personas + /app/tools
#                          (root markers for the old findRepoRoot CWD walk).
#   - Sprint 39I:          Trivy HIGH/CRITICAL scan gate added to CI + Cloud
#                          Build; this image was the only consistent failure.
#   - hotfix 2e186fa:      Eleven esbuild Go-stdlib CVEs added to .trivyignore
#                          to unblock deploys; flagged tsx removal as the
#                          permanent fix. That permanent fix is THIS sprint.
#
# Sprint 42 Phase A moved tools/*.ts → apps/api/src/registry-tools/*.ts
# and personas/*.md → apps/api/src/personas/*.md, replaced findRepoRoot
# (CWD-walk) with findApiRoot (import.meta.url-relative), and added
# `files: [dist, drizzle, tsconfig.json]` to apps/api/package.json so
# pnpm deploy ships exactly the runtime tree.
#
# Phase B (this Dockerfile) drops tsx entirely. node runs the compiled
# dist directly — `node dist/server.js`. The eleven esbuild CVEs become
# unreachable (the binary is no longer present); Phase C removes the
# corresponding .trivyignore entries.
#
# hotfix-2026-07-25 (runner package-manager strip): the `runner` stage
# used to inherit FROM base, which carries a full npm@11.18.0 self-install
# (see below) plus corepack + pnpm@10.34.4 for the builder's benefit.
# Every one of those tools ships its OWN large vendored dependency tree,
# entirely outside pnpm-lock.yaml/pnpm.overrides — the fourth Trivy block
# traced to this class (sigstore, tar, brace-expansion at stale nested
# versions inside npm's ~60-package tree; pnpm itself flagged directly).
# `runner`'s only command is `node dist/server.js` — nothing in the
# runtime image ever shells out to a package manager (verified: no
# child_process/spawn/execFile reference anywhere in apps/api/src). So
# `runner` now builds FROM a bare node:22-alpine and strips npm/npx/
# corepack entirely, instead of re-triaging each new CVE ID that surfaces
# in tooling the runtime never uses. `builder` is untouched — it still
# gets npm/corepack/pnpm from `base` because it genuinely needs them to
# install and build.

FROM node:22-alpine AS base
# Build-only stage (2026-10-22, deploy speed): nothing from it ships. Trivy scans `runner`, which starts FROM a bare
# node:22-alpine, runs its own `apk upgrade` and strips npm/corepack (hotfix-2026-07-25 above). So the
# `apk upgrade` (2026-06-11, CVE-2026-45447) and `npm install -g npm@11.18.0` (2026-07-03, CVE-2026-48815) that used
# to sit here are gone: they cleared findings in images derived FROM base, and no shipped image is any more. They
# cost ~18 s per build. Keep this stage identical to apps/web/Dockerfile's: with BuildKit (deploy/cloudbuild.yaml)
# the api and web builds run on one daemon and share these layers and the install below.
RUN corepack enable && corepack prepare pnpm@10.34.4 --activate

FROM base AS builder
WORKDIR /app
# Copy the full source tree and install in-place. Multi-stage COPY of
# pnpm's symlinked node_modules is fragile (breaks typescript resolution
# in packages/shared on BuildKit), so we accept a slower but correct
# build here. .dockerignore keeps the context lean.
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm exec turbo build --filter=@simplesurface/api
# Produce the self-contained, prod-only deploy tree at /prod. pnpm
# deploy resolves workspace: deps to real installs from each
# package's dist/ output (per its `main`/`exports`) and emits a
# package.json with workspace specifiers rewritten. --prod skips
# devDeps.
#
# DO NOT add --legacy here. Sprint 42's first attempt did, on a hunch
# that the modern hoisted layout would trip Node ESM resolution. In
# fact --legacy is what BREAKS the filtering: pnpm 10 logs
# "Shared workspace lockfile detected but configuration forces legacy
# deploy implementation" and ships the WHOLE workspace install (1574
# packages including next.js, react, tailwind, the lot) into /prod
# instead of just api's prod tree. That brought next.js's bundled
# `dist/compiled/picomatch@4.0.3` into the api image and tripped
# Trivy CVE-2026-33671. The modern (default) deploy correctly
# follows the api workspace's prod dep tree.
RUN pnpm --filter=@simplesurface/api deploy --prod /prod

FROM node:22-alpine AS runner
WORKDIR /app
# Same OS-package patch base provides, applied independently since
# runner no longer derives FROM base. node:22-alpine bundles npm +
# corepack + npx by default — strip them, same as apps/web/Dockerfile;
# see the hotfix-2026-07-25 note above the `base` stage for why.
RUN apk upgrade --no-cache && \
    rm -rf \
      /usr/local/lib/node_modules/npm \
      /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm \
      /usr/local/bin/npx \
      /usr/local/bin/corepack \
      /usr/local/bin/yarn \
      /usr/local/bin/yarnpkg \
      /usr/local/bin/pnpm \
      /usr/local/bin/pnpx
ENV NODE_ENV=production
# /prod is the api package's deployable root: dist/ + drizzle/ +
# tsconfig.json (per `files` in package.json) plus a flat node_modules/
# with prod-only deps including the materialized workspace packages
# (@simplesurface/{shared,registry,knowledge}). Single COPY replaces
# the ~10 multi-source COPYs the old Dockerfile needed.
COPY --from=builder --chown=node:node /prod /app
# The document agents (src/document-agents) read their AGENT.md and SKILL.md files under
# packages/shared/skills at run time. findSkillsRoot (packages/shared/src/skills) finds them
# walking up from dist/ to /app/packages/shared/skills; ship the whole folder (feat/a4-storyline
# adds the same line for the design stage).
COPY --from=builder --chown=node:node /app/packages/shared/skills ./packages/shared/skills
# Moe reads the help pages (packages/shared/help, the same files the web's /help shows) at run time:
# moe-next/help.ts finds them walking up from dist/ to /app/packages/shared/help.
COPY --from=builder --chown=node:node /app/packages/shared/help ./packages/shared/help
# Cloud Run injects $PORT at runtime; server.ts binds to process.env.PORT.
EXPOSE 8080
USER node
CMD ["node", "dist/server.js"]
