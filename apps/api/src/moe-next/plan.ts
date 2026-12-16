// Sizing a question before the research loop runs: how deep to go, and which angles to look from. A cheap helper
// model does it in one call, so the analyst does not have to choose a mode and a one-fact question does not pay for a
// deep run. Ported from the deck POC's thread runner (an internal lab repository, src/moe/run.ts, planTurn).
import { chatJSON } from "./llm.js";
import { DEFAULT_TIER, MODELS, budgetFor, clampBudget, modelFor, type Tier } from "./models.js";
import type { Budget, Depth } from "./agent.js";
import type { TurnStep } from "./run.js";
import { mirrorTurnStep, NOOP_TURN_RECORD, type TurnRecord } from "./trace.js";
import { defineNumber, defineTable, defineText, fill } from "../moe-content/store.js";

/** The depths the planner may pick. `review` is set by the caller, never chosen here. */
const PICKABLE: Depth[] = ["quick", "standard", "deep"];

const MAX_ANGLES = 6;
/** The sizing call's output room. */
const PLAN_MAX_TOKENS = 1500;
// content/quickwins: the planner's numbers are settings; the depth names, the fallback depth and the effort stay code.
const maxAngles = defineNumber("setting:plan.max_angles", MAX_ANGLES);
const planMaxTokens = defineNumber("setting:plan.max_tokens", PLAN_MAX_TOKENS);

/** What the planner asked for beyond the depth (serious tier): any it left out or got wrong is absent. */
export type PlanAsk = { rounds?: number; searches?: number; reads?: number };

export type Plan = {
  depth: Depth;
  /** A few words on why, shown to the analyst with the depth. Empty when the sizing step failed. */
  why: string;
  angles: string[];
  /**
   * Serious tier only: the research limits for this turn, as the planner asked (`asked`) and as code allowed
   * (`budget`: the asked ones held to the tier's budget for the depth, the rest the tier's own). Never above what the
   * tier allows for the depth; the casual tier's planner sets none.
   */
  asked?: PlanAsk;
  budget?: Budget;
};

const SIZING = `You size a business research question before an analyst researches it with web search.
Pick the depth:
- "quick": one fact, figure, definition or date that one good source settles.
- "standard": a typical question needing several sources (a company profile, a trend, a regulation, a short comparison).
- "deep": market sizing, many companies or countries, a long comparison, or anything needing many figures reconciled.
Follow-up questions that refine an earlier answer are usually "quick" or "standard".
Also give 2 to 6 search angles: short phrases naming what to look for and where (e.g. "annual reports of the top 3 players").
`;
const SIZING_FORMAT = `Return JSON: {"depth":"quick|standard|deep","why":"<under 15 words>","angles":["..."]}`;
const sizing = defineText("prompt:plan.SIZING", SIZING);

/**
 * The serious tier's research-plan words (content/quickwins): `line` is one depth's maximums, `brief` holds the three
 * lines. The numbers come from the tier's budget; the JSON it returns (AGENDA_FORMAT) stays code, like SIZING_FORMAT.
 */
const agendaWords = defineTable("prompt:plan.AGENDA", {
  brief: `You set the research plan; these are the maximums you may use for this question:
{{quick}}
{{standard}}
{{deep}}
Also give "rounds", "searches" and "reads" for this question: whole numbers, each no more than the maximum for the depth you picked, as many as the question needs and no more. Code holds you to the maximums.`,
  line: "- {{depth}}: at most {{rounds}} rounds, {{searches}} searches, {{reads}} page reads",
});
const AGENDA_FORMAT = `Return JSON: {"depth":"quick|standard|deep","why":"<under 15 words>","angles":["..."],"rounds":0,"searches":0,"reads":0}`;

