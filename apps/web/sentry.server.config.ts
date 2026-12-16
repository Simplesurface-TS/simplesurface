/**
 * Sentry Node (Next.js server) config.
 *
 * Scoped to errors raised inside Server Components, route
 * handlers, and middleware. The Blitz backend lives in apps/api
 * and is instrumented via OpenTelemetry → Langfuse, not here.
 */

import * as Sentry from "@sentry/nextjs";

const dsn = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || "development",
    release: process.env.SENTRY_RELEASE,
    sampleRate: 1.0,
    tracesSampleRate: 0.1,
  });
}
