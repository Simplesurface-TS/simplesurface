/**
 * Moe calls a published workflow as a tool. Every `workflow:<id>` that resolves in the turn's content scope (published,
 * or the admin's draft in a bench chat), reads as a definition, is on for the tier (setting:wf.<tier>.enabled and the
 * definition's `tiers`) and does not clash with another tool's name is offered to Moe with the definition's own name,
 * description and reach line. The bench turns one off by unpublishing it or by its `tiers`; no code.
 *
 * A turn-mode workflow runs inside the call, held to what is left of the turn's spend boundary, its steps metered on
 * the turn's own trace, stopped by the turn's Stop. A job-mode workflow runs the steps above its Gate the same way
 * (held to setting:wf.planning_cap_cents too), then its Start card goes under the answer (the caller's `offerJob`);
 * it starts only from the card's Start button. A job whose first steps fail or run out makes no card.
 */
import {
  WORKFLOW_INPUT_SCHEMAS,
  parseWorkflowDefinition,
  type WorkflowDefinition,
} from "@simplesurface/shared";
import type { ToolSpec } from "../moe-next/llm.js";
import type { Tier } from "../moe-next/models.js";
import type { TurnStep } from "../moe-next/run.js";
import type { ToolName, WorkflowCalls } from "../moe-next/tools.js";
import type { TurnRecord } from "../moe-next/trace.js";
import { dynamicKeys, dynamicValue } from "../moe-content/store.js";
import type { RunPlace } from "./catalogue/handoffs.js";
import { runWorkflow, type RunOutcome } from "./runner.js";
import { text } from "./wires.js";
import { wfCopy, wfSetting, workflowsOn } from "./keys.js";

/** Moe's own tools: a workflow may not take one of these names. */
const MOE_TOOL_NAMES: ReadonlySet<ToolName | string> = new Set([
  "search",
  "read",
  "calculate",
  "place_on_canvas",
  "change_on_canvas",
  "make_file",
  "put_in_report",
]);

export type OfferedWorkflow = { id: string; def: WorkflowDefinition; definition: unknown };

/** The workflows Moe is offered on this tier, in the current content scope. */
export function offeredWorkflows(tier: Tier): OfferedWorkflow[] {
  if (!workflowsOn(tier)) return [];
  const seen = new Set<string>();
  const out: OfferedWorkflow[] = [];
  for (const key of dynamicKeys("workflow:")) {
    const definition = dynamicValue(key);
    const p = parseWorkflowDefinition(definition);
    if (!p.ok) continue;
    const def = p.def;
    if (def.tiers && !def.tiers.includes(tier)) continue;
    if (MOE_TOOL_NAMES.has(def.tool.name) || seen.has(def.tool.name)) continue;
    seen.add(def.tool.name);
    out.push({ id: key.slice("workflow:".length), def, definition });
  }
  return out;
}

const str = (description: string) => ({ type: "string", description });
const PARAMETERS: Record<WorkflowDefinition["input"], object> = {
  brief: {
    type: "object",
    properties: {
      text: str("What the analyst asked for, in full, in your words."),
      region: str("Region, when the analyst named one."),
      period: str("Period, when the analyst named one."),
      currency: str("Currency, when the analyst named one."),
      must_haves: {
        type: "array",
        items: { type: "string" },
        description: "Things the analyst said must be in it.",
      },
    },
    required: ["text"],
  },
  question: {
    type: "object",
    properties: { text: str("The question, in full.") },
    required: ["text"],
  },
  list: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: { type: "string" },
        description: "The things to work through, one each.",
      },
      about: {
        type: "array",
        items: { type: "string" },
        description: "What to find for each one.",
      },
      text: str("Anything else the analyst asked."),
    },
    required: ["items"],
  },
};

function specOf(w: OfferedWorkflow): ToolSpec {
  const when = w.def.tool.when ? text(w.def.tool.when) : "";
  return {
    type: "function",
    function: {
      name: w.def.tool.name,
      description: [text(w.def.tool.description), when].filter(Boolean).join("\n\n"),
      parameters: PARAMETERS[w.def.input],
    },
  };
}

