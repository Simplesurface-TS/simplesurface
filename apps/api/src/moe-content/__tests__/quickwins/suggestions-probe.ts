/**
 * The suggestion chips (moe-next/suggestions.ts and voice.ts voiceChips) from fixed fixtures: each place's call as the
 * host is asked it (its token allowance, time limit, temperature), the chips code keeps from a fixed reply, and the
 * context a long workspace is given. The model call is scripted; no paid call. Taken on the code before its numbers
 * moved to the store.
 */
import type { CallOpts, CallResult } from "../../../moe-next/llm.js";
import { voiceChips } from "../../../moe-next/voice.js";
import {
  homeContext,
  workspaceContext,
  type WorkspaceFacts,
} from "../../../moe-next/suggestions.js";
import { json } from "./harness.js";

/** A scripted call: records what the host was asked, answers `content`. */
function scripted(content: string) {
  const seen: { maxTokens: number; temperature?: number; timeoutMs?: number; json?: boolean }[] =
    [];
  const call = async (o: CallOpts): Promise<CallResult> => {
    seen.push({
      maxTokens: o.maxTokens ?? -1,
      temperature: o.temperature,
      timeoutMs: o.timeoutMs,
      json: o.json,
    });
    return {
      message: { role: "assistant", content },
      finish: "stop",
      host: "together",
      model: o.model,
      ms: 1,
      inTok: 1,
      cachedTok: 0,
      outTok: 1,
      thinkTok: 0,
      usd: 0,
    };
  };
  return { seen, call };
}

/** Four usable chips of four kinds: code keeps as many as a set holds. */
const REPLY = JSON.stringify({
  chips: [
    {
      kind: "compare",
      text: "Cold chain costs in Kerala and Tamil Nadu",
      fill: "Compare cold chain costs in Kerala and Tamil Nadu in 2026.",
    },
    {
      kind: "slides",
      text: "Slides on the cold chain findings",
      fill: "Slides on what the workspace found about India's cold chain.",
    },
    {
      kind: "sources",
      text: "Sources behind the USD 4.2 billion figure",
      fill: "Find the sources behind the USD 4.2 billion market figure.",
    },
    {
      kind: "explore",
      text: "Who builds cold stores in India?",
      fill: "Who builds cold stores in India, and at what cost per tonne?",
    },
  ],
});

/** A workspace with more material than the context holds (the files run past the cap). */
const LONG: WorkspaceFacts = {
  workspaceId: "w1",
  name: "India cold chain",
  answer: {
    id: "m1",
    runTitle: "Cold chain market",
    question: "How big is India's cold chain market?",
    text: `The market is USD 4.2 billion. ${"Three firms lead it. ".repeat(200)}Next, compare the states.`,
    next: ["Who leads the market?"],
  },
  documents: Array.from({ length: 25 }, (_, i) => ({
    id: `d${i}`,
    title: `Cold chain note ${i + 1}`,
    firstLine: `Note ${i + 1} on cold stores, reefer trucks and pack houses in southern India.`,
  })),
  files: Array.from({ length: 25 }, (_, i) => ({
    id: `f${i}`,
    name: `cold-chain-survey-${i + 1}-${"southern-india-cold-stores-reefer-trucks-pack-houses-".repeat(2)}2026.xlsx`,
  })),
};

export async function composeSuggestions(): Promise<Record<string, string>> {
  const out: Record<string, unknown> = {};
  for (const where of ["workspace", "home"] as const) {
    const s = scripted(REPLY);
    const made = await voiceChips({
      where,
      context:
        'RECENT WORK (newest first)\n- "India cold chain": latest answer "Cold chain market"',
      shown: ["Who leads the market?"],
      today: new Date("2026-10-21T00:00:00Z"),
      call: s.call,
    });
    out[where] = { seen: s.seen, chips: made.chips.map((c) => `${c.kind}: ${c.text}`) };
  }
  const ctx = workspaceContext(LONG) ?? "";
  out.context = {
    workspaceChars: ctx.length,
    workspaceTail: ctx.slice(-120),
    homeChars: (
      homeContext({
        workspaces: [{ id: "w1", name: "x".repeat(10_000), answer: { id: "m1", title: "t" } }],
      })?.text ?? ""
    ).length,
  };
  return { "calls.txt": json(out) };
}