/** The serious tier's planner sets the research plan too: the limits it may use, per depth, are the tier's budget. */
function agendaBrief(tier: Tier): string {
  // trial merge: quickwins' template (prompt:plan.AGENDA) filled with budgets' store-backed numbers (budgetFor).
  const w = agendaWords();
  const line = (d: "quick" | "standard" | "deep") => {
    const b = budgetFor(tier, d);
    return fill(w.line, {
      depth: d,
      rounds: String(b.rounds),
      searches: String(b.searches),
      reads: String(b.reads),
    });
  };
  return `${fill(w.brief, { quick: line("quick"), standard: line("standard"), deep: line("deep") })}\n${AGENDA_FORMAT}`;
}

/** The sizing prompt for a tier: casual as it always was; serious adds the research plan. */
export const sizingFor = (tier: Tier): string =>
  tier === "serious" ? `${sizing()}${agendaBrief(tier)}` : `${sizing()}${SIZING_FORMAT}`;

/**
 * Sizes one question. Never throws: a sizing step that fails costs the turn nothing but a default, so the research
 * still runs at standard depth.
 */
export async function planTurn(input: {
  question: string;
  /** Earlier questions in this conversation, oldest first — a follow-up is usually smaller than it looks. */
  priorQuestions?: string[];
  /** Name of a document given with the question, if any. */
  contextName?: string;
  signal?: AbortSignal;
  /** The tier this turn runs on: it picks the sizing model (models.ts TIERS). Default casual. */
  tier?: Tier;
  /** Receives the paid step, so the caller meters it with the rest of the turn. */
  trace?: TurnStep[];
  /** The Moe bench's record of the turn: the sizing call is mirrored into it as a model row. */
  turnRecord?: TurnRecord;
}): Promise<Plan> {
  const tier = input.tier ?? DEFAULT_TIER;
  const prior = (input.priorQuestions ?? []).filter((q) => q.trim());
  try {
    const agenda = tier === "serious";
    const { data, calls } = await chatJSON<{
      depth: string;
      why: string;
      angles: unknown[];
      rounds: unknown;
      searches: unknown;
      reads: unknown;
    }>({
      model: modelFor(tier, "planner"),
      effort: "low",
      maxTokens: planMaxTokens(),
      signal: input.signal,
      messages: [
        { role: "system", content: sizingFor(tier) },
        {
          role: "user",
          content: [
            prior.length
              ? `Earlier questions in this conversation:\n${prior.map((q) => `- ${q}`).join("\n")}`
              : "",
            input.contextName ? `Attached document: ${input.contextName}` : "",
            `Question: ${input.question}`,
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      ],
    });
    for (const c of calls) {
      const step: TurnStep = {
        step: "plan",
        model: MODELS[c.model].label,
        modelKey: c.model,
        host: c.host,
        tier,
        ms: c.ms,
        usd: c.usd,
        tokens: { in: c.inTok, cached: c.cachedTok, out: c.outTok },
      };
      input.trace?.push(step);
      mirrorTurnStep(input.turnRecord ?? NOOP_TURN_RECORD, { ...step, call: c });
    }
    const depth = PICKABLE.find((d) => d === data.depth) ?? "standard";
    const angles = Array.isArray(data.angles)
      ? data.angles
          .map((a) => String(a).trim())
          .filter(Boolean)
          .slice(0, maxAngles())
      : [];
    const plan: Plan = { depth, why: String(data.why ?? "").trim(), angles };
    if (agenda) {
      // The planner's limits, as a whole number above zero or not at all; code holds them to the tier's budget.
      const count = (v: unknown) => {
        const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
        return Number.isFinite(n) && n >= 1 ? Math.round(n) : undefined;
      };
      const asked: PlanAsk = {
        ...(count(data.rounds) !== undefined ? { rounds: count(data.rounds) } : {}),
        ...(count(data.searches) !== undefined ? { searches: count(data.searches) } : {}),
        ...(count(data.reads) !== undefined ? { reads: count(data.reads) } : {}),
      };
      const allowed = budgetFor(tier, depth);
      plan.asked = asked;
      plan.budget = clampBudget({ ...allowed, ...asked }, allowed);
    }
    return plan;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    return { depth: "standard", why: "", angles: [] };
  }
}
