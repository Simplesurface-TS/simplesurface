/**
 * OpenAI image generation client — text-to-image for Moe chat.
 *
 * # Why this exists
 *
 * Moe was telling analysts "I can't generate images" when asked for an
 * illustration. OpenAI's key is already in the Cloud Run env (used by
 * the chat failover path), so it's the lowest-friction route to image
 * gen — no infra change required.
 *
 * # Model: gpt-image-1-mini (migrated 2026-05-23)
 *
 * The original implementation (2026-05-21) targeted `dall-e-3`, which
 * OpenAI **retired on 2026-03-04** — so every call failed (the API
 * rejected the request and the `response_format` parameter with
 * "Unknown parameter: 'response_format'", which surfaced to analysts as
 * a provider error). We migrated to the current-generation
 * `gpt-image-1-mini`:
 *   - It is the cost floor of the gpt-image family — markedly cheaper
 *     than the retired dall-e-3 ($0.04 flat) at the low/medium tiers,
 *     which is the right default for the analyst use case (illustrative
 *     placeholders, mood-board visuals, simple diagrams/icons).
 *   - `quality` is a real cost lever (low | medium | high), so Moe can
 *     spend $0.005 on a throwaway draft icon and $0.05 on a hero image.
 *
 * # Wire contract
 *
 * - `POST https://api.openai.com/v1/images/generations`
 * - Body: `{ model: "gpt-image-1-mini", prompt, n: 1, size, quality,
 *   output_format: "png" }`
 * - gpt-image models **always return base64** in `data[0].b64_json` and
 *   do NOT accept `response_format` (that was a dall-e-only parameter).
 *   We use `output_format: "png"` because we upload to our own GCS.
 * - Sizes are the gpt-image set: `1024x1024` (square), `1536x1024`
 *   (landscape), `1024x1536` (portrait). NOTE: dall-e-3's `1792x1024`
 *   is NOT valid here.
 *
 * # Pricing (OpenAI's published per-image prices, checked 2026-10-22)
 *
 * gpt-image bills by output-image tokens; OpenAI also publishes a flat
 * price per image for each size × quality, and that is what we bill
 * (IMAGE_MODELS below). The May table overstated medium and high by
 * 35–50%; it was corrected to the official numbers on 22 Oct 2026
 * (developers.openai.com/api/docs/models/gpt-image-1-mini). Billing from
 * the `usage` token counts is a later refinement: the per-token rates
 * need their own check first.
 *
 * The cost USD is returned alongside the bytes so the caller can meter
 * it (moe-next: a `draw` step on the turn's trace → `image.generate`).
 *
 * # Moderation
 *
 * gpt-image moderates every call. `moderation: "auto"` (the stricter
 * setting, and OpenAI's default) is pinned in the body so a change of
 * default upstream never loosens it. It is not a bench setting.
 *
 * # Errors
 *
 * - 401: bad key. Hard error — env misconfigured; no point retrying.
 * - 429: rate-limited. Hard error; analyst can retry.
 * - 400 (safety): the prompt violated OpenAI's policy. Surfaced
 *   verbatim so the analyst sees what to change.
 * - 5xx / network: throw; the calling tool wraps in a structured
 *   ok: false.
 */

import { Buffer } from "node:buffer";

const OPENAI_IMAGE_URL = "https://api.openai.com/v1/images/generations";

export type ImageSize = "1024x1024" | "1536x1024" | "1024x1536";
export type ImageQuality = "low" | "medium" | "high";
export const IMAGE_SIZES: readonly ImageSize[] = ["1024x1024", "1536x1024", "1024x1536"];
export const IMAGE_QUALITIES: readonly ImageQuality[] = ["low", "medium", "high"];

export type ImageModelInfo = {
  label: string;
  provider: "openai";
  /** The id sent on the wire. */
  id: string;
  /** US$ per image, by size × quality: the provider's published price. */
  prices: Record<ImageSize, Record<ImageQuality, number>>;
};

/**
 * The image models a bench pick (`model:image.draw`) may name. Only models whose prices were checked against the
 * provider's own page are listed: gpt-image-1.5 and FLUX Schnell join once theirs are (image-gen scope, 22 Oct).
 */
export const IMAGE_MODELS = {
  "gpt-image-1-mini": {
    label: "GPT Image 1 Mini",
    provider: "openai",
    id: "gpt-image-1-mini",
    // developers.openai.com/api/docs/models/gpt-image-1-mini, checked 2026-10-22.
    prices: {
      "1024x1024": { low: 0.005, medium: 0.011, high: 0.036 },
      "1536x1024": { low: 0.006, medium: 0.015, high: 0.052 },
      "1024x1536": { low: 0.006, medium: 0.015, high: 0.052 },
    },
  },
} satisfies Record<string, ImageModelInfo>;
export type ImageModelKey = keyof typeof IMAGE_MODELS;
export const DEFAULT_IMAGE_MODEL: ImageModelKey = "gpt-image-1-mini";

