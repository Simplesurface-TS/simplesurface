/**
 * Recording and replaying the slide maker's model replies, so a paid run can be iterated on for free.
 *
 *   recordingModel   wraps the model client: every call's reply (and the key it answers) goes to `sink`. A proof
 *                    harness saves the sink as JSON next to the run (e.g. out/s8-replies.json).
 *   replayModel      a client that answers from such a record: the same kind of call (the plan of rows from N, slide
 *                    N's fill, slide N's k-th repair) gets the recorded reply; a call the record has no reply for throws,
 *                    so a replay never silently makes up a model.
 *
 * The key is the call's kind, not its exact prompt, so a recorded run still replays after the prompts change.
 */
import type { chatJSON, CallOpts, CallResult } from "../moe-next/llm.js";

export type RecordedReply = { key: string; data: unknown; text: string; usd: number };

type Client = { chatJSON: typeof chatJSON };

const first = (o: CallOpts) => {
  const u = o.messages.find((m) => m.role === "user")?.content;
  return typeof u === "string" ? u : "";
};
const last = (o: CallOpts) => {
  const u = o.messages.filter((m) => m.role === "user").at(-1)?.content;
  return typeof u === "string" ? u : "";
};

/** What a call is: "plan 1" (rows from 1), "slide 7 fill", "slide 7 repair 2", "edit 5", "rewrite", "review". */
export function callKey(o: CallOpts, seen: Map<string, number>): string {
  const u = first(o);
  let base: string;
  const slide = /YOUR SLIDE, (\d+) of/.exec(u)?.[1];
  const plan = /YOUR ROWS: slides (\d+) to/.exec(u)?.[1];
  if (slide)
    base = u.includes("THE ANALYST ASKED FOR THIS CHANGE") ? `edit ${slide}` : `slide ${slide}`;
  else if (plan) base = `plan ${plan}`;
  else if (/THE SLIDE'S (?:HEADLINE|SO-WHAT):/.test(u)) base = "rewrite";
  else base = "review";
  if (slide) {
    const repairs = o.messages.filter((m) => m.role === "user").length - 1;
    base = repairs ? `${base} repair ${repairs}` : `${base} fill`;
    if (/^Code checked this slide/.test(last(o)) && /Visual:/.test(last(o)))
      base = `${base} visual`;
  }
  const n = (seen.get(base) ?? 0) + 1;
  seen.set(base, n);
  return n > 1 ? `${base} #${n}` : base;
}

export function recordingModel(model: Client, sink: RecordedReply[]): Client {
  const seen = new Map<string, number>();
  const call = (async (o: CallOpts) => {
    const key = callKey(o, seen);
    const r = await model.chatJSON(o);
    sink.push({
      key,
      data: r.data,
      text: r.calls.at(-1)?.message.content ?? JSON.stringify(r.data),
      usd: r.calls.reduce((n, c) => n + c.usd, 0),
    });
    return r;
  }) as typeof chatJSON;
  return { chatJSON: call };
}

export function replayModel(record: readonly RecordedReply[]): Client {
  const byKey = new Map(record.map((r) => [r.key, r]));
  const seen = new Map<string, number>();
  const call = (async (o: CallOpts) => {
    const key = callKey(o, seen);
    const r = byKey.get(key);
    if (!r) throw new Error(`The record has no reply for "${key}"`);
    const result = {
      message: { role: "assistant", content: r.text },
      finish: "stop",
      host: "together",
      model: o.model,
      ms: 0,
      inTok: 0,
      cachedTok: 0,
      outTok: 0,
      thinkTok: 0,
      usd: r.usd,
    } as CallResult;
    return { data: r.data as Record<string, unknown>, calls: [result] };
  }) as typeof chatJSON;
  return { chatJSON: call };
}
