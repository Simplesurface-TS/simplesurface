/**
 * Sentry Edge runtime config.
 *
 * For middleware and edge route handlers. The surface here is
 * small — mostly the auth middleware if we add one — but
 * Sentry's SDK wants a separate init for the edge runtime
 * because it can't import Node-only modules.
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
