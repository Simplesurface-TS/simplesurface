/**
 * Moe tool: `generate_image` — text-to-image onto the canvas
 * (2026-05-21).
 *
 * # Why this exists
 *
 * Analysts started asking Moe for illustrations ("create a graphic
 * of someone reading a book and put it on my canvas") and Moe was
 * apologetically refusing — the orchestrator had no image-gen tool.
 * Joshua flagged the gap; this tool closes it.
 *
 * # Design
 *
 * - Provider: OpenAI gpt-image-1-mini (env var `OPENAI_API_KEY` already
 *   provisioned in production; Fireworks Flux was the architectural
 *   first choice but its key isn't in the env yet). Migrated off the
 *   retired dall-e-3 on 2026-05-23 — see lib/openai-image.ts.
 * - Storage: PNG bytes upload to the existing `images/{workspaceId}/
 *   {uuid}.png` GCS path (Sprint 37A primitives). A row in the
 *   `images` table makes the bytes addressable by `imageId`; the
 *   canvas image block carries that id and renders via the existing
 *   `/api/images/:imageId` proxy.
 * - Spawn: emits a `canvas:block-spawned` SSE event with
 *   `blockType: "image"` so the same FE handler that lands text/
 *   table/note blocks materializes the image on the canvas without
 *   a reload (mirrors `spawn_canvas_block` exactly; analyst-facing
 *   UX is identical).
 *
 * # Errors
 *
 * - `sse_not_wired`: tool was called outside the orchestrator (eval
 *   harness, smoke endpoint). Returns ok:false so Moe re-renders as
 *   "image gen isn't reachable in this context" rather than
 *   silently dropping.
 * - `context_not_wired`: missing db / userId / workspaceId on the
 *   tool context. Same surface as `cite` / `mint_source_for_url`.
 * - `safety_blocked`: OpenAI's safety system rejected the prompt.
 *   The structured error tells the analyst exactly what OpenAI
 *   said so they can refine.
 * - `provider_error`: OpenAI 4xx/5xx other than safety, or transport
 *   failure. Returns the error text for analyst-visible debugging.
 *
 * # Cost
 *
 * Per-image, by quality tier × size (gpt-image-1-mini): ~$0.005 (low)
 * to ~$0.05 (high) for a square image; landscape/portrait ~1.5×. Costs
 * surface via the tool's `costUsd` return field which the orchestrator
 * threads through the cost tracker (the real cost is per-call — same
 * pattern web_search uses for its tiered Exa costs).
 */

import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { ToolExecutionContext } from "@simplesurface/registry";
import { addSpanAttributes } from "../lib/telemetry-helpers.js";
import { withRLS } from "../db/with-rls.js";
import { images } from "../db/schema.js";
import type { Database } from "../db/index.js";
import { insertSpawnArtifact } from "../db/moe-spawn-artifacts.js";
import { imageGcsPath, uploadImageBytesToGCS } from "../lib/image-storage.js";
import {
  generateImageWithOpenAI,
  type ImageModelKey,
  type ImageSize,
  type ImageQuality,
} from "../lib/openai-image.js";

const SIZE_VALUES = ["1024x1024", "1536x1024", "1024x1536"] as const;
const QUALITY_VALUES = ["low", "medium", "high"] as const;

const generateImageInputSchema = z.object({
  prompt: z
    .string()
    .min(3)
    .max(4000)
    .describe(
      "The image description. Be specific about subject, style, composition, and any constraints (e.g. flat illustration vs photoreal). Tokens past ~4000 chars are ignored."
    ),
  size: z
    .enum(SIZE_VALUES)
    .optional()
    .describe(
      "Aspect ratio. '1024x1024' (square, default) is cheapest. '1536x1024' (landscape) and '1024x1536' (portrait) cost ~1.5× — use them only when the analyst explicitly asks for a wide or tall image."
    ),
  quality: z
    .enum(QUALITY_VALUES)
    .optional()
    .describe(
      "Render quality / cost tier. 'low' (~$0.005, fine for simple flat icons or throwaway drafts), 'medium' (default, ~$0.015, good for most illustrations), 'high' (~$0.05, for polished hero / cover images). Default to 'low' for quick placeholder icons; only escalate when the analyst wants a polished visual — image gen costs real money."
    ),
  alt: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "Optional alt-text for accessibility + caption fallback. Defaults to the prompt itself if omitted. Keep concise (one sentence)."
    ),
});

