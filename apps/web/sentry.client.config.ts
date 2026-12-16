/**
 * Sentry browser config for Blitz.
 *
 * Loads eagerly when NEXT_PUBLIC_SENTRY_DSN is set — no DSN
 * means we skip initialization entirely, so local dev and PR
 * previews don't polute the prod error pipeline.
 *
 * Sample rates are intentionally conservative. We raise them
 * once we're out of the early-traffic phase and want richer
 * performance data.
 */

import * as Sentry from "@sentry/nextjs";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,

    environment: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || "development",
    release: process.env.NEXT_PUBLIC_SENTRY_RELEASE,

    // Full rate on errors — we don't want to miss any.
    sampleRate: 1.0,

    // Performance traces are expensive. 10% for now; raise if we
    // start chasing p95 regressions and need more signal.
    tracesSampleRate: 0.1,

    // Session replays are disabled by default; opt in with
    // NEXT_PUBLIC_SENTRY_REPLAYS=1 when debugging a specific issue.
    replaysSessionSampleRate: process.env.NEXT_PUBLIC_SENTRY_REPLAYS === "1" ? 0.1 : 0,
    replaysOnErrorSampleRate: process.env.NEXT_PUBLIC_SENTRY_REPLAYS === "1" ? 1.0 : 0,

    integrations:
      process.env.NEXT_PUBLIC_SENTRY_REPLAYS === "1"
        ? [
            Sentry.replayIntegration({
              // Never capture analyst data by default. If we ever
              // need replays for canvas debugging we can opt in
              // per-block, but the default has to be privacy-safe.
              maskAllText: true,
              blockAllMedia: true,
            }),
          ]
        : [],

    beforeSend(event) {
      // Strip high-cardinality paths from the event so similar
      // errors group together in the Sentry UI.
      if (event.request?.url) {
        event.request.url = event.request.url.replace(
          /\/workspace\/[a-f0-9-]{36}/g,
          "/workspace/[id]"
        );
      }
      return event;
    },
  });
}
