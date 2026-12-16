FROM node:22-alpine AS base
# Build-only stage: nothing from it ships. The image Trivy scans and Cloud Run runs is `runner` below, which
# starts FROM a bare node:22-alpine, runs its own `apk upgrade` and strips npm/corepack. So the base stage no
# longer runs `apk upgrade` or `npm install -g npm@11.18.0`: both were added (2026-06-11, 2026-07-03) to clear
# Trivy findings back when the runner was `FROM base`, and since hotfix-2026-07-25 they only cost ~18 s per build.
# Keep this stage identical to apps/api/Dockerfile's: with BuildKit (deploy/cloudbuild.yaml) the two builds share it.
RUN corepack enable && corepack prepare pnpm@10.34.4 --activate

FROM base AS builder
WORKDIR /app
# Copy the full source tree and install in-place (same rationale as
# apps/api/Dockerfile — multi-stage pnpm symlink COPY is unreliable
# under BuildKit).
COPY . .
RUN pnpm install --frozen-lockfile
ENV NEXT_OUTPUT_STANDALONE=1
ARG NEXT_PUBLIC_API_URL=http://localhost:8080
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}

# Sprint 7 (Clerk). Next.js inlines NEXT_PUBLIC_* into the client
# bundle at build time, so the publishable key must bake into the
# image. Local builds default to empty — Clerk's SDK warns at
# runtime but doesn't hard-fail. Staging/prod deploys MUST override
# via --build-arg with the real key; deploy/cloudbuild.yaml fetches
# it from Secret Manager at build time.
ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=
ENV NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=${NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY}

# Next.js inlines NEXT_PUBLIC_* vars into the client bundle at build
# time, so toggling OnlyOffice requires rebuilding the web image.
# Default "0" keeps local builds in fallback mode; prod deploys set
# "1" via --build-arg in deploy/cloudbuild.yaml.
ARG NEXT_PUBLIC_ONLYOFFICE_ENABLED=0
ENV NEXT_PUBLIC_ONLYOFFICE_ENABLED=${NEXT_PUBLIC_ONLYOFFICE_ENABLED}

# Pass 25 — auto-pagination engine feature flag. "1" enables the
# visible page boundaries + measurement loop; "0" (default) keeps
# the editor in single-surface mode (Pass 23 behavior).
ARG NEXT_PUBLIC_SIMPLESURFACE_PAGINATE=0
ENV NEXT_PUBLIC_SIMPLESURFACE_PAGINATE=${NEXT_PUBLIC_SIMPLESURFACE_PAGINATE}
# simpleslides hand editing (the on-slide overlay). Off unless the deploy passes 1 (the staging trigger only).
ARG NEXT_PUBLIC_SIMPLESLIDES_EDIT_FRAME=0
ENV NEXT_PUBLIC_SIMPLESLIDES_EDIT_FRAME=${NEXT_PUBLIC_SIMPLESLIDES_EDIT_FRAME}
# Typing on a slide (3.5.13): on unless this is "0" (the one way to turn it off again; components/simpleslides).
ARG NEXT_PUBLIC_SIMPLESLIDES_HAND_WORDS=1
ENV NEXT_PUBLIC_SIMPLESLIDES_HAND_WORDS=${NEXT_PUBLIC_SIMPLESLIDES_HAND_WORDS}

# Moe hardening Q16 (debt-f / tenet-4) — mint-on-click so chat-only research
# citations open in the in-app SourcePane instead of a new tab. Default "0"
# (unset → today's new-tab behaviour); prod deploy sets "1" via --build-arg.
ARG NEXT_PUBLIC_MOE_SOURCE_MINT_ON_CLICK=0
ENV NEXT_PUBLIC_MOE_SOURCE_MINT_ON_CLICK=${NEXT_PUBLIC_MOE_SOURCE_MINT_ON_CLICK}

