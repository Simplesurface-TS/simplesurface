/**
 * OpenAI image client (gpt-image-1-mini) tests.
 *
 * Pinned behavior:
 *   - happy path: hits `/v1/images/generations` with the right body
 *     (model=gpt-image-1-mini, n=1, output_format=png, size + quality)
 *     and crucially does NOT send `response_format` — gpt-image rejects
 *     it, which is exactly the bug that broke the retired dall-e-3 path.
 *   - missing OPENAI_API_KEY throws (the calling tool wraps this in a
 *     structured ok:false)
 *   - non-2xx surfaces the OpenAI `error.message` when present, else
 *     the raw body, so analyst-visible errors stay readable
 *   - empty `b64_json` throws (analyst shouldn't see "ok" with no
 *     image attached)
 *   - cost is per (size × quality), at OpenAI's published per-image
 *     prices (checked 2026-10-22): all six pairs pinned
 *   - moderation is pinned to "auto" on every call
 *
 * The HTTP call is mocked via the `fetchImpl` injection so the test
 * stays offline — no real OpenAI traffic during CI.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  IMAGE_MODELS,
  generateImageWithOpenAI,
  imagePriceUsd,
  isImageModel,
} from "../openai-image.js";

const ORIGINAL_OPENAI_KEY = process.env.OPENAI_API_KEY;

beforeEach(() => {
  process.env.OPENAI_API_KEY = "sk-test-key";
});

afterEach(() => {
  process.env.OPENAI_API_KEY = ORIGINAL_OPENAI_KEY;
});

function mockOk(b64: string): typeof fetch {
  return vi.fn(async () => {
    return new Response(JSON.stringify({ data: [{ b64_json: b64 }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

function mockErr(status: number, body: unknown): typeof fetch {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return vi.fn(async () => {
    return new Response(text, { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}

// Tiny 1×1 PNG in base64 — valid bytes the test can use as a stand-in.
const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

describe("image prices", () => {
  it("match OpenAI's published per-image prices for gpt-image-1-mini (checked 2026-10-22)", () => {
    expect(IMAGE_MODELS["gpt-image-1-mini"].prices).toEqual({
      "1024x1024": { low: 0.005, medium: 0.011, high: 0.036 },
      "1536x1024": { low: 0.006, medium: 0.015, high: 0.052 },
      "1024x1536": { low: 0.006, medium: 0.015, high: 0.052 },
    });
    expect(imagePriceUsd("1024x1024", "medium")).toBe(0.011);
    expect(imagePriceUsd("1536x1024", "high", "gpt-image-1-mini")).toBe(0.052);
  });

  it("knows only the models whose prices were checked", () => {
    expect(isImageModel("gpt-image-1-mini")).toBe(true);
    expect(isImageModel("gpt-image-1.5")).toBe(false);
    expect(isImageModel("toString")).toBe(false);
  });

  it("keeps the token counts OpenAI reports", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          data: [{ b64_json: TINY_PNG_B64 }],
          usage: { input_tokens: 12, output_tokens: 1056 },
        }),
        { status: 200 }
      )) as unknown as typeof fetch;
    const out = await generateImageWithOpenAI({ prompt: "x y z", fetchImpl });
    expect(out.usage).toEqual({ inputTokens: 12, outputTokens: 1056 });
  });
});

describe("generateImageWithOpenAI", () => {
  it("hits /v1/images/generations with model=gpt-image-1-mini + output_format=png, NO response_format", async () => {
    const fetchImpl = vi.fn(async (input: unknown, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.openai.com/v1/images/generations");
      expect(init?.method).toBe("POST");
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.model).toBe("gpt-image-1-mini");
      expect(body.n).toBe(1);
      // Load-bearing: gpt-image REJECTS response_format (that's what
      // broke the retired dall-e-3 path). It must be absent, and
      // output_format=png used instead.
      expect(body.response_format).toBeUndefined();
      expect(body.output_format).toBe("png");
      expect(body.size).toBe("1024x1024");
      expect(body.quality).toBe("medium"); // default
      expect(body.prompt).toBe("a tiny test image");
      // OpenAI's own check, at its stricter setting, on every call.
      expect(body.moderation).toBe("auto");
      return new Response(JSON.stringify({ data: [{ b64_json: TINY_PNG_B64 }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const out = await generateImageWithOpenAI({
      prompt: "a tiny test image",
      fetchImpl,
    });
    expect(out.mimeType).toBe("image/png");
    expect(out.widthPx).toBe(1024);
    expect(out.heightPx).toBe(1024);
    expect(out.pngBuffer.length).toBeGreaterThan(0);
    expect(out.costUsd).toBe(0.011); // 1024² medium
    expect(out.modelId).toBe("gpt-image-1-mini");
    expect(out.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("low quality is the cost floor; high is the ceiling (1024²)", async () => {
    const low = await generateImageWithOpenAI({
      prompt: "cheap icon",
      quality: "low",
      fetchImpl: mockOk(TINY_PNG_B64),
    });
    expect(low.costUsd).toBe(0.005);
    const high = await generateImageWithOpenAI({
      prompt: "hero image",
      quality: "high",
      fetchImpl: mockOk(TINY_PNG_B64),
    });
    expect(high.costUsd).toBe(0.036);
  });

  it("threads through landscape size (1536x1024) at ~1.5× cost", async () => {
    const out = await generateImageWithOpenAI({
      prompt: "wide image",
      size: "1536x1024",
      fetchImpl: mockOk(TINY_PNG_B64),
    });
    expect(out.widthPx).toBe(1536);
    expect(out.heightPx).toBe(1024);
    expect(out.costUsd).toBe(0.015); // medium default
  });

  it("threads through portrait size (1024x1536)", async () => {
    const out = await generateImageWithOpenAI({
      prompt: "tall image",
      size: "1024x1536",
      fetchImpl: mockOk(TINY_PNG_B64),
    });
    expect(out.widthPx).toBe(1024);
    expect(out.heightPx).toBe(1536);
    expect(out.costUsd).toBe(0.015);
  });

  it("throws when OPENAI_API_KEY is unset", async () => {
    delete process.env.OPENAI_API_KEY;
    await expect(
      generateImageWithOpenAI({ prompt: "x", fetchImpl: mockOk(TINY_PNG_B64) })
    ).rejects.toThrow(/OPENAI_API_KEY/);
  });

  it("surfaces OpenAI error.message verbatim on 4xx", async () => {
    const fetchImpl = mockErr(400, {
      error: { message: "Your request was rejected as a result of our safety system" },
    });
    await expect(generateImageWithOpenAI({ prompt: "x", fetchImpl })).rejects.toThrow(
      /safety system/
    );
  });

  it("falls back to raw body when the error response isn't JSON", async () => {
    const fetchImpl = mockErr(500, "Internal Server Error");
    await expect(generateImageWithOpenAI({ prompt: "x", fetchImpl })).rejects.toThrow(
      /Internal Server Error/
    );
  });

  it("throws when the response payload has no b64_json", async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response(JSON.stringify({ data: [{}] }), { status: 200 });
    }) as unknown as typeof fetch;
    await expect(generateImageWithOpenAI({ prompt: "x", fetchImpl })).rejects.toThrow(
      /empty image payload/
    );
  });

  it("throws when b64_json decodes to zero bytes", async () => {
    // Empty string is valid base64 → zero-byte buffer.
    const fetchImpl = mockOk("");
    await expect(generateImageWithOpenAI({ prompt: "x", fetchImpl })).rejects.toThrow(
      /empty image payload/
    );
  });
});