type GenerateImageInput = z.infer<typeof generateImageInputSchema>;

interface GenerateImageOutput {
  ok: boolean;
  blockId?: string;
  imageId?: string;
  widthPx?: number;
  heightPx?: number;
  costUsd?: number;
  durationMs?: number;
  code?: string;
  message?: string;
}

/** What drawImage hands back beyond the tool's own output: what the cost row needs (moe-next image tool). */
export type DrawnImage = GenerateImageOutput & {
  /** The alt text the image was stored with. */
  alt?: string;
  /** The model's wire id and the token counts OpenAI reported (set when the image was drawn). */
  modelId?: string;
  usage?: { inputTokens: number; outputTokens: number };
};

/**
 * How Moe's image tool (routes/moe/image-placement.ts) calls the draw: the canvas is optional there (the chat is the
 * image's home), the model is the bench's pick, and the provider call can be swapped (the eval stub, tests).
 */
export type DrawImageOptions = {
  /** Place the image on the canvas too: a block, its durable spawn record and the live event. Default true. */
  canvas?: boolean;
  model?: ImageModelKey;
  signal?: AbortSignal;
  generate?: typeof generateImageWithOpenAI;
};

interface OrchestratorSendService {
  send?: (event: Record<string, unknown>) => void;
  getAssistantSequenceNum?: () => number | undefined;
}

async function execute(
  input: GenerateImageInput,
  context: ToolExecutionContext
): Promise<{ output: GenerateImageOutput; resultForClaude: GenerateImageOutput }> {
  const payload: GenerateImageOutput = await drawImage(input, context, { canvas: true });
  return { output: payload, resultForClaude: payload };
}

/**
 * Draws one image and stores it (GCS + `images` row); with `canvas`, also places it on the canvas. The registry
 * tool's whole job, and the moe-next image tool's draw. A failure comes back as `ok: false` with a code.
 */
