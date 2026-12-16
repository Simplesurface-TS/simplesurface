/**
 * The Helper block: one model working with tools, Moe's own loop (moe-next/run.ts runAgentTurn) with a helper config.
 *   - brief: the step's text (or content key), then the library skills it loaded, then the output shape's instruction;
 *   - tools: the allow-list (catalogue/tools.ts), never make_file, put_in_report, place_on_canvas or a workflow
 *     (runAgentTurn is given none of their callbacks either);
 *   - model: a role of the tier (picked per tier on the bench) or a model key;
 *   - budget: the step's, else the tier's standard depth; its cents are a cap no new round passes;
 *   - output: parsed by the shape, with one re-ask on a parse failure;
 *   - shares the run's evidence store, waits in the `helpers` model lane, and stops on the run's signal.
 */
import { CONTENT_MODEL_ROLES, type HelperSpec } from "@simplesurface/shared";
import { runAgentTurn, type TurnStep } from "../moe-next/run.js";
import { chat, type CallResult } from "../moe-next/llm.js";
import {
  MODELS,
  budgetFor,
  modelFor,
  type ModelKey,
  type Tier,
  type TierStep,
} from "../moe-next/models.js";
import type { AgentConfig, Budget } from "../moe-next/agent.js";
import type { EvidenceStore } from "../moe-next/evidence.js";
import type { TurnRecord } from "../moe-next/trace.js";
import { outputShape } from "./catalogue/shapes.js";
import { helperTools, refusedTools } from "./catalogue/tools.js";
import { pickSkills, skillsBrief } from "./library.js";
import { num, text } from "./wires.js";
import { content, registeredDefaults } from "../moe-content/store.js";
import { wfSetting } from "./keys.js";

export type HelperRun = {
  value: unknown;
  /** The reply as written (before the shape parse). */
  answer: string;
  usd: number;
  ms: number;
  skills: string[];
  /** Tools the step asked for that the allow-list did not give it. */
  refused: string[];
  /** Passage ids the reply cites, with their text (kept with the item for checks and resume). */
  cited: Record<string, { url?: string; title?: string; text: string }>;
};

export class HelperError extends Error {
  constructor(
    message: string,
    readonly usd: number
  ) {
    super(message);
  }
}

/** A model call as a metered step (routes/moe/harness-turn.ts meteredSteps reads it as `llm.<step>`). */
export function stepOf(step: string, c: CallResult, tier: Tier): TurnStep {
  return {
    step,
    model: MODELS[c.model].label,
    modelKey: c.model,
    host: c.host,
    tier,
    ms: c.ms,
    usd: c.usd,
    tokens: { in: c.inTok, cached: c.cachedTok, out: c.outTok },
  };
}

/** A role of the tier, or a model key. */
/**
 * A helper's model for the tier, in this order:
 *   1. a bench model key for the role and tier, `model:<role>.<tier>` (e.g. "deep.write" → model:deep.write.casual),
 *      when one is defined: the pick is the bench's, per tier;
 *   2. a role of the tier's table (research, planner, …), picked per tier on the bench too;
 *   3. a model key itself;
 *   4. else the tier's research model (the plain role), so a role the bench has no key for yet still runs.
 */
export function helperModel(tier: Tier, model: string): ModelKey {
  const key = `model:${model}.${tier}`;
  if (registeredDefaults().has(key)) {
    const v = content.get<string>(key);
    if (typeof v === "string" && v in MODELS) return v as ModelKey;
  }
  if ((CONTENT_MODEL_ROLES as readonly string[]).includes(model))
    return modelFor(tier, model as TierStep);
  if (model in MODELS) return model as ModelKey;
  return modelFor(tier, "research");
}

const IDS = /\[([A-Z]\d+(?:\.\d+)?(?:\s*,\s*[A-Z]\d+(?:\.\d+)?)*)\]/g;

/** The passages a text cites, from the evidence store. */
export function citedOf(
  answer: string,
  ev: EvidenceStore
): Record<string, { url?: string; title?: string; text: string }> {
  const out: Record<string, { url?: string; title?: string; text: string }> = {};
  for (const m of answer.matchAll(IDS))
    for (const id of m[1]!.split(/\s*,\s*/)) {
      const p = ev.passages.find((x) => x.id === id);
      if (!p || out[id]) continue;
      const s = ev.sources.find((x) => x.id === p.sourceId);
      out[id] = {
        text: p.text,
        ...(s?.url ? { url: s.url } : {}),
        ...(s?.title ? { title: s.title } : {}),
      };
    }
  return out;
}

