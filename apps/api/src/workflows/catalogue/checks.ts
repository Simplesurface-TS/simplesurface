/**
 * The Check-target catalogue (model infers, code verifies). A check is a product feature a workflow chooses to run on a
 * step's output, never validation of the workflow. Lane L3 registers the implementations (citation, number_grade,
 * notfound_cut) from its own module with `registerCheck`; this file holds only the interface and the registry.
 *
 * The runner calls `run` once per item of a fan-out (or once for a single output). In `flag` mode the verdict's flags
 * are attached and the item is kept; in `gate` mode an item with any failing flag is held back (status "failed",
 * "held back by <check>"), and a failing single output fails the step.
 */
import type {
  CheckFlag,
  WorkflowCheckId,
  WorkflowItemResult,
  WorkflowShapeId,
} from "@simplesurface/shared";
import type { EvidenceStore } from "../../moe-next/evidence.js";
import type { CallResult } from "../../moe-next/llm.js";
import type { Tier } from "../../moe-next/models.js";
import type { TurnRecord } from "../../moe-next/trace.js";

export type CheckInput = {
  /** The item's key (or the step id for a single output). */
  key: string;
  value: unknown;
  /** The passages the value cites, as saved with it (they survive a restart; the evidence store may not). */
  cited?: WorkflowItemResult["cited"];
};

export type CheckContext = {
  /** The run's shared evidence store (every helper of the run added to it). After a resume it holds only what ran since. */
  evidence: EvidenceStore;
  /** The step's `params` (the thresholds the check exposes). */
  params: Readonly<Record<string, number | string | boolean>>;
  tier: Tier;
  signal: AbortSignal;
  /** A model call the check made: metered (provider, model, tokens) and held to the run's cap. */
  meterCall(c: CallResult, label: string): void;
  /** A search or page read the check made (Exa): metered and held to the cap. */
  spend(usd: number, what: "search" | "read"): void;
  record: TurnRecord;
};

export type CheckVerdict = {
  flags: CheckFlag[];
  /** The value as the check leaves it (notfound_cut cuts the not-found list off the text); absent = unchanged. */
  value?: unknown;
};

export type CheckTarget = {
  id: WorkflowCheckId;
  /** The shapes it reads; another shape fails the step with a plain reason. */
  accepts: readonly WorkflowShapeId[] | "any";
  run(item: CheckInput, ctx: CheckContext): Promise<CheckVerdict>;
};

const registry = new Map<WorkflowCheckId, CheckTarget>();

/** Adds a check target (one per id; a second registration replaces the first, for tests). */
export function registerCheck(t: CheckTarget): void {
  registry.set(t.id, t);
}

export const checkTarget = (id: WorkflowCheckId): CheckTarget | undefined => registry.get(id);

/** Test hook. */
export function __unregisterCheckForTests(id: WorkflowCheckId): void {
  registry.delete(id);
}
