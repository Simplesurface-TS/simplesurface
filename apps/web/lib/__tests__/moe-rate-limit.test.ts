/**
 * Sprint 17.6.3b — verify MoeRateLimitError parsing & formatting.
 *
 * Two distinct 429 paths from the backend collapse into one HTTP
 * status; the parser disambiguates by body shape so the chat
 * surface can render the correct remediation copy. These tests
 * lock in the disambiguation logic + Retry-After parse.
 */

import { describe, expect, it } from "vitest";
import {
  MoeRateLimitError,
  formatRateLimitMessage,
  parseRateLimitResponse,
} from "../moe-rate-limit";

function build429(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 429,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("parseRateLimitResponse — daily-cap flavor", () => {
  it("recognises the orchestrator's daily_token_cap_exceeded shape", async () => {
    const resp = build429(
      {
        error: "daily_token_cap_exceeded",
        usedTokens: 195_321,
        capTokens: 200_000,
        retryAfterSec: 7200,
      },
      { "Retry-After": "7200" }
    );
    const err = await parseRateLimitResponse(resp);
    expect(err).toBeInstanceOf(MoeRateLimitError);
    expect(err.details.flavor).toBe("daily-cap");
    expect(err.details.retryAfterSec).toBe(7200);
    expect(err.details.usedTokens).toBe(195_321);
    expect(err.details.capTokens).toBe(200_000);
    expect(err.details.errorCode).toBe("daily_token_cap_exceeded");
  });

  it("formats the daily-cap message with the duration humanizer", () => {
    const err = new MoeRateLimitError({
      flavor: "daily-cap",
      retryAfterSec: 7200,
      usedTokens: 195_321,
      capTokens: 200_000,
      errorCode: "daily_token_cap_exceeded",
      status: 429,
    });
    // Plain words, no token counts.
    expect(formatRateLimitMessage(err)).toBe(
      "You've reached today's limit on Moe. It resets in 2h."
    );
  });

  it("falls back gracefully when token totals are missing", () => {
    const err = new MoeRateLimitError({
      flavor: "daily-cap",
      retryAfterSec: 45,
      errorCode: "daily_token_cap_exceeded",
      status: 429,
    });
    // < 60s should humanize to "Ns" (the under-the-minute branch).
    expect(formatRateLimitMessage(err)).toBe(
      "You've reached today's limit on Moe. It resets in 45s."
    );
  });
});

describe("parseRateLimitResponse — another question still running", () => {
  const body = {
    error: "too_many_concurrent_runs",
    decision: "block",
    message: "Another of your questions is still running. Ask this one when it finishes.",
    runningCount: 1,
    cap: 3,
  };

  it("reads the concurrent-run refusal as its own flavor, not 'Rate limited'", async () => {
    const err = await parseRateLimitResponse(build429(body));
    expect(err.details.flavor).toBe("concurrent-runs");
    expect(formatRateLimitMessage(err)).toBe(
      "Another of your questions is still running. Ask this one when it finishes."
    );
    expect(formatRateLimitMessage(err)).not.toMatch(/rate limited/i);
  });

  it("shows the server's own sentence when it sends one, and a plain one when it does not", async () => {
    const said = await parseRateLimitResponse(
      build429({
        ...body,
        message: "3 of your questions are still running. Ask this one when one of them finishes.",
      })
    );
    expect(formatRateLimitMessage(said)).toBe(
      "3 of your questions are still running. Ask this one when one of them finishes."
    );
    const bare = await parseRateLimitResponse(build429({ error: "too_many_concurrent_runs" }));
    expect(formatRateLimitMessage(bare)).toBe(
      "Another of your questions is still running. Ask this one when it finishes."
    );
  });
});

describe("parseRateLimitResponse — per-minute flavor", () => {
  it("recognises @fastify/rate-limit's default 429 shape", async () => {
    const resp = build429(
      {
        statusCode: 429,
        error: "Too Many Requests",
        message: "Rate limit exceeded, retry in 12 seconds",
      },
      { "Retry-After": "12" }
    );
    const err = await parseRateLimitResponse(resp);
    expect(err.details.flavor).toBe("per-minute");
    expect(err.details.retryAfterSec).toBe(12);
  });

  it("recognises the API's one limiter refusal (S2) as per-minute, never the daily cap", async () => {
    const resp = build429(
      {
        error: "rate_limited",
        line: "busy",
        retryAfterSec: 12,
        statusCode: 429,
        message: "Rate limit exceeded, retry in 12 seconds",
      },
      { "Retry-After": "12" }
    );
    const err = await parseRateLimitResponse(resp);
    expect(err.details.flavor).toBe("per-minute");
    expect(err.details.retryAfterSec).toBe(12);
    expect(formatRateLimitMessage(err)).toBe("Too many requests — try again in 12s.");
    const daily = await parseRateLimitResponse(
      build429({ error: "daily_token_cap_exceeded", usedTokens: 1, capTokens: 1 })
    );
    expect(daily.details.flavor).toBe("daily-cap");
  });

  it("formats per-minute messages with the retry-after seconds", () => {
    const err = new MoeRateLimitError({
      flavor: "per-minute",
      retryAfterSec: 12,
      status: 429,
    });
    expect(formatRateLimitMessage(err)).toBe("Too many requests — try again in 12s.");
  });

  it("falls through when Retry-After is missing or zero", () => {
    const err = new MoeRateLimitError({
      flavor: "per-minute",
      retryAfterSec: null,
      status: 429,
    });
    expect(formatRateLimitMessage(err)).toBe("Too many requests — try again shortly.");
  });
});

describe("parseRateLimitResponse — unknown flavor & malformed bodies", () => {
  it("classifies an unrecognised body as 'unknown' rather than crashing", async () => {
    const resp = build429({ message: "blocked" });
    const err = await parseRateLimitResponse(resp);
    expect(err.details.flavor).toBe("unknown");
  });

  it("survives a non-JSON body (e.g. cloud-run plain-text 429)", async () => {
    const resp = new Response("Too Many Requests", {
      status: 429,
      headers: { "Content-Type": "text/plain", "Retry-After": "30" },
    });
    const err = await parseRateLimitResponse(resp);
    expect(err.details.flavor).toBe("unknown");
    expect(err.details.retryAfterSec).toBe(30);
  });

  it("parses HTTP-date Retry-After (RFC 9110 §10.2.3)", async () => {
    // Use a Date 5 minutes in the future so the helper computes a
    // positive delta. We compare with a tolerance because the parser
    // rounds via Math.ceil.
    const fiveMinFromNow = new Date(Date.now() + 5 * 60 * 1000).toUTCString();
    const resp = new Response("{}", {
      status: 429,
      headers: { "Content-Type": "application/json", "Retry-After": fiveMinFromNow },
    });
    const err = await parseRateLimitResponse(resp);
    // Tolerance of a few seconds for the JS clock between when we
    // formatted the date and when the parser read it.
    expect(err.details.retryAfterSec).toBeGreaterThanOrEqual(295);
    expect(err.details.retryAfterSec).toBeLessThanOrEqual(301);
  });
});

describe("MoeRateLimitError — class invariants", () => {
  it("preserves prototype chain after the Error subclass dance", () => {
    const err = new MoeRateLimitError({
      flavor: "daily-cap",
      retryAfterSec: 60,
      status: 429,
    });
    expect(err instanceof MoeRateLimitError).toBe(true);
    expect(err instanceof Error).toBe(true);
    expect(err.name).toBe("MoeRateLimitError");
  });

  it("Error.message is short + machine-friendly for log scraping", () => {
    const err = new MoeRateLimitError({
      flavor: "daily-cap",
      retryAfterSec: 60,
      errorCode: "daily_token_cap_exceeded",
      status: 429,
    });
    expect(err.message).toBe("daily-token-cap-exceeded (status 429)");
  });
});