export async function runHelper(o: {
  /** wf.<workflow>.<step>[.<item>]: the agent id the record shows. */
  id: string;
  spec: HelperSpec;
  /** What the helper works on, rendered. */
  question: string;
  tier: Tier;
  evidence: EvidenceStore;
  signal: AbortSignal;
  /** The most this helper may spend (US$): the smaller of its own cents and what the run's cap has left. */
  capUsd: number;
  /** Every paid step, as it lands (the run meters and caps on it). */
  onSpend: (usd: number) => void;
  /** Where every paid step goes, as the turn's own do (a turn meters them; a job sums them). */
  sink?: TurnStep[];
  record: TurnRecord;
  today?: string;
  /** deep-research: a page's quality tier, for gather's labels (loaded once per run by the caller). */
  sourceTier?: (url: string) => "standard" | "soft_deny" | "low_quality";
}): Promise<HelperRun> {
  const started = Date.now();
  let usd = 0;
  const spend = (u: number) => {
    usd += u;
    o.onSpend(u);
  };
  /** A call made here (the picker, the re-ask): metered like the loop's. */
  const paid = (step: string, c: CallResult) => {
    o.sink?.push(stepOf(step, c, o.tier));
    spend(c.usd);
  };
  const model = helperModel(o.tier, o.spec.model);
  const shape = outputShape(o.spec.output);
  const brief = text(o.spec.brief);
  const pick = await pickSkills(o.spec.skills, `${brief}\n\n${o.question}`, {
    model: helperModel(o.tier, "planner"),
    signal: o.signal,
  });
  if (pick.call) paid("wf.pick", pick.call);
  if (pick.missing.length)
    throw new HelperError(`not in the library: ${pick.missing.join(", ")}`, usd);
  const wrec = o.record;
  if (wrec.enabled && o.spec.skills)
    wrec.done("note", "wf.skills", {
      input: { helper: o.id, offered: pick.offered ?? null, fixed: Array.isArray(o.spec.skills) },
      output: { picked: pick.skills.map((s) => s.name) },
      usd: pick.call?.usd ?? 0,
    });

  const std = budgetFor(o.tier, "standard");
  const b = o.spec.budget;
  const budget: Budget = {
    rounds: num(b.rounds, std.rounds),
    searches: num(b.searches, std.searches),
    reads: num(b.reads, std.reads),
    minutes: num(b.minutes, std.minutes),
  };
  const ownCap = num(b.cents, () => wfSetting("helper_cents")) / 100;
  const tools = helperTools(o.spec.tools);
  const agent: AgentConfig = {
    id: o.id,
    name: o.id,
    model,
    tools,
    brief: [brief, skillsBrief(pick.skills), shape.instruction].filter(Boolean).join("\n\n"),
  };
  const trace: TurnStep[] = [];
  let seen = 0;
  // Spend is reported as each paid step lands, so the run's cap and Stop see it live.
  const flush = () => {
    for (; seen < trace.length; seen++) {
      o.sink?.push(trace[seen]!);
      spend(trace[seen]!.usd);
    }
  };
  const timer = setInterval(flush, 250);
  let answer: string;
  try {
    const res = await runAgentTurn({
      agent,
      question: o.question,
      depth: "deep",
      tier: o.tier,
      budget,
      signal: o.signal,
      trace,
      turnRecord: o.record,
      evidence: o.evidence,
      spendCapUsd: Math.min(ownCap, o.capUsd),
      answerChecks: false,
      lane: "helpers",
      ...(o.today ? { today: o.today } : {}),
      ...(o.sourceTier ? { sourceTier: o.sourceTier } : {}),
    });
    answer = res.answer;
  } catch (e) {
    clearInterval(timer);
    flush();
    throw new HelperError((e as Error).message || "the helper failed", usd);
  }
  clearInterval(timer);
  flush();

  let parsed = shape.parse(answer);
  if (!parsed.ok) {
    // One re-ask, tools off: the same model rewrites its reply into the shape.
    const res = await chat({
      model,
      messages: [
        { role: "system", content: shape.instruction },
        {
          role: "user",
          content: `Your reply did not fit (${parsed.why}). Rewrite it to fit, keeping every fact and citation.\n\n${answer}`,
        },
      ],
      maxTokens: 8_000,
      lane: "helpers",
      signal: o.signal,
    });
    paid("wf.reshape", res);
    answer = res.message.content?.trim() ?? "";
    parsed = shape.parse(answer);
    if (!parsed.ok)
      throw new HelperError(`its reply did not fit the ${shape.id} shape: ${parsed.why}`, usd);
  }
  return {
    value: parsed.value,
    answer,
    usd,
    ms: Date.now() - started,
    skills: pick.skills.map((s) => s.name),
    refused: refusedTools(o.spec.tools),
    cited: citedOf(answer, o.evidence),
  };
}