/**
 * The workflows for one turn, as runAgentTurn's `workflows` takes them. Absent workflows (none offered, or none
 * readable) give no specs, so the turn's tool list is byte for byte today's.
 */
/** A job-mode workflow reached its Gate inside the turn: the caller saves the Start card and shows it under the answer. */
export type OfferJob = (o: {
  workflowId: string;
  definition: unknown;
  def: WorkflowDefinition;
  input: unknown;
  outcome: RunOutcome;
}) => Promise<{ jobId: string }>;

export function workflowTools(o: {
  tier: Tier;
  place?: RunPlace;
  record?: TurnRecord;
  /** Saves and shows a job's Start card (the orchestrator's). Absent: a job-mode workflow cannot be offered here. */
  offerJob?: OfferJob;
  /** deep-research: the source-quality lookup for gather, loaded once per workflow run. */
  sourceTiers?: () => Promise<(url: string) => "standard" | "soft_deny" | "low_quality">;
}): (env: { trace: TurnStep[]; signal?: AbortSignal; leftUsd: () => number }) => WorkflowCalls {
  return (env) => {
    let offered: OfferedWorkflow[];
    try {
      offered = offeredWorkflows(o.tier);
    } catch {
      offered = [];
    }
    const byName = new Map(offered.map((w) => [w.def.tool.name, w]));
    return {
      specs: offered
        .map((w) => {
          try {
            return specOf(w);
          } catch {
            byName.delete(w.def.tool.name);
            return null;
          }
        })
        .filter((s): s is ToolSpec => !!s),
      has: (name) => byName.has(name),
      async call(name, args) {
        const w = byName.get(name)!;
        const input = WORKFLOW_INPUT_SCHEMAS[w.def.input].safeParse(args);
        if (!input.success)
          return `The arguments for ${name} did not fit: ${input.error.issues
            .slice(0, 3)
            .map((i) => `${i.path.join(".")} ${i.message}`)
            .join("; ")}.`;
        const job = w.def.mode === "job";
        if (job && !o.offerJob) return wfCopy("TOOL_NO_CARD", { title: w.def.title }, "prompt");
        // A job: the steps above its Gate run here, on this turn's meter, held to the planning cap and what is left
        // of the turn; the rest waits for Start. A turn: everything runs here, held to what is left of the turn.
        const out = await runWorkflow({
          workflowId: w.id,
          definition: w.definition,
          input: input.data,
          tier: o.tier,
          ...(job ? { phase: "offer" as const } : {}),
          capUsd: Math.max(
            0,
            job ? Math.min(wfSetting("planning_cap_cents") / 100, env.leftUsd()) : env.leftUsd()
          ),
          signal: env.signal ?? new AbortController().signal,
          trace: env.trace,
          ...(o.sourceTiers ? { sourceTiers: o.sourceTiers } : {}),
          ...(o.place ? { place: o.place } : {}),
          ...(o.record ? { record: o.record } : {}),
        });
        if (job && out.status === "waiting") {
          await o.offerJob!({
            workflowId: w.id,
            definition: w.definition,
            def: w.def,
            input: input.data,
            outcome: out,
          });
          return wfCopy("TOOL_JOB", { title: w.def.title }, "prompt");
        }
        if (out.status === "done") return out.result?.text ?? "Done.";
        // Model-facing, with no billing claim: in a turn its steps are charged on the turn's own meter.
        if (out.status === "failed")
          return wfCopy(
            "TOOL_FAILED",
            { title: w.def.title, why: out.error ?? "a step failed" },
            "prompt"
          );
        // Stopped or at the turn's boundary: what is kept goes back, said plainly.
        return [
          wfCopy(out.status === "capped" ? "TOOL_CAPPED" : "TOOL_STOPPED", {}, "prompt"),
          out.result?.text ?? "",
        ]
          .filter(Boolean)
          .join("\n\n");
      },
    };
  };
}