export async function drawImage(
  input: { prompt: string; size?: ImageSize; quality?: ImageQuality; alt?: string },
  context: ToolExecutionContext,
  opts: DrawImageOptions = {}
): Promise<DrawnImage> {
  const toCanvas = opts.canvas !== false;
  const services = (context.services ?? {}) as OrchestratorSendService;
  const send = services.send;
  if (toCanvas && typeof send !== "function") {
    const payload: GenerateImageOutput = {
      ok: false,
      code: "sse_not_wired",
      message:
        "Canvas write-back is unavailable in this context. Tell the analyst image generation needs the canvas to be reachable.",
    };
    return payload;
  }

  const db = context.db as Database | undefined;
  const { userId, workspaceId, orgId } = context;
  if (!db || !userId || !workspaceId) {
    const payload: GenerateImageOutput = {
      ok: false,
      code: "context_not_wired",
      message: "Image generation is unavailable in this context (no DB / userId / workspaceId).",
    };
    return payload;
  }

  const size: ImageSize = input.size ?? "1024x1024";
  const quality: ImageQuality = input.quality ?? "medium";

  addSpanAttributes({
    "moe.generate_image.size": size,
    "moe.generate_image.quality": quality,
    "moe.generate_image.prompt_len": input.prompt.length,
  });

  // 1. Call OpenAI image generation (gpt-image-1-mini).
  let imageResult: Awaited<ReturnType<typeof generateImageWithOpenAI>>;
  try {
    imageResult = await (opts.generate ?? generateImageWithOpenAI)({
      prompt: input.prompt,
      size,
      quality,
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Distinguish OpenAI's content-policy refusals from other
    // failures so Moe can give the analyst actionable copy. The
    // message text varies across SKUs but reliably mentions
    // "safety" / "content policy" on rejection.
    const isSafety = /safety|content[ _-]?polic|rejected/i.test(message) && /openai/i.test(message);
    const code = isSafety ? "safety_blocked" : "provider_error";
    context.logger.warn("generate_image: provider error", {
      workspaceId,
      size,
      error: message,
    });
    const payload: GenerateImageOutput = {
      ok: false,
      code,
      message: isSafety
        ? `OpenAI refused the prompt on safety grounds: ${message}. Suggest the analyst rephrase.`
        : `Image generation failed: ${message}.`,
    };
    return payload;
  }

  // 2. Persist bytes + DB row inside the same RLS transaction the
  //    rest of the workspace-scoped writes use. GCS upload happens
  //    OUTSIDE the transaction so we don't hold a Postgres connection
  //    open during the network call (matches Phase 1.7's snapshot
  //    backfill ordering).
  const imageId = randomUUID();
  const gcsPath = imageGcsPath(workspaceId, imageId, "image/png");

  try {
    await uploadImageBytesToGCS({
      gcsPath,
      buffer: imageResult.pngBuffer,
      mimeType: "image/png",
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    context.logger.error("generate_image: GCS upload failed", {
      workspaceId,
      gcsPath,
      error: message,
    });
    const payload: GenerateImageOutput = {
      ok: false,
      code: "storage_failed",
      message: `Couldn't store the generated image: ${message}.`,
    };
    return payload;
  }

  try {
    await withRLS(db, { userId, orgId: orgId ?? null }, async (tx) => {
      await tx.insert(images).values({
        id: imageId,
        workspaceId,
        gcsPath,
        mimeType: "image/png",
        sizeBytes: imageResult.pngBuffer.length,
        widthPx: imageResult.widthPx,
        heightPx: imageResult.heightPx,
        uploadedByUserId: userId,
      });
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    context.logger.error("generate_image: DB insert failed", {
      workspaceId,
      imageId,
      error: message,
    });
    const payload: GenerateImageOutput = {
      ok: false,
      code: "storage_failed",
      message: `Couldn't persist the image record: ${message}.`,
    };
    return payload;
  }

  const alt = input.alt ?? input.prompt;
  const drawn: DrawnImage = {
    ok: true,
    imageId,
    widthPx: imageResult.widthPx,
    heightPx: imageResult.heightPx,
    costUsd: imageResult.costUsd,
    durationMs: imageResult.durationMs,
    alt,
    modelId: imageResult.modelId,
    ...(imageResult.usage ? { usage: imageResult.usage } : {}),
  };
  // Moe's image tool with the canvas closed: the image lives in the chat only.
  if (!toCanvas || typeof send !== "function") return drawn;

  // 3. Emit the canvas-spawn SSE event so the FE places the image
  //    block in real time. Mirrors spawn_canvas_block's contract:
  //    same event type, same provenance fields, image-specific
  //    content payload.
  const blockId = randomUUID();
  const now = new Date().toISOString();
  const sourceMessageSequenceNum = services.getAssistantSequenceNum?.();
  const sessionId = context.sessionId;
  // Geometry sized to the generated image's aspect ratio — square
  // gets ~360px on-canvas, landscape stretches wider, portrait
  // taller. The canvas-area collision helper will offset if it
  // overlaps an existing block.
  const renderWidth = size === "1536x1024" ? 480 : 360;
  const renderHeight = Math.round(renderWidth * (imageResult.heightPx / imageResult.widthPx));

  const blockTitle = input.alt ?? input.prompt.slice(0, 80);
  const blockContent = {
    imageId,
    gcsPath,
    widthPx: imageResult.widthPx,
    heightPx: imageResult.heightPx,
    mimeType: "image/png",
    alt,
    source: "moe-generated",
  };
  const geometry = { x: 240, y: 240, width: renderWidth, height: renderHeight };

  // Durability — persist the image block as a moe_run_spawn_artifacts row
  // BEFORE emitting, exactly like spawn_canvas_block. Without this the image
  // block existed only in the live SSE frame: the image BYTES survive (GCS +
  // images row) but the canvas PLACEMENT was lost on reload, so a
  // successfully-generated image silently vanished when the analyst refreshed.
  // The canvas-artifacts drain reshapes this row back into the same
  // `canvas:block-spawned` payload, so the reload re-spawns the image through
  // the identical FE handler (deduped by blockId) — no frontend change needed.
  // Best-effort + fail-soft: a persist failure must not break the live emit.
  // Guarded on a UUID sessionId (= moeRunId FK) so non-orchestrator callers
  // (eval harness / smoke) skip cleanly instead of hitting the FK.
  if (typeof sessionId === "string" && z.string().uuid().safeParse(sessionId).success) {
    try {
      await withRLS(db, { userId, orgId: orgId ?? null }, (tx) =>
        insertSpawnArtifact(tx, {
          workspaceId,
          userId,
          moeRunId: sessionId,
          blockId,
          blockType: "image",
          title: blockTitle,
          content: blockContent,
          geometry,
          sourceMessageSequenceNum:
            typeof sourceMessageSequenceNum === "number" ? sourceMessageSequenceNum : null,
        })
      );
    } catch (err) {
      context.logger.warn("generate_image spawn-artifact persist failed (live emit unaffected)", {
        blockId,
        workspaceId,
        moeRunId: sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  send({
    type: "canvas:block-spawned",
    blockId,
    blockType: "image",
    title: blockTitle,
    content: blockContent,
    geometry,
    createdAt: now,
    ...(typeof sourceMessageSequenceNum === "number" ? { sourceMessageSequenceNum } : {}),
    ...(typeof sessionId === "string" && sessionId.length > 0 ? { sessionId } : {}),
  });

  addSpanAttributes({
    "moe.generate_image.image_id": imageId,
    "moe.generate_image.block_id": blockId,
    "moe.generate_image.cost_usd": imageResult.costUsd,
    "moe.generate_image.duration_ms": imageResult.durationMs,
  });

  return {
    ...drawn,
    blockId,
    message: `Generated an image and placed it on the canvas (block ${blockId}). Don't re-describe the image in chat — the analyst can see it.`,
  };
}

const description =
  "Generate an image from a text prompt and place it on the analyst's canvas as an image block. " +
  "Uses OpenAI gpt-image-1-mini (PNG output). Cost depends on the quality tier: ~$0.005 (low) to ~$0.05 (high) per square image; landscape/portrait cost ~1.5×. " +
  "\n\n" +
  "When to call:\n" +
  "  - The analyst asks for an illustration, graphic, diagram, mockup, cover image, icon, or any other generated picture and wants it on the canvas.\n" +
  "  - The analyst is drafting a brief or presentation and a visual would help.\n" +
  "\n" +
  "NOTE: this generates ORIGINAL artwork from a description. It cannot reproduce real trademarked logos or copyrighted brand assets — for a brand visual, generate a stylized, clearly-original illustration (color palette + general shape language) and tell the analyst it's an illustrative placeholder, not the official logo.\n" +
  "\n" +
  "Prompt construction tips:\n" +
  "  - Be specific: subject, style, composition (e.g. 'flat illustration of a woman reading a hardback book in a cozy armchair, cream and amber palette, minimal background').\n" +
  "  - If the analyst gave a vague request, propose a concrete prompt before generating — image gen costs real money, no point generating the wrong image.\n" +
  "  - Pick the cheapest tier that fits: 'quality: low' for simple flat icons / drafts, default 'medium' for most illustrations, 'high' only for polished hero images.\n" +
  "  - Use 'size: 1536x1024' for cover / hero images, '1024x1536' for portrait / vertical layouts. Default square is the most cost-effective and fits most canvases.\n" +
  "\n" +
  "Returns { ok: true, blockId, imageId, widthPx, heightPx, costUsd } on success. On failure, { ok: false, code, message }:\n" +
  "  - 'safety_blocked': OpenAI refused the prompt. Suggest the analyst rephrase to avoid the policy trigger.\n" +
  "  - 'provider_error': transient OpenAI / network failure. Tell the analyst to retry.\n" +
  "  - 'storage_failed': the image was generated but couldn't be stored. Surface verbatim.\n" +
  "\n" +
  "CRITICAL: after a successful generation, briefly acknowledge in chat (e.g. '→ Image added to your canvas.') — don't re-describe the image or paste the prompt back. The image is the artifact.";

export default {
  name: "generate_image",
  description,
  schema: generateImageInputSchema,
  execute,
  metadata: {
    requires_network: true,
    idempotent: false,
  },
};