export const isImageModel = (x: unknown): x is ImageModelKey =>
  typeof x === "string" && Object.prototype.hasOwnProperty.call(IMAGE_MODELS, x);

/** What one image costs us (US$), before it is drawn. */
export function imagePriceUsd(
  size: ImageSize,
  quality: ImageQuality,
  model: ImageModelKey = DEFAULT_IMAGE_MODEL
): number {
  return (IMAGE_MODELS[model] as ImageModelInfo).prices[size][quality];
}

export interface OpenAIImageResult {
  /** PNG bytes ready to upload to GCS. */
  pngBuffer: Buffer;
  /** Always "image/png" — we request output_format=png. */
  mimeType: "image/png";
  widthPx: number;
  heightPx: number;
  /** US$ cost of this call: the model's published per-image price for the size and quality (IMAGE_MODELS). */
  costUsd: number;
  durationMs: number;
  /** The model's wire id, for the cost row. */
  modelId: string;
  /** Token counts OpenAI reported, when it did (kept on the cost row; billing is per image). */
  usage?: { inputTokens: number; outputTokens: number };
}

/**
 * Generate one image from a text prompt. Throws on any non-2xx
 * response or transport error — the calling tool wraps in a
 * structured envelope before returning to Claude.
 */
export async function generateImageWithOpenAI(args: {
  prompt: string;
  size?: ImageSize;
  quality?: ImageQuality;
  /** The image model (IMAGE_MODELS). Default gpt-image-1-mini. */
  model?: ImageModelKey;
  /** Cancels the call (the run was stopped). */
  signal?: AbortSignal;
  /**
   * Test seam — the unit test injects a fake fetch so the network
   * call can be exercised deterministically. Production callers
   * leave this undefined and the function uses the global fetch.
   */
  fetchImpl?: typeof fetch;
}): Promise<OpenAIImageResult> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY not configured");
  }
  const size: ImageSize = args.size ?? "1024x1024";
  const quality: ImageQuality = args.quality ?? "medium";
  const model = (IMAGE_MODELS[args.model ?? DEFAULT_IMAGE_MODEL] ??
    IMAGE_MODELS[DEFAULT_IMAGE_MODEL]) as ImageModelInfo;
  const [wStr, hStr] = size.split("x");
  const widthPx = Number(wStr);
  const heightPx = Number(hStr);

  const startedAt = Date.now();
  const fetchFn = args.fetchImpl ?? fetch;
  const res = await fetchFn(OPENAI_IMAGE_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    ...(args.signal ? { signal: args.signal } : {}),
    body: JSON.stringify({
      model: model.id,
      prompt: args.prompt,
      n: 1,
      size,
      quality,
      // gpt-image always returns base64; output_format selects the
      // encoding of those bytes. PNG because we store + render PNG.
      // NOTE: do NOT send `response_format` — gpt-image rejects it.
      output_format: "png",
      // OpenAI's own check on every call, at its stricter setting (see the header). Never a bench setting.
      moderation: "auto",
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    // Pluck the `error.message` from the standard OpenAI error
    // envelope when present — it's user-meaningful (e.g.
    // "Your request was rejected as a result of our safety system").
    let userMessage = errText;
    try {
      const parsed = JSON.parse(errText) as { error?: { message?: string } };
      if (typeof parsed.error?.message === "string") {
        userMessage = parsed.error.message;
      }
    } catch {
      // ignore — fall back to the raw body
    }
    throw new Error(`OpenAI image ${res.status}: ${userMessage}`);
  }

  const data = (await res.json()) as {
    data?: Array<{ b64_json?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const b64 = data.data?.[0]?.b64_json;
  if (typeof b64 !== "string" || b64.length === 0) {
    throw new Error("OpenAI image returned an empty image payload");
  }
  const pngBuffer = Buffer.from(b64, "base64");
  if (pngBuffer.length === 0) {
    throw new Error("OpenAI image returned a zero-byte image");
  }
  const durationMs = Date.now() - startedAt;
  const costUsd = model.prices[size][quality];
  const u = data.usage;

  return {
    pngBuffer,
    mimeType: "image/png",
    widthPx,
    heightPx,
    costUsd,
    durationMs,
    modelId: model.id,
    ...(u && (typeof u.input_tokens === "number" || typeof u.output_tokens === "number")
      ? { usage: { inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0 } }
      : {}),
  };
}