# Sprint 1B (C) — cold-resume re-attach. Default "0" (off → byte-for-byte
# today's cold-resume); the deploy sets "1" via --build-arg once the reload
# repro validates continue-in-place on staging.
ARG NEXT_PUBLIC_MOE_RESUME_REATTACH=0
ENV NEXT_PUBLIC_MOE_RESUME_REATTACH=${NEXT_PUBLIC_MOE_RESUME_REATTACH}

# Sprint 4 / item A — Studio lock + $24 unlock. Default "0" (Studio
# renders normally for everyone); the request/approve/pay plumbing is
# always live regardless of this flag. A separate flip PR sets "1" via
# --build-arg once the owner reviews the flow end-to-end on staging —
# flipping this locks Studio for every user, so it's the owner's call.
ARG NEXT_PUBLIC_STUDIO_UNLOCK_ENFORCED=0
ENV NEXT_PUBLIC_STUDIO_UNLOCK_ENFORCED=${NEXT_PUBLIC_STUDIO_UNLOCK_ENFORCED}

# Collapsed research lane — keep in lockstep with the API MOE_CONTINUOUS_PLAN.
ARG NEXT_PUBLIC_MOE_CONTINUOUS_PLAN=0
ENV NEXT_PUBLIC_MOE_CONTINUOUS_PLAN=${NEXT_PUBLIC_MOE_CONTINUOUS_PLAN}

# Hotfix (2026-05-07) — absolute URL of the app subdomain. Read by
# the marketing landing page so "Sign in" / "Sign up" / "Go to app"
# CTAs link to `app.simplesurface.ai/...` rather than relative paths
# that would keep the user on the marketing apex. Empty default keeps
# local builds working (helper falls back to relative paths); prod
# deploys pass _WEB_BASE_URL via deploy/cloudbuild.yaml.
ARG NEXT_PUBLIC_APP_URL=
ENV NEXT_PUBLIC_APP_URL=${NEXT_PUBLIC_APP_URL}
# Turbo's dep graph builds @simplesurface/shared (via dependsOn: ^build in
# turbo.json) before @simplesurface/web, which is required because
# @simplesurface/shared exports ./dist/index.js for ESM consumers.
RUN pnpm exec turbo build --filter=@simplesurface/web

# Vendor the pdf.js worker into apps/web/public so the PDF viewer can
# load it same-origin (workerSrc="/pdf.worker.min.mjs"). The `prebuild`
# npm hook does this for local dev, but `turbo build` does not reliably
# run pnpm lifecycle hooks AND can replay a cached build task — either
# way the gitignored worker would be absent from the builder's public/
# that the runner stage copies below. Generating it explicitly here is
# cache-proof and fails the build loudly if the worker can't be
# resolved (vs silently shipping a viewer whose worker 404s).
RUN node apps/web/scripts/copy-pdf-worker.mjs

FROM node:22-alpine AS runner
WORKDIR /app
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
COPY --from=builder --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=builder --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=node:node /app/apps/web/public ./apps/web/public
# Pass 31: plugin bundle is intentionally outside public/ so our CORS-
# bearing app route handler takes precedence over Next's static file
# handler. The route reads from plugin-src/ at runtime; ship it.
COPY --from=builder --chown=node:node /app/apps/web/plugin-src ./apps/web/plugin-src
# The web reads SKILL.md files from disk at request time; ship them. (The
# design-lab fixtures went with the mock-up folder; COPY sources are checked
# by deploy/check-docker-copy-sources.py in CI.)
COPY --from=builder --chown=node:node /app/packages/shared/skills ./packages/shared/skills
# The help pages (packages/shared/help, the files Moe reads too) are read from disk by lib/help-content.ts: by the
# sitemap on every request (it is drawn per request) and by the /docs pages when they are redrawn. lib/help-content.ts
# finds them walking up from apps/web to /app/packages/shared/help, as the API image ships them.
COPY --from=builder --chown=node:node /app/packages/shared/help ./packages/shared/help
# Cloud Run injects $PORT at runtime; Next.js standalone server honors it.
EXPOSE 3000
USER node
CMD ["node", "apps/web/server.js"]
