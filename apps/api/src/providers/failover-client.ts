/**
 * Failover LLM client — Anthropic primary, OpenAI secondary.
 *
 * Implements `LlmProvider` so the orchestrator sees a single
 * `generate()` call site that hides the provider-selection logic.
 * On a `ProviderOutageError` from the primary (529, 5xx, socket
 * timeout), the wrapper logs a warning, tags the active span
 * with `moe.llm_failover=true`, and invokes the fallback. Rate
 * limits and any non-outage error from the primary propagate
 * unchanged — the primary's own retry loop owns that recovery.
 *
 * Failover is per-turn, not sticky. The next turn in the same
 * Moe run starts with Anthropic again — we don't carry state
 * across rounds because Anthropic's availability usually recovers
 * in seconds.
 */

import { ProviderOutageError } from "./errors.js";
import { addSpanAttributes } from "../lib/telemetry-helpers.js";
import type {
  GenerateParams,
  GenerateResponse,
  LlmProvider,
  ProviderContext,
  ProviderLogger,
  ProviderName,
} from "./types.js";

export interface FailoverClientOptions {
  primary: LlmProvider;
  fallback: LlmProvider;
  logger: ProviderLogger;
}

/**
 * Distinguishes the failover-shaped LlmProvider from the concrete
 * ones so callers that specifically want the wrapper surface get
 * the name. The orchestrator just imports `LlmProvider` so this
 * detail stays internal.
 */
interface FailoverClient extends LlmProvider {
  readonly name: ProviderName;
}

function paramsForProvider(
  params: GenerateParams,
  primary: LlmProvider,
  fallback: LlmProvider
): GenerateParams {
  if (primary.name === fallback.name) return params;
  // `model` is provider-native (for example GPT ids vs Claude ids).
  // Cross-provider fallback should let the fallback use its configured default.
  return { ...params, model: "" };
}

/**
 * Construct a failover-aware provider. The returned object reports
 * `name` as the primary's name so observability attributes stay
 * readable — the `response.provider` field in the `GenerateResponse`
 * is the source of truth for which vendor actually answered a
 * given turn.
 */
export function createFailoverClient(opts: FailoverClientOptions): FailoverClient {
  const { primary, fallback, logger } = opts;

  return {
    name: primary.name,
    async generate(params: GenerateParams, context: ProviderContext): Promise<GenerateResponse> {
      try {
        return await primary.generate(params, context);
      } catch (err) {
        if (!(err instanceof ProviderOutageError)) {
          // Rate-limit (429), bad-request (400), auth (401/403),
          // schema bugs — none of these are recoverable by
          // switching providers, so propagate unchanged.
          throw err;
        }

        const reason = err.message.slice(0, 200);
        logger.warn("llm primary outage — failing over", {
          orgId: context.orgId,
          primary: primary.name,
          fallback: fallback.name,
          reason,
          httpStatus: err.httpStatus,
        });
        // Span attribute that lets Langfuse + dashboards split
        // failover runs from steady-state ones. The active span
        // is the caller's `moe.llm_call` span (see orchestrator).
        addSpanAttributes({
          "moe.llm_failover": true,
          "moe.llm_failover_from": primary.name,
          "moe.llm_failover_reason": err.httpStatus ? `http_${err.httpStatus}` : "outage",
        });

        // No retry against the fallback here — if OpenAI is also
        // down, the orchestrator's outer try/catch turns the run
        // into a `run:errored` SSE event. Trying the primary
        // again within the same turn would just waste latency;
        // the next turn starts clean.
        return await fallback.generate(paramsForProvider(params, primary, fallback), context);
      }
    },
    // Sprint MOE.STREAM — token-streaming variant. Mirrors `generate`'s
    // failover structure exactly: try the primary's stream; on a
    // ProviderOutageError flip to the fallback. The fallback may or may
    // not support streaming — if it does, stream through it; if it
    // doesn't, fall back to its buffered `generate` and replay the whole
    // text through `onDelta` ONCE so the SSE contract still holds (the
    // client always sees at least one text_delta before the final frame).
    async generateStream(
      params: GenerateParams,
      context: ProviderContext,
      onDelta: (text: string) => void | Promise<void>
    ): Promise<GenerateResponse> {
      const runFallback = async (): Promise<GenerateResponse> => {
        const fallbackParams = paramsForProvider(params, primary, fallback);
        if (fallback.generateStream) {
          return await fallback.generateStream(fallbackParams, context, onDelta);
        }
        // Buffered fallback: emit the assembled text as a single delta
        // so streaming consumers still receive incremental output.
        const r = await fallback.generate(fallbackParams, context);
        const text = r.content
          .filter((b): b is { type: "text"; text: string } => b.type === "text")
          .map((b) => b.text)
          .join("");
        if (text) await onDelta(text);
        return r;
      };

      // If the primary can't stream (shouldn't happen for Anthropic, but
      // the method is optional on the interface), buffer it the same way.
      if (!primary.generateStream) {
        try {
          const r = await primary.generate(params, context);
          const text = r.content
            .filter((b): b is { type: "text"; text: string } => b.type === "text")
            .map((b) => b.text)
            .join("");
          if (text) await onDelta(text);
          return r;
        } catch (err) {
          if (!(err instanceof ProviderOutageError)) throw err;
          return await runFallback();
        }
      }

      try {
        return await primary.generateStream(params, context, onDelta);
      } catch (err) {
        if (!(err instanceof ProviderOutageError)) {
          throw err;
        }
        const reason = err.message.slice(0, 200);
        logger.warn("llm primary outage — failing over (stream)", {
          orgId: context.orgId,
          primary: primary.name,
          fallback: fallback.name,
          reason,
          httpStatus: err.httpStatus,
        });
        addSpanAttributes({
          "moe.llm_failover": true,
          "moe.llm_failover_from": primary.name,
          "moe.llm_failover_reason": err.httpStatus ? `http_${err.httpStatus}` : "outage",
        });
        return await runFallback();
      }
    },
  };
}
