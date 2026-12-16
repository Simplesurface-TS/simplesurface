/**
 * Moe draws pictures (moe-next/image.ts): every output the tool.image keys reach. The tool's spec with its skill, the
 * size and quality the bench allows, and one generate_image call per outcome (drawn, drawn and placed, no description,
 * each refusal), run through the real engine with a fake shell and a fake check model, so the analyst's lines, Moe's
 * results, the check's prompt and its model all show.
 */
import type { CallOpts, CallResult } from "../../../moe-next/llm.js";
import {
  fitPrice,
  generateImage,
  generateImageSpec,
  pickModel,
  pickQuality,
  pickSize,
  type DrawResult,
  type ImageCtx,
  type ImageShell,
} from "../../../moe-next/image.js";
import { toolLines } from "../../../moe-next/tools.js";
import { json, type AreaHarness } from "./harness.js";

const DRAWN: DrawResult = {
  ok: true,
  imageId: "img-1",
  widthPx: 1024,
  heightPx: 1024,
  alt: "A lighthouse at dusk",
  onCanvas: false,
  usd: 0.011,
  ms: 9000,
  modelId: "gpt-image-1-mini",
};

const reply = (model: CallOpts["model"], content: string): CallResult => ({
  message: { role: "assistant", content },
  finish: "stop",
  host: "groq",
  model,
  ms: 300,
  inTok: 200,
  cachedTok: 0,
  outTok: 20,
  thinkTok: 0,
  usd: 0.0001,
});

type Case = {
  args: Record<string, unknown>;
  shell?: Partial<ImageShell>;
  verdict?: string | Error;
  room?: number;
};

async function run(c: Case) {
  const out: Record<string, unknown> = {};
  const activity: string[] = [];
  const checks: { model: string; system: unknown }[] = [];
  const ctx: ImageCtx = {
    shell: {
      gate: async () => null,
      release: () => {},
      draw: async () => DRAWN,
      ...c.shell,
    },
    room: () => c.room ?? 1,
    drew: (d) => (out.drew = d),
    record: () => {},
    activity: (a) => activity.push(a.text),
    call: async (o) => {
      checks.push({ model: o.model, system: o.messages[0]?.content });
      if (c.verdict instanceof Error) throw c.verdict;
      return reply(o.model, c.verdict ?? '{"refuse": false}');
    },
  };
  const res = await generateImage(c.args, ctx);
  return { text: res.text, activity, checks, ...out };
}

const ASK = { prompt: "A lighthouse at dusk, flat illustration, navy and amber" };

async function composeImages(): Promise<Record<string, string>> {
  return {
    "spec.txt": json(generateImageSpec()),
    "picks.txt": json({
      defaultQuality: pickQuality(undefined),
      askedWide: pickSize("1536x1024"),
      model: pickModel(),
      wideHigh: fitPrice("1536x1024", "high", pickModel()),
      failedLine: toolLines.failed("generate_image"),
    }),
    "drawn.txt": json(await run({ args: ASK })),
    "drawn-canvas.txt": json(
      await run({ args: ASK, shell: { draw: async () => ({ ...DRAWN, onCanvas: true }) } })
    ),
    "no-prompt.txt": json(await run({ args: { prompt: " " } })),
    "budget.txt": json(await run({ args: ASK, room: 0 })),
    "per-turn.txt": json(await run({ args: ASK, shell: { gate: async () => "per_turn" } })),
    "daily.txt": json(await run({ args: ASK, shell: { gate: async () => "daily" } })),
    "balance.txt": json(await run({ args: ASK, shell: { gate: async () => "balance" } })),
    "blocked.txt": json(
      await run({ args: ASK, shell: { draw: async () => ({ ok: false, why: "blocked" }) } })
    ),
    "check-refused.txt": json(
      await run({ args: ASK, verdict: '{"refuse": true, "why": "a real person"}' })
    ),
    "down.txt": json(await run({ args: ASK, verdict: new Error("host down") })),
    "unsaved.txt": json(
      await run({ args: ASK, shell: { draw: async () => ({ ok: false, why: "unsaved" }) } })
    ),
  };
}

export const harness: AreaHarness = {
  area: "images",
  compose: composeImages,
  readAtSite: {
    // Read where the turn is built and the drawer is made; no fixture reaches them.
    "setting:image.enabled": { file: "routes/moe/orchestrator.ts", reads: ["imageEnabled()"] },
    "setting:image.per_turn": { file: "routes/moe/image-placement.ts", reads: ["imagesPerTurn()"] },
    "setting:image.daily_per_user": {
      file: "routes/moe/image-placement.ts",
      reads: ["imagesPerDay()"],
    },
    // The cap's default lets every size and quality through; a draft is read where the price is fitted.
    "setting:image.max_price_cents": { file: "moe-next/image.ts", reads: ["maxPriceCents()"] },
    // The sentinel names a chat model, which is no image model: the pick falls back to the default.
    "model:image.draw": { file: "moe-next/image.ts", reads: ["imageModel()"] },
    // A model key's sentinel is a model name, not a marker: the check's call reads the pick.
    "model:image.check": { file: "moe-next/image.ts", reads: ["checkModel()"] },
  },
};
