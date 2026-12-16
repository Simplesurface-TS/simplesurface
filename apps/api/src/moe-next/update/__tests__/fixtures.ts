/** Shared fixtures for the smart-update engine tests: a small report, a thread, a scripted model. */
import { documentMap, markdownToDoc, type SimpleDocJSON } from "@simplesurface/simpledoc";
import type { CallOpts, CallResult } from "../../llm.js";
import type { ModelCall } from "../engine.js";
import type { SessionSourceRow, ThreadMessage } from "../material.js";

export const REPORT_MD = `# EV Market Report <!-- ss {"sid":"title00001"} -->

Electric cars are a fast-growing share of new-car sales.

## Market size <!-- ss {"sid":"market0001"} -->

The global EV market was worth $16.1B in 2023 [1].

## Players <!-- ss {"sid":"players001"} -->

BYD and Tesla lead the market.

## Outlook <!-- ss {"sid":"outlook001"} -->

## Sources

1. [IEA Global EV Outlook](https://www.iea.org/reports/global-ev-outlook-2024) — https://www.iea.org/reports/global-ev-outlook-2024
`;

export function reportDoc(md = REPORT_MD): {
  json: SimpleDocJSON;
  map: ReturnType<typeof documentMap>;
} {
  const json = markdownToDoc(md);
  return { json, map: documentMap(json) };
}

export const SOURCES: SessionSourceRow[] = [
  {
    sourceId: "s1",
    url: "https://www.iea.org/reports/global-ev-outlook-2025",
    title: "IEA Outlook 2025",
  },
  { sourceId: "s2", url: "https://example.com/byd-results", title: "BYD annual results" },
  { sourceId: "s3", url: "https://exa.ai/library/abc123", title: "Stub page" },
];

export const THREAD: ThreadMessage[] = [
  {
    sequenceNum: 1,
    role: "user",
    segments: [{ type: "text", text: "How big is the EV market in 2025?" }],
    toolCalls: [],
  },
  {
    sequenceNum: 2,
    role: "assistant",
    segments: [
      { type: "text", text: "## EV market 2025\n\nThe global EV market reached $18.2B in 2025" },
      { type: "cite", sourceIds: ["s1"] },
      { type: "text", text: ".\n\nBYD sold 4.3 million cars" },
      { type: "cite", sourceIds: ["s2", "s3"] },
      { type: "text", text: "." },
    ],
    toolCalls: [],
  },
];

export function result(content: string, usd = 0.001): CallResult {
  return {
    message: { role: "assistant", content },
    finish: "stop",
    host: "fireworks",
    model: "glm-5.3-flash",
    ms: 5,
    inTok: 1000,
    cachedTok: 0,
    outTok: 200,
    thinkTok: 0,
    usd,
  };
}

/** A model that answers the planner with `planner` replies (in order) and every writer from `writer(userText)`. */
export function scriptedModel(script: {
  planner: string[];
  writer?: (user: string, system: string) => string;
}): ModelCall & { calls: CallOpts[] } {
  const calls: CallOpts[] = [];
  let p = 0;
  const fn = (async (o: CallOpts) => {
    calls.push(o);
    const system = String(o.messages[0]?.content ?? "");
    const user = String(o.messages[1]?.content ?? "");
    if (system.includes("You plan"))
      return result(script.planner[Math.min(p++, script.planner.length - 1)]!);
    return result(
      script.writer ? script.writer(user, system) : JSON.stringify({ markdown: "", conflicts: [] })
    );
  }) as ModelCall & { calls: CallOpts[] };
  fn.calls = calls;
  return fn;
}
