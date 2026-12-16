# ss-slide-render: draws simpleslides pages as PNGs (and prints them as PDF pages) with Debian's Chromium (apps/slide-render/src/render.ts).
#   docker build -f apps/slide-render/Dockerfile -t ss-slide-render .      (from the repo root: it needs packages/shared)
#   docker run --rm -p 8090:8080 ss-slide-render
# Deployed by hand with deploy/slide-render/cloudbuild-slide-render.yaml.

# Build stage: the same node:22-alpine + pnpm the api image builds with. Nothing from it ships but /prod, which is
# plain JavaScript (the service's dist, @simplesurface/shared's dist, zod, playwright-core), so it runs unchanged on
# the Debian runner below.
FROM node:22-alpine AS builder
RUN corepack enable && corepack prepare pnpm@10.34.4 --activate
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm exec turbo build --filter=@simplesurface/slide-render
# The prod-only deploy tree (see apps/api/Dockerfile on why there is no --legacy).
RUN pnpm --filter=@simplesurface/slide-render deploy --prod /prod

# Runtime: Debian slim with Debian's own Chromium (security updates through trixie-security), driven by
# playwright-core. Playwright's downloaded browsers are never used.
FROM node:22-trixie-slim AS runner
ENV DEBIAN_FRONTEND=noninteractive
# Fonts: the deck's stylesheet embeds its own (Geist, IBM Plex Mono) as data: URLs; these are its fallbacks
# (Arial -> Liberation Sans / Arimo, Courier New -> Liberation Mono) and general coverage, so a page draws as the
# viewer's browser draws it.
RUN apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends \
      chromium \
      fonts-liberation fonts-croscore fonts-dejavu-core fonts-noto-core \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc/* /usr/share/man/*
# Nothing here runs a package manager: strip npm, npx, corepack and yarn, as the api image does (each ships its own
# vendored dependency tree outside our lockfile, and Trivy finds its CVEs).
RUN rm -rf \
      /usr/local/lib/node_modules/npm \
      /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm \
      /usr/local/bin/npx \
      /usr/local/bin/corepack \
      /usr/local/bin/yarn \
      /usr/local/bin/yarnpkg \
      /opt/yarn-*
# Root-owned and read-only to the user the service runs as.
COPY --from=builder /prod /app
RUN chown -R root:root /app && chmod -R a+rX,go-w /app
ENV NODE_ENV=production \
    HOME=/tmp \
    CHROMIUM_PATH=/usr/bin/chromium \
    CHROMIUM_NO_SANDBOX=1 \
    PORT=8080
WORKDIR /app
USER node
EXPOSE 8080
CMD ["node", "dist/server.js"]
