// The image reader. Each image the user attaches is read once by an open vision model, which writes out what it shows:
// the visible text, every number, and any table as a markdown table, with no interpretation. That write-up becomes a
// citable source for the research model (I1, I1.2…), like a page it has read. GLM-5.3 Flash on Fireworks reads first;
// when Fireworks is overloaded or down, chat() fails over to Qwen3.5 9B on Together (see the "image-reader" model).
// Images are read in parallel and one that cannot be read never fails the turn: it comes back as a failure to report.
import { chat, type CallResult } from "./llm.js";
import { defineNumber, defineText } from "../moe-content/store.js";

export type ImageInput = {
  /** image/png, image/jpeg, image/webp or image/gif. */
  mediaType: string;
  /** Raw base64, no `data:` prefix. */
  dataBase64: string;
};
export type ImageReading =
  | { n: number; ok: true; text: string }
  | { n: number; ok: false; error: string };

const TIMEOUT_MS = 90_000;
const MAX_OUT_TOKENS = 6000;
const timeoutMs = defineNumber("setting:vision.timeout_ms", TIMEOUT_MS);
const maxOutTokens = defineNumber("setting:vision.max_tokens", MAX_OUT_TOKENS);

export const IMAGE_READER_PROMPT = `Write out everything this image shows, as plain markdown, for someone who cannot see it.
- Start with one line saying what kind of image it is (for example: bar chart, table, slide, screenshot of a web page, photo of a document).
- Copy every piece of visible text and every number exactly as shown, with its units, currency, period, labels and footnotes.
- Write any table as a markdown table with the same rows and columns. For a chart, give its title, axes, legend and the
  value of every labelled data point; for a chart without value labels, say so and give the values the axis shows.
- Describe what you see only. Do not interpret, summarise, explain trends, add context or guess at text you cannot read
  (write [illegible] instead).
- No preamble and no closing remarks.`;
const imageReaderPrompt = defineText("prompt:vision.IMAGE_READER_PROMPT", IMAGE_READER_PROMPT);

/** Reads one image. Throws when both hosts fail or the reply is empty; the paid calls are reported through `onCall`. */
async function readOne(
  img: ImageInput,
  onCall: (c: CallResult) => void,
  signal?: AbortSignal
): Promise<string> {
  const res = await chat({
    model: "image-reader",
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: imageReaderPrompt() },
          {
            type: "image_url",
            image_url: { url: `data:${img.mediaType};base64,${img.dataBase64}` },
          },
        ],
      },
    ],
    maxTokens: maxOutTokens(),
    timeoutMs: timeoutMs(),
    signal,
  });
  onCall(res);
  const text = res.message.content?.trim() || "";
  if (!text) throw new Error(`the image reader returned no text (${res.finish || "no reason"})`);
  return text;
}

/** Reads every image in parallel. The result has one entry per image, in order; a failed image is `ok: false`. */
export async function readImages(
  images: ImageInput[],
  opts: { onCall: (c: CallResult) => void; signal?: AbortSignal }
): Promise<ImageReading[]> {
  return Promise.all(
    images.map(async (img, i): Promise<ImageReading> => {
      const n = i + 1;
      try {
        return { n, ok: true, text: await readOne(img, opts.onCall, opts.signal) };
      } catch (e) {
        if (opts.signal?.aborted) throw e;
        return { n, ok: false, error: (e as Error)?.message || String(e) };
      }
    })
  );
}

/** Splits the write-up into citable passages: one per paragraph, a table kept whole, long blocks cut at lines. */
export function imagePassages(text: string, maxChars = 1500, maxPassages = 40): string[] {
  const out: string[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const b = block.trim();
    if (!b) continue;
    if (b.length <= maxChars) {
      out.push(b);
      continue;
    }
    let cur = "";
    for (const line of b.split("\n")) {
      if (cur && cur.length + line.length + 1 > maxChars) {
        out.push(cur);
        cur = "";
      }
      cur = cur ? `${cur}\n${line}` : line.slice(0, maxChars);
    }
    if (cur) out.push(cur);
  }
  return out.slice(0, maxPassages);
}

/** "Image 1: Bar chart of revenue by region…", from the first words of the write-up's first line. */
export function imageTitle(n: number, text: string): string {
  const firstLine =
    text
      .split("\n")
      .map((l) =>
        l
          .replace(/[#*_`>|]/g, " ")
          .replace(/:?-{3,}:?/g, " ")
          .trim()
      )
      .find(Boolean) ?? "";
  const words = firstLine.split(/\s+/).filter(Boolean);
  const head = words.slice(0, 8).join(" ");
  if (!head) return `Image ${n}`;
  return `Image ${n}: ${head}${words.length > 8 ? "…" : ""}`.slice(0, 120);
}
