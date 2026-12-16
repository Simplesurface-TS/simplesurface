/**
 * OpenTelemetry bootstrap for the Blitz API.
 *
 * This file is imported at the top of `server.ts` BEFORE anything
 * else — the OTEL SDK has to patch http/pg/fastify modules before
 * the app imports them, otherwise auto-instrumentation no-ops.
 *
 * Design rules:
 *
 * - **NodeSDK always starts** so the global tracer produces real
 *   trace IDs. Auto-instrumentation (http, fastify, pg) patches
 *   modules regardless of whether a network exporter is wired.
 * - One optional sink, standard OTLP/HTTP: OTEL_EXPORTER_OTLP_ENDPOINT +
 *   OTEL_EXPORTER_OTLP_HEADERS (GCP Trace, Grafana Tempo, etc.). Empty by
 *   default.
 * - Langfuse is NOT a sink of this pipeline: it would receive every
 *   request's spans, real users' included. Only the Moe bench's turns go
 *   to Langfuse, on their own tracer provider
 *   (`./telemetry/moe-spans.ts`, docs/observability.md).
 * - Resource attrs: service.name / service.version /
 *   deployment.environment. Cloud Run injects K_REVISION at runtime.
 * - Manual tracing utilities live in `telemetry-helpers.ts`.
 */

import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { Resource } from "@opentelemetry/resources";
import {
  BatchSpanProcessor,
  type ReadableSpan,
  type Span,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import type { Context } from "@opentelemetry/api";

/**
 * Minimal no-op span processor. Forces NodeSDK to register a real
 * TracerProvider (and therefore valid trace IDs) even when no
 * network sink is configured.
 */
class NoopSpanProcessor implements SpanProcessor {
  onStart(_span: Span, _parentContext: Context): void {}
  onEnd(_span: ReadableSpan): void {}
  async forceFlush(): Promise<void> {}
  async shutdown(): Promise<void> {}
}

const spanProcessors: SpanProcessor[] = [new NoopSpanProcessor()];
const enabledSinks: string[] = [];

// ── The generic OTLP/HTTP collector (optional) ──
const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
if (otlpEndpoint) {
  spanProcessors.push(
    new BatchSpanProcessor(
      new OTLPTraceExporter({
        url: `${otlpEndpoint.replace(/\/$/, "")}/v1/traces`,
        headers: parseOtlpHeaders(process.env.OTEL_EXPORTER_OTLP_HEADERS),
      })
    )
  );
  enabledSinks.push(`otlp→${otlpEndpoint}`);
}

const sdk = new NodeSDK({
  resource: new Resource({
    [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME || "simplesurface-api",
    [ATTR_SERVICE_VERSION]: process.env.K_REVISION || "dev",
    "deployment.environment": process.env.NODE_ENV === "production" ? "production" : "development",
  }),
  spanProcessors,
  instrumentations: [
    getNodeAutoInstrumentations({
      // fs instrumentation adds a lot of noise; the Moe loop doesn't
      // do meaningful filesystem work outside startup.
      "@opentelemetry/instrumentation-fs": { enabled: false },
    }),
  ],
});

sdk.start();

/**
 * Flush the last batch of spans on shutdown (without this, Cloud Run
 * shutdowns lose the final run's trace).
 *
 * This used to be a self-registered `SIGTERM` handler that called
 * `process.exit(0)` — which raced (and usually beat) any request-draining
 * shutdown, killing in-flight HTTP/SSE runs abruptly. Process exit is now
 * owned by `server.ts`'s single graceful-shutdown handler, which drains
 * `fastify.close()` FIRST and then calls this. Exported, never self-firing.
 */
export async function shutdownTelemetry(): Promise<void> {
  try {
    await sdk.shutdown();
  } catch (err) {
    console.error("[otel] shutdown failed", err);
  }
  try {
    // The Moe bench's spans (their own provider): loaded here, not at the top, so this file's load order stays first.
    const { shutdownMoeSpans } = await import("./telemetry/moe-spans.js");
    await shutdownMoeSpans();
  } catch (err) {
    console.error("[otel] moe spans shutdown failed", err);
  }
}

if (enabledSinks.length > 0) {
  console.log(`[otel] tracing enabled → ${enabledSinks.join(", ")}`);
} else {
  console.log("[otel] tracer provider active (no sinks configured)");
}

/**
 * Parse the OTLP headers env var (comma-separated `key=value` pairs).
 */
function parseOtlpHeaders(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  const out: Record<string, string> = {};
  for (const pair of raw.split(",")) {
    const [k, v] = pair.split("=");
    if (k && v) out[k.trim()] = v.trim();
  }
  return out;
}
