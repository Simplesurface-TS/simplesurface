/**
 * Moe's image tool, shell side. The engine (`moe-next/image.ts`) has already held the picture to the bench's size,
 * quality and price limits, to what the question may still spend, and through the picture check;
 * this half keeps the limits that need the database or the turn (images per answer, per day, the balance), then draws
 * through the May tool's path (`registry-tools/generate_image.ts` drawImage): the provider call, the PNG in GCS, the
 * `images` row and, while the canvas is open, the canvas block with its durable spawn record.
 *
 * Each picture drawn is handed to `onDrawn` as the answer's image segment: the orchestrator sends it live and saves it
 * with the answer, so it is back after a reload.
 */
import { Buffer } from "node:buffer";
import { and, eq, gte, sql } from "drizzle-orm";
import type { ToolExecutionContext } from "@simplesurface/registry";
import type { Database } from "../../db/index.js";
import { meteredUsageEvents } from "../../db/schema.js";
import { withRLS } from "../../db/with-rls.js";
import { drawImage, type DrawnImage } from "../../registry-tools/generate_image.js";
import type { generateImageWithOpenAI } from "../../lib/openai-image.js";
import { imagesPerDay, imagesPerTurn, type ImageShell } from "../../moe-next/image.js";
import type { MessageSegmentImage } from "./persistence.js";

/** A 1×1 grey PNG: the eval stub's picture. */
const STUB_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGO4BwAA0wDQfmZCnQAAAABJRU5ErkJggg==",
  "base64"
);

/** The stub in the provider's place: no call, no cost. The size is the one asked for, so the layout is the real one. */
export const stubGenerate: typeof generateImageWithOpenAI = async (args) => {
  const [w, h] = (args.size ?? "1024x1024").split("x").map(Number);
  return {
    pngBuffer: STUB_PNG,
    mimeType: "image/png",
    widthPx: w || 1024,
    heightPx: h || 1024,
    costUsd: 0,
    durationMs: 0,
    modelId: "stub",
  };
};

export type ImageDrawerOpts = {
  /** Place the picture on the canvas too: the canvas is open, or the question names it (the canvas tool's rule). */
  canvas: boolean;
  /** Pictures this person drew today (UTC), from the cost rows. A count that cannot be read is 0 (the cap is a guard). */
  drawnToday: () => Promise<number>;
  /** Whether the balance covers this much more of our cost (US$). Always true for an account that is not held to it. */
  canAfford: (usd: number) => boolean;
  /** Draw a free placeholder instead of calling the provider (the bench's eval arms, MOE_IMAGE_STUB=1). */
  stub?: boolean;
  /** Draw at low quality whatever is asked (the bench's docked chat on drafts: real pictures, cheaply). */
  lowOnly?: boolean;
  /** Each picture drawn, as the answer's segment. */
  onDrawn: (seg: MessageSegmentImage) => void;
  /** H4: the turn's one guard, asked right before the paid draw: a stopped turn draws nothing. */
  guard?: () => Promise<void>;
  /** Overrides of the bench's limits and of the draw (tests). */
  perTurn?: number;
  perDay?: number;
  draw?: typeof drawImage;
};

/**
 * Pictures this person drew today (since 00:00 UTC), counted from their `image.generate` cost rows. Row-level security
 * already limits the read to their own rows. A turn's pictures are metered when it ends, so the drawer adds the ones
 * this answer holds (one person's parallel turns can each draw one past the cap: it is an abuse guard, not money).
 */
export async function imagesDrawnToday(
  db: Database,
  ctx: { userId: string; orgId: string | null },
  now = new Date()
): Promise<number> {
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const [row] = await withRLS(db, ctx, (tx) =>
    tx
      .select({ n: sql<string>`count(*)` })
      .from(meteredUsageEvents)
      .where(
        and(
          eq(meteredUsageEvents.userId, ctx.userId),
          eq(meteredUsageEvents.operation, "image.generate"),
          gte(meteredUsageEvents.createdAt, since)
        )
      )
  );
  const n = Number(row?.n ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** The provider's failure codes → why nothing was drawn, in the engine's words. */
const WHY: Record<string, "blocked" | "down" | "unsaved"> = {
  safety_blocked: "blocked",
  storage_failed: "unsaved",
};

/**
 * One drawer per turn. `context` is the turn's tool context: the workspace, the run (as `sessionId`), and the SSE
 * `send` plus the assistant message's sequence number in `services` (the canvas block points back at the answer).
 */
export function createImageDrawer(
  context: ToolExecutionContext,
  opts: ImageDrawerOpts
): ImageShell {
  const perTurn = opts.perTurn ?? imagesPerTurn();
  const perDay = opts.perDay ?? imagesPerDay();
  /** Places held this answer: taken before the first await (a round's calls run in parallel), given back on a miss. */
  let held = 0;
  return {
    async gate(usd) {
      if (held >= perTurn) return "per_turn";
      held++;
      // The eval stub is free: no day's count, no balance.
      if (opts.stub) return null;
      if (perDay > 0) {
        const today = await opts.drawnToday().catch(() => 0);
        if (today + held > perDay) {
          held--;
          return "daily";
        }
      }
      if (!opts.canAfford(usd)) {
        held--;
        return "balance";
      }
      return null;
    },
    release() {
      held = Math.max(0, held - 1);
    },
    async draw(req) {
      // H4: nothing is drawn after Stop (a draw already in flight is cancelled by the turn's signal).
      await opts.guard?.();
      const startedAt = Date.now();
      const quality = opts.lowOnly ? "low" : req.quality;
      const out: DrawnImage = await (opts.draw ?? drawImage)(
        { prompt: req.prompt, size: req.size, quality, alt: req.alt },
        context,
        {
          canvas: opts.canvas,
          model: req.model,
          ...(context.abortSignal ? { signal: context.abortSignal } : {}),
          ...(opts.stub ? { generate: stubGenerate } : {}),
        }
      );
      if (!out.ok || !out.imageId) {
        context.logger.warn("moe image: not drawn", { code: out.code ?? null });
        return { ok: false, why: WHY[out.code ?? ""] ?? "down" };
      }
      const seg: MessageSegmentImage = {
        type: "image",
        imageId: out.imageId,
        alt: out.alt ?? req.alt,
        widthPx: out.widthPx ?? 1024,
        heightPx: out.heightPx ?? 1024,
        ...(out.blockId ? { onCanvas: true } : {}),
      };
      opts.onDrawn(seg);
      return {
        ok: true,
        imageId: seg.imageId,
        widthPx: seg.widthPx,
        heightPx: seg.heightPx,
        alt: seg.alt,
        onCanvas: !!out.blockId,
        usd: out.costUsd ?? 0,
        ms: out.durationMs ?? Date.now() - startedAt,
        modelId: out.modelId ?? req.model,
        quality,
        ...(out.usage
          ? { tokens: { input: out.usage.inputTokens, output: out.usage.outputTokens } }
          : {}),
      };
    },
  };
}
