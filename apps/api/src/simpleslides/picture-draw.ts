/**
 * Moe draws a slide's picture (23 Nov): the chat's image engine, unchanged (moe-next/image.ts): the Bench's image model,
 * its default quality, its price cap (a dearer pick steps down until it fits, or nothing is drawn), and the picture check
 * before every paid draw (fails closed). OpenAI's own moderation runs on every call. The draw is metered on the deck's
 * tally, so the job's cap and its cost line include it; the cap itself was raised by the most these pictures can cost
 * (switch.ts estimateSimpleSlidesUsd), before the job started.
 *
 * Whether, how many and what kinds are the Bench's (setting:slides.pictures.*, the plan's words); this file only draws.
 */
import type { CallResult } from "../moe-next/llm.js";
import { checkPicture, fitPrice, imageCheckOn, pickModel, pickQuality } from "../moe-next/image.js";
import {
  generateImageWithOpenAI,
  imagePriceUsd,
  type ImageModelKey,
  type ImageQuality,
  type ImageSize,
} from "../lib/openai-image.js";
import { fill } from "../moe-content/store.js";
import { lookNow } from "./bench/looks.js";
import type { Tally } from "../slide-maker/make.js";
import { encodePicture, type EncodedPicture } from "./pictures.js";
import { picturePrompt } from "./words.js";

/** Why a picture was not drawn: the check refused it, the job's limit, or the draw (or its storing) failed. */
export type PictureMiss = "check" | "limit" | "down";

export type DrawnPicture =
  | { ok: true; pic: EncodedPicture; usd: number }
  | { ok: false; why: PictureMiss };

/** The size a slide's picture is drawn at: square (a cover's panel and a half page are both close to square). */
const SLIDE_PICTURE_SIZE: ImageSize = "1024x1024";

/** The most one slide picture can cost us now (US$): the Bench's model and quality, held to its price cap. 0: none fits. */
export function slidePictureWorstUsd(): number {
  const model = pickModel();
  return fitPrice(SLIDE_PICTURE_SIZE, pickQuality(undefined), model)?.usd ?? 0;
}

/** One picture for a deck, drawn and re-encoded. Never throws but for a Stop. */
export async function drawSlidePicture(a: {
  what: string;
  tally: Tally;
  signal: AbortSignal;
  /** The provider call (tests, and the bench's free stub). */
  generate?: typeof generateImageWithOpenAI;
  /** The check's model call (tests). */
  call?: Parameters<typeof checkPicture>[1]["call"];
}): Promise<DrawnPicture> {
  const model: ImageModelKey = pickModel();
  const fit = fitPrice(SLIDE_PICTURE_SIZE, pickQuality(undefined), model);
  if (!fit || a.tally.limit()) return { ok: false, why: "limit" };
  const prompt = fill(picturePrompt(), { what: a.what.trim().slice(0, 600) });
  // Looks engine: the deck's look adds its picture style after the Bench's prompt.
  const styled = withPictureStyle(prompt);
  if (imageCheckOn() === 1) {
    try {
      const verdict = await checkPicture(styled, {
        record: (_step: string, c: CallResult) => a.tally.count([c]),
        signal: a.signal,
        ...(a.call ? { call: a.call } : {}),
      });
      if (verdict.refuse) return { ok: false, why: "check" };
    } catch (e) {
      if (a.signal.aborted) throw e;
      return { ok: false, why: "down" };
    }
  }
  if (a.tally.limit()) return { ok: false, why: "limit" };
  try {
    const res = await (a.generate ?? generateImageWithOpenAI)({
      prompt: styled,
      size: fit.size,
      quality: fit.quality as ImageQuality,
      model,
      signal: a.signal,
    });
    const usd = res.costUsd ?? imagePriceUsd(fit.size, fit.quality, model);
    a.tally.countUsd(usd);
    const pic = await encodePicture(res.pngBuffer);
    return { ok: true, pic, usd };
  } catch (e) {
    if (a.signal.aborted) throw e;
    return { ok: false, why: "down" };
  }
}

/**
 * The picture prompt in the run's look (looks engine): the look's picture style, when it has one, after
 * prompt:slides.PICTURE; else the prompt as it was.
 */
export function withPictureStyle(prompt: string): string {
  const style = lookNow()?.rec.picture_style?.trim();
  return style ? `${prompt}\n\n${style}` : prompt;
}
