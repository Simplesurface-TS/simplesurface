/**
 * final-fixes R2 should-fix 2: when a host leaves out its usage, the call is priced at the list price from its size.
 * A picture's base64 data is not text: it counts a flat ~1,500 tokens per picture, never its characters. The host is
 * a stubbed fetch; no paid call.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { chat, LIST_PRICE_IMAGE_TOKENS, listPriceInputTokens, type Msg } from "../llm.js";

/** A ~1.3 MB data URL: a slide-sized PNG. Counted as characters it would be ~330k tokens. */
const bigImage = `data:image/png;base64,${"A".repeat(1_300_000)}`;

const withImages = (n: number): Msg[] => [
  { role: "system", content: "Review the rendered slides." },
  {
    role: "user",
    content: [
      { type: "text", text: "Slide pictures follow." },
      ...Array.from({ length: n }, () => ({
        type: "image_url" as const,
        image_url: { url: bigImage },
      })),
    ],
  },
];

describe("listPriceInputTokens", () => {
  it("counts about 1,500 tokens per picture, not its base64 characters", () => {
    const one = listPriceInputTokens(withImages(1));
    const three = listPriceInputTokens(withImages(3));
    expect(one).toBeGreaterThanOrEqual(LIST_PRICE_IMAGE_TOKENS);
    expect(one).toBeLessThan(LIST_PRICE_IMAGE_TOKENS + 200);
    expect(three - one).toBeGreaterThanOrEqual(2 * LIST_PRICE_IMAGE_TOKENS);
    expect(three - one).toBeLessThan(2 * LIST_PRICE_IMAGE_TOKENS + 20);
  });

  it("still counts text at about 4 characters a token", () => {
    const text = "x".repeat(4000);
    expect(listPriceInputTokens([{ role: "user", content: text }])).toBeGreaterThanOrEqual(1000);
    expect(listPriceInputTokens([{ role: "user", content: text }])).toBeLessThan(1020);
  });
});

describe("chat — a reply without usage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("prices a picture turn at ~1.5k tokens a picture", async () => {
    vi.stubEnv("TOGETHER_API_KEY", "tg");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [{ finish_reason: "stop", message: { content: "Looks fine." } }],
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
      )
    );
    const res = await chat({ model: "deepseek-v4-pro", messages: withImages(2) });
    expect(res.inTok).toBeGreaterThanOrEqual(2 * LIST_PRICE_IMAGE_TOKENS);
    expect(res.inTok).toBeLessThan(2 * LIST_PRICE_IMAGE_TOKENS + 200);
  });
});
