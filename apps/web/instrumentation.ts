/**
 * Next.js instrumentation hook.
 *
 * @sentry/nextjs v8+ requires server and edge configs to be loaded
 * via the register() hook instead of top-level sentry.*.config.ts
 * files. The client config stays separate (loaded via the browser
 * bundle entry point).
 */

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}
