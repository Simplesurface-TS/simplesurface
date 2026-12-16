// The design check: a vision model looks at the pages as the Document Server drew them and says what is visibly wrong,
// with a suggested fix for each. Kept from simple.slides; the slide maker (slide-maker/make.ts) sends its flags back to
// the slide's fix round, and what remains goes to the job's outcome for Moe (design-check.ts). The figure and claim
// checks of the old maker are replaced by the slide maker's trace, tie and whole-set checks (slide-maker/checks.ts).
//
// What it looks for is Bench content (prompt:slides.DESIGN_REVIEW); the reply's shape is code's. The model is the tier's
// `slides_review` pick (models.ts; the Bench contract refuses a pick that can't read images).
import { chatJSON, type CallResult } from "../moe-next/llm.js";
import { DEFAULT_TIER, modelFor, type ModelKey } from "../moe-next/models.js";
import { defineText } from "../moe-content/store.js";

export type Flag = {
  slide: number;
  severity: "high" | "medium" | "low";
  message: string;
  /** The suggested fix (at most 120 characters), when the model gave one. */
  fix?: string;
};

/** A review's flags, and the pages whose call failed (not looked at). */
export type Review = { flags: Flag[]; failed: number[] };

/** Pages per review call; every batch is asked at once. */
export const PER_CALL = 4;

/** The longest finding and fix kept (the reply asks for 160 and 120; a little room for a model that runs over). */
const MESSAGE_CHARS = 200;
const FIX_CHARS = 120;

/** What the design check looks for (Bench content: prompt:slides.DESIGN_REVIEW). */
const designReview = defineText(
  "prompt:slides.DESIGN_REVIEW",
  `You review rendered slides of a professional business-research reading deck (read without a presenter). Report only
visible defects: text cut off, overflowing or overlapping; unreadable contrast; elements colliding or misaligned; a large
empty area (a third of the slide or more); weak hierarchy (nothing on the slide stands out as the point); a chart with no
values on it. Say what is wrong and where, specifically enough for the writer to fix it. For each defect, also say in one
short sentence the change that would fix it.`
);

/** The reply's shape: code's, so the parse below always matches what was asked. */
const RETURN_SHAPE = `Return JSON {"flags": [{"slide": number, "severity": "high" | "medium" | "low", "message": string (<= 160 chars), "fix": string (<= 120 chars)}]}; {"flags": []} when the slides are clean.`;

/** The system message the review sends: the Bench's words, then the reply's shape. */
export const reviewSystem = (): string => `${designReview()}\n\n${RETURN_SHAPE}`;

type Loose = Record<string, unknown>;

export type ReviewDeps = {
  client?: { chatJSON: typeof chatJSON };
  /** The tier's pick (models.ts `slides_review`); default the casual one. */
  model?: ModelKey;
  signal?: AbortSignal;
  onCalls?: (calls: CallResult[]) => void;
};

const flagOf = (f: Loose): Flag => {
  const fix = typeof f.fix === "string" ? f.fix.trim().slice(0, FIX_CHARS) : "";
  return {
    slide: Number(f.slide),
    severity: ["high", "medium", "low"].includes(String(f.severity))
      ? (f.severity as Flag["severity"])
      : "low",
    message: String(f.message || "").slice(0, MESSAGE_CHARS),
    ...(fix ? { fix } : {}),
  };
};

/**
 * The drawn pages reviewed, four to a call, all calls at once. A call that fails never fails the deck: its pages come
 * back in `failed`, and the outcome says they were not looked at. A Stop still stops.
 */
export async function visualReview(
  images: { n: number; png: Buffer }[],
  deps: ReviewDeps = {}
): Promise<Review> {
  const batches: { n: number; png: Buffer }[][] = [];
  for (let i = 0; i < images.length; i += PER_CALL) batches.push(images.slice(i, i + PER_CALL));
  const call = deps.client?.chatJSON ?? chatJSON;
  const model = deps.model ?? modelFor(DEFAULT_TIER, "slides_review");
  const system = reviewSystem();
  const out = await Promise.all(
    batches.map((b) =>
      call<Loose>({
        model,
        effort: "low",
        maxTokens: 4000,
        timeoutMs: 120_000,
        signal: deps.signal,
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content: [
              { type: "text", text: `Slides ${b.map((x) => x.n).join(", ")}, in this order.` },
              ...b.map((x) => ({
                type: "image_url" as const,
                image_url: { url: `data:image/png;base64,${x.png.toString("base64")}` },
              })),
            ],
          },
        ],
      })
        .then((r): Review => {
          deps.onCalls?.(r.calls);
          const flags = (r.data as Loose).flags;
          return {
            flags: (Array.isArray(flags) ? flags : [])
              .filter((f: Loose) => b.some((x) => x.n === f?.slide))
              .map(flagOf),
            failed: [],
          };
        })
        .catch((e: Error & { calls?: CallResult[] }): Review => {
          if (e.calls) deps.onCalls?.(e.calls);
          if (deps.signal?.aborted) throw e;
          return { flags: [], failed: b.map((x) => x.n) };
        })
    )
  );
  return { flags: out.flatMap((o) => o.flags), failed: out.flatMap((o) => o.failed) };
}
