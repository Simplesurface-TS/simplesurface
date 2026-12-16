// The search writer inside one gather call: after the first search, one small model call writes the further searches
// that widen what the section reads (GPT-Researcher planned its sub-queries the same way, with the first results in
// view). Its prompt (skill + task) and its model are bench content; how many it writes is a gather setting.
import { chatJSON, JSONReplyError, type CallResult } from "../moe-next/llm.js";
import type { Tier } from "../moe-next/models.js";
import { deepSkill, fill, queriesModel, QUERIES_TASK, skillBody, todayWords } from "./content.js";

export type SubQueries = { queries: string[]; usd: number; ms: number; error?: string };

const sumUsd = (calls: CallResult[]) => calls.reduce((s, c) => s + c.usd, 0);

/** The model call, injectable: tests and the offline evals pass recorded replies. */
export type QueryWriter = (o: {
  query: string;
  focus: string;
  found: string[];
  count: number;
  tier: Tier;
  signal?: AbortSignal;
}) => Promise<SubQueries>;

/** The search writer's messages: its skill as the role, its task filled. Content only. */
export function queriesMessages(o: {
  query: string;
  focus: string;
  found: string[];
  count: number;
}): { role: "system" | "user"; content: string }[] {
  return [
    { role: "system", content: skillBody(deepSkill("queries")) },
    {
      role: "user",
      content: fill(QUERIES_TASK(), {
        query: o.query,
        focus: o.focus || o.query,
        found: o.found.length ? o.found.map((t) => `- ${t}`).join("\n") : "(nothing)",
        count: String(o.count),
        today: todayWords(),
      }),
    },
  ];
}

/** Never throws: a failed call gives no further searches, and the gather goes on with the first one's pages. */
export const writeSubQueries: QueryWriter = async ({
  query,
  focus,
  found,
  count,
  tier,
  signal,
}) => {
  const t0 = Date.now();
  if (count < 1) return { queries: [], usd: 0, ms: 0 };
  try {
    const { data, calls } = await chatJSON<{ queries: unknown }>({
      model: queriesModel(tier),
      messages: queriesMessages({ query, focus, found, count }),
      temperature: 0.3,
      maxTokens: 600,
      ...(signal ? { signal } : {}),
    });
    const said = Array.isArray(data.queries) ? data.queries : [];
    const seen = new Set([query.trim().toLowerCase()]);
    const queries: string[] = [];
    for (const q of said) {
      const t = typeof q === "string" ? q.replace(/\s+/g, " ").trim() : "";
      if (!t || seen.has(t.toLowerCase())) continue;
      seen.add(t.toLowerCase());
      queries.push(t.slice(0, 300));
      if (queries.length >= count) break;
    }
    return { queries, usd: sumUsd(calls), ms: Date.now() - t0 };
  } catch (e) {
    const usd = e instanceof JSONReplyError ? sumUsd(e.calls) : 0;
    return { queries: [], usd, ms: Date.now() - t0, error: (e as Error).message.slice(0, 200) };
  }
};
