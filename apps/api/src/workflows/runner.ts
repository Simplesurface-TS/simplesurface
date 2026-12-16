/**
 * The workflow runner (engine-launch-scope.md §2.4): deliberately small.
 *   - Steps run in list order. A step reads `$input` and named outputs of steps above it, and writes its own.
 *   - One parallel primitive: Fan-out runs one Helper per item of a list, `allSettled` (each item ends done, failed or
 *     not run; a failed item never fails the job), with a concurrency, a per-item and a whole deadline.
 *   - One pause: the Gate (job mode). Phase "offer" runs the steps above it and returns the Start card; phase "run"
 *     (after Start) runs the rest.
 *   - Resume: a state saved after every step and every fan-out item. Done steps and done items are kept; failed and
 *     not-run items run again.
 * It is not a graph engine: no branches, no loops, no nesting (a fan-out's body is a helper spec).
 *
 * What it enforces, whatever the definition says, and nothing else:
 *   - the spend cap: no step or item starts once the run's spend has reached `capUsd`, each helper is held to what is
 *     left, and the run aborts every call in flight the moment its spend passes the cap;
 *   - Stop: the caller's signal reaches every step and every item (the job layer wires it to the DB heartbeat);
 *   - the helper tool allow-list (catalogue/tools.ts, applied in helper.ts).
 * A definition it cannot read, a wire to nothing, an unknown check or target: that step fails, with a plain reason,
 * in the draft run and its evals, before anyone publishes.
 */
import {
  parseWorkflowDefinition,
  type CheckFlag,
  type CheckStep,
  type FanoutStep,
  type GateStep,
  type HandoffStep,
  type HelperSpec,
  type HelperStep,
  type MergeStep,
  type StepStatus,
  type WorkflowDefinition,
  type WorkflowItemResult,
  type WorkflowOffer,
  type WorkflowRunState,
  type WorkflowStep,
  type WorkflowStepResult,
} from "@simplesurface/shared";
import { newEvidence, type EvidenceStore } from "../moe-next/evidence.js";
import type { CallResult } from "../moe-next/llm.js";
import type { Tier } from "../moe-next/models.js";
import type { TurnStep } from "../moe-next/run.js";
import { NOOP_TURN_RECORD, type TurnRecord } from "../moe-next/trace.js";
import { contentHash } from "../moe-content/hash.js";
import { checkTarget } from "./catalogue/checks.js";
import { handoffTarget, type HandoffResult, type RunPlace } from "./catalogue/handoffs.js";
import { HelperError, runHelper, stepOf } from "./helper.js";
import { itemKey, num, resolveWire, stepValue, WireError, type WireScope } from "./wires.js";
import { maxItemsWithoutSignOff, wfSetting } from "./keys.js";

export type RunPhase = "offer" | "run";

export type WorkflowProgress = {
  stepId: string;
  total: number;
  done: number;
  failed: number;
  running: number;
};

export type RunWorkflowInput = {
  workflowId: string;
  /** The definition as stored (parsed here: a definition that does not parse fails the run's first step). */
  definition: unknown;
  input: unknown;
  tier: Tier;
  /**
   * job mode only: "offer" runs up to the Gate and returns its Start card; "run" (after Start) runs the rest. A turn
   * runs everything in one go ("run").
   */
  phase?: RunPhase;
  /** A saved state to resume from (its done steps and items are kept). */
  state?: WorkflowRunState;
  /** The hard cap for this run (US$ of our cost), counting what `state` already spent. */
  capUsd: number;
  /** Stop. */
  signal: AbortSignal;
  place?: RunPlace;
  record?: TurnRecord;
  /** Called after every step and every fan-out item: the job layer saves it (per-item save, resume). */
  save?: (state: WorkflowRunState) => Promise<void> | void;
  onProgress?: (p: WorkflowProgress) => void;
  /** Every metered cost as it lands: the run's spend so far (a job's heartbeat saves it, so a restart can bill it). */
  onSpend?: (spentUsd: number) => void;
  evidence?: EvidenceStore;
  /** Every paid step lands here as it happens (a turn passes its own trace, so the turn's meter charges it). */
  trace?: TurnStep[];
  /**
   * deep-research: the source-quality lookup gather labels pages by (deep-research/source-tiers.ts sourceTierLookup),
   * loaded ONCE per run, here, and handed to every helper. Absent or failing: gather's rule stands in.
   */
  sourceTiers?: () => Promise<(url: string) => "standard" | "soft_deny" | "low_quality">;
  today?: string;
};

export type RunOutcome = {
  /** waiting: stopped at the Gate with its Start card (job mode, phase "offer"). */
  status: "done" | "waiting" | "failed" | "stopped" | "capped";
  state: WorkflowRunState;
  /** The last hand-off's result (what Moe is told). */
  result?: HandoffResult;
  /** The failed step's reason, in plain words. */
  error?: string;
  failedStep?: string;
};

class Halt extends Error {
  constructor(readonly why: "stopped" | "capped") {
    super(why);
  }
}

const now = () => Date.now();
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function render(label: string, v: unknown): string {
  return `${label}:\n${typeof v === "string" ? v : JSON.stringify(v, null, 1)}`;
}

export async function runWorkflow(o: RunWorkflowInput): Promise<RunOutcome> {
  // The record goes by `wrec` (node-coverage.test.ts reads its taps; each passes literal labels).
  const wrec = o.record ?? NOOP_TURN_RECORD;
  const parsed = parseWorkflowDefinition(o.definition);
  const defHash = contentHash(o.definition ?? null);
  const state: WorkflowRunState = o.state
    ? { ...o.state, steps: { ...o.state.steps } }
    : { workflow: o.workflowId, defHash, steps: {}, spentUsd: 0 };
  if (!parsed.ok) {
    const why = `the definition does not read: ${parsed.why}`;
    wrec.done("note", "wf.definition", { output: { error: why } });
    return { status: "failed", state, error: why, failedStep: "(definition)" };
  }
  const def: WorkflowDefinition = parsed.def;
  if (o.state && o.state.defHash !== defHash) {
    const why = "the workflow changed since this job started";
    return { status: "failed", state, error: why, failedStep: "(definition)" };
  }
  const mode = def.mode;
  const phase: RunPhase = mode === "job" ? (o.phase ?? "offer") : "run";
  const evidence = o.evidence ?? newEvidence();
  const sourceTier = o.sourceTiers ? await o.sourceTiers().catch(() => undefined) : undefined;

  // ── the cap and Stop ──
  const ctl = new AbortController();
  // A box, not a `let`: closures set it, and TS would narrow a `let` to null.
  const box: { halt: Halt | null } = { halt: null };
  const stop = (why: "stopped" | "capped") => {
    if (!box.halt) box.halt = new Halt(why);
    if (!ctl.signal.aborted) ctl.abort(box.halt);
  };
  if (o.signal.aborted) stop("stopped");
  const onStop = () => stop("stopped");
  o.signal.addEventListener("abort", onStop, { once: true });
  const spend = (usd: number) => {
    state.spentUsd = round6(state.spentUsd + usd);
    o.onSpend?.(state.spentUsd);
    if (state.spentUsd > o.capUsd) stop("capped");
  };
  const left = () => o.capUsd - state.spentUsd;
  const guard = () => {
    if (box.halt) throw box.halt;
    if (left() <= 0) {
      stop("capped");
      throw box.halt!;
    }
  };
  const save = async () => {
    await o.save?.(state);
  };

  let stepSeq = -1;
  const scope = (): WireScope => ({ input: o.input, steps: state.steps });
  let result: HandoffResult | undefined;

  try {
    for (const step of def.steps) {
      const prior = state.steps[step.id];
      if (prior && (prior.status === "done" || prior.status === "skipped")) continue;
      if (prior?.status === "waiting" && step.block === "gate") {
        if (phase === "offer") return { status: "waiting", state };
        state.steps[step.id] = { ...prior, status: "done" };
        await save();
        continue;
      }
      if (!enabled(step)) {
        state.steps[step.id] = { id: step.id, block: step.block, status: "skipped", usd: 0, ms: 0 };
        continue;
      }
      guard();
      const started = now();
      const spentBefore = state.spentUsd;
      const row = openRow(step, { workflow: o.workflowId, step: step.id, block: step.block });
      stepSeq = row.seq;
      let r: WorkflowStepResult;
      try {
        r = await runStep(step);
      } catch (e) {
        if (e instanceof Halt || box.halt) {
          const why = box.halt?.why ?? (e as Halt).why;
          const kept = state.steps[step.id];
          state.steps[step.id] = {
            ...(kept ?? { id: step.id, block: step.block }),
            status: why,
            usd: round6(state.spentUsd - spentBefore),
            ms: now() - started,
          } as WorkflowStepResult;
          row.end({ status: why });
          throw box.halt ?? e;
        }
        const why = e instanceof WireError || e instanceof HelperError ? e.message : plain(e);
        state.steps[step.id] = {
          ...(state.steps[step.id] ?? {}),
          id: step.id,
          block: step.block,
          status: "failed",
          error: why,
          usd: round6(state.spentUsd - spentBefore),
          ms: now() - started,
        };
        row.fail(new Error(why));
        await save();
        return { status: "failed", state, error: why, failedStep: step.id };
      }
      r.usd = round6(state.spentUsd - spentBefore);
      r.ms = now() - started;
      state.steps[step.id] = r;
      row.end(summary(r));
      await save();
      if (r.status === "waiting") return { status: "waiting", state };
      if (r.status === "failed")
        return { status: "failed", state, error: r.error, failedStep: step.id };
      if (step.block === "handoff" && r.output && typeof r.output === "object")
        result = r.output as HandoffResult;
      if (box.halt) throw box.halt;
    }
    return { status: "done", state, ...(result ? { result } : {}) };
  } catch (e) {
    if (e instanceof Halt || box.halt) {
      await save();
      return { status: (box.halt ?? (e as Halt)).why, state, ...(result ? { result } : {}) };
    }
    throw e;
  } finally {
    o.signal.removeEventListener("abort", onStop);
  }

  // ── blocks ──

  /** The step's row: one literal label per block (the bench maps it to the block's node, shared nodes.ts). */
  function openRow(step: WorkflowStep, input: Record<string, unknown>) {
    switch (step.block) {
      case "helper":
        return wrec.step("note", "wf.helper", input);
      case "fanout":
        return wrec.step("note", "wf.fanout", input);
      case "check":
        return wrec.step("note", "wf.check", input);
      case "merge":
        return wrec.step("note", "wf.merge", input);
      case "handoff":
        return wrec.step("note", "wf.handoff", input);
      case "gate":
        return wrec.step("note", "wf.gate", input);
    }
  }

  function enabled(step: WorkflowStep): boolean {
    if (step.enabled === undefined) return true;
    if (typeof step.enabled === "boolean") return step.enabled;
    return num(step.enabled, 1) !== 0;
  }

  async function runStep(step: WorkflowStep): Promise<WorkflowStepResult> {
    switch (step.block) {
      case "helper":
        return helperStep(step);
      case "fanout":
        return fanoutStep(step);
      case "check":
        return checkStep(step);
      case "merge":
        return mergeStep(step);
      case "handoff":
        return handoffStep(step);
      case "gate":
        return gateStep(step);
    }
  }

  async function helperStep(step: HelperStep): Promise<WorkflowStepResult> {
    const wires = step.in ?? ["$input"];
    const question = wires.map((w) => render(w, resolveWire(w, scope()))).join("\n\n");
    const h = await callHelper(`wf.${o.workflowId}.${step.id}`, step.helper, question, ctl.signal);
    return {
      id: step.id,
      block: "helper",
      status: "done",
      output: h.value,
      ...(h.skills.length ? { skills: h.skills } : {}),
      ...(h.refused.length ? { error: `not offered: ${h.refused.join(", ")}` } : {}),
      usd: 0,
      ms: 0,
    };
  }

  function callHelper(id: string, spec: HelperSpec, question: string, signal: AbortSignal) {
    return runHelper({
      id,
      spec,
      question,
      tier: o.tier,
      evidence,
      signal,
      capUsd: Math.max(0, left()),
      onSpend: spend,
      ...(o.trace ? { sink: o.trace } : {}),
      ...(sourceTier ? { sourceTier } : {}),
      record: wrec,
      ...(o.today ? { today: o.today } : {}),
    });
  }

  async function fanoutStep(step: FanoutStep): Promise<WorkflowStepResult> {
    const list = resolveWire(step.over, scope());
    if (!Array.isArray(list)) throw new WireError(`${step.over} is not a list`);
    const context = (step.with ?? []).map((w) => render(w, resolveWire(w, scope()))).join("\n\n");
    const atOnce = Math.max(
      1,
      Math.round(num(step.concurrency, () => wfSetting("fanout.at_once")))
    );
    const itemS = num(step.item_deadline_s, () => wfSetting("fanout.item_deadline_s"));
    const wholeS = num(step.deadline_s, () => wfSetting("fanout.deadline_s"));
    const keys = list.map((x, i) => itemKey(x, i));
    // Resume: done items are kept; failed and not-run items run again.
    const before = new Map((state.steps[step.id]?.items ?? []).map((it) => [it.key, it]));
    const items: WorkflowItemResult[] = keys.map(
      (key) =>
        (before.get(key)?.status === "done" ? before.get(key) : undefined) ?? {
          key,
          status: "not_run",
          usd: 0,
          ms: 0,
        }
    );
    const r: WorkflowStepResult = {
      id: step.id,
      block: "fanout",
      status: "done",
      items,
      usd: 0,
      ms: 0,
    };
    state.steps[step.id] = r;
    const todo = items.map((it, i) => (it.status === "done" ? -1 : i)).filter((i) => i >= 0);
    const whole = new AbortController();
    const wholeTimer = setTimeout(() => whole.abort(new Error("deadline")), wholeS * 1000);
    let running = 0;
    const progress = () =>
      o.onProgress?.({
        stepId: step.id,
        total: items.length,
        done: items.filter((x) => x.status === "done").length,
        failed: items.filter((x) => x.status === "failed").length,
        running,
      });
    progress();
    let next = 0;
    const worker = async () => {
      for (;;) {
        const i = todo[next++];
        if (i === undefined) return;
        if (box.halt || whole.signal.aborted || left() <= 0) {
          if (!box.halt && left() <= 0) stop("capped");
          return;
        }
        const started = now();
        const spentBefore = state.spentUsd;
        const itemCtl = new AbortController();
        const timer = setTimeout(() => itemCtl.abort(new Error("deadline")), itemS * 1000);
        const signal = AbortSignal.any([ctl.signal, whole.signal, itemCtl.signal]);
        const row = wrec.step(
          "note",
          "wf.item",
          { step: step.id, item: keys[i] },
          { parentSeq: stepSeq >= 0 ? stepSeq : null }
        );
        running++;
        progress();
        try {
          const q = [render(`Item ${i + 1} of ${items.length}`, list[i]), context]
            .filter(Boolean)
            .join("\n\n");
          const h = await callHelper(
            `wf.${o.workflowId}.${step.id}.${keys[i]}`,
            step.helper,
            q,
            signal
          );
          items[i] = {
            key: keys[i]!,
            status: "done",
            value: h.value,
            usd: round6(state.spentUsd - spentBefore),
            ms: now() - started,
            ...(Object.keys(h.cited).length ? { cited: h.cited } : {}),
          };
          row.end({ status: "done" });
        } catch (e) {
          const why = box.halt
            ? null
            : itemCtl.signal.aborted || whole.signal.aborted
              ? "it ran out of time"
              : plain(e);
          items[i] = {
            key: keys[i]!,
            status: why ? "failed" : "not_run",
            ...(why ? { error: why } : {}),
            usd: round6(state.spentUsd - spentBefore),
            ms: now() - started,
          };
          row.end({ status: items[i]!.status, ...(why ? { error: why } : {}) });
        } finally {
          clearTimeout(timer);
          running--;
          progress();
          await save();
        }
      }
    };
    try {
      await Promise.allSettled(Array.from({ length: Math.min(atOnce, todo.length) }, worker));
    } finally {
      clearTimeout(wholeTimer);
    }
    if (box.halt) throw box.halt;
    if (items.length && !items.some((x) => x.status === "done")) {
      r.status = "failed";
      r.error = items.find((x) => x.error)?.error ?? "no item finished";
    }
    return r;
  }

  /** The items a wire names: a whole item step's records, else a list value wrapped as items. */
  function itemsOf(wire: string): WorkflowItemResult[] | null {
    const m = /^\$([a-z][a-z0-9_]*)$/.exec(wire);
    const r = m ? state.steps[m[1]!] : undefined;
    if (r?.items) return r.items;
    const v = resolveWire(wire, scope());
    return Array.isArray(v)
      ? v.map((value, i) => ({
          key: itemKey(value, i),
          status: "done" as const,
          value,
          usd: 0,
          ms: 0,
        }))
      : null;
  }

  async function checkStep(step: CheckStep): Promise<WorkflowStepResult> {
    const target = checkTarget(step.check);
    if (!target) throw new WireError(`the ${step.check} check is not available on this server`);
    const gate =
      (step.mode ?? (wfSetting("check.gate_default") === 1 ? "gate" : "flag")) === "gate";
    const ctx = {
      evidence,
      params: step.params ?? {},
      tier: o.tier,
      signal: ctl.signal,
      spend: (usd: number, what: "search" | "read") => {
        o.trace?.push({ step: what, ms: 0, usd, tier: o.tier });
        spend(usd);
      },
      meterCall: (c: CallResult, label: string) => {
        o.trace?.push(stepOf(label, c, o.tier));
        spend(c.usd);
      },
      record: wrec,
    };
    const items = itemsOf(step.on);
    if (!items) {
      const value = resolveWire(step.on, scope());
      const v = await target.run({ key: step.id, value }, ctx);
      const bad = v.flags.some((f) => !f.ok);
      return {
        id: step.id,
        block: "check",
        status: gate && bad ? "failed" : "done",
        output: v.value === undefined ? value : v.value,
        flags: v.flags,
        ...(gate && bad ? { error: firstProblem(v.flags, step.check) } : {}),
        usd: 0,
        ms: 0,
      };
    }
    const out: WorkflowItemResult[] = [];
    for (const it of items) {
      if (it.status !== "done" && it.status !== "partial") {
        out.push(it);
        continue;
      }
      guard();
      const v = await target.run({ key: it.key, value: it.value, cited: it.cited }, ctx);
      const flags = [...(it.flags ?? []), ...v.flags];
      const bad = v.flags.some((f) => !f.ok);
      out.push({
        ...it,
        ...(v.value === undefined ? {} : { value: v.value }),
        flags,
        ...(gate && bad
          ? { status: "failed" as const, error: `held back: ${firstProblem(v.flags, step.check)}` }
          : {}),
      });
    }
    return { id: step.id, block: "check", status: "done", items: out, usd: 0, ms: 0 };
  }

  function mergeStep(step: MergeStep): WorkflowStepResult {
    const items = itemsOf(step.from);
    if (!items) throw new WireError(`${step.from} is not a list`);
    let order: string[] = [];
    if (step.order_by) {
      const o2 = resolveWire(step.order_by, scope());
      if (!Array.isArray(o2)) throw new WireError(`${step.order_by} is not a list`);
      order = o2.map((x, i) => itemKey(x, i));
    }
    const rank = (k: string) => {
      const i = order.indexOf(k);
      return i < 0 ? order.length : i;
    };
    const kept = items
      .filter((x) =>
        step.done_only === false
          ? x.status !== "not_run"
          : x.status === "done" || x.status === "partial"
      )
      .sort((a, b) => rank(a.key) - rank(b.key));
    const totals: Record<string, number> = {};
    for (const f of step.totals ?? []) totals[f] = 0;
    for (const it of kept)
      for (const fl of it.flags ?? [])
        for (const [k, n] of Object.entries(fl.counts ?? {}))
          if (k in totals && Number.isFinite(n)) totals[k] = totals[k]! + n;
    return {
      id: step.id,
      block: "merge",
      status: "done",
      output: {
        items: kept.map((x) => ({
          key: x.key,
          value: x.value,
          ...(x.flags?.length ? { flags: x.flags } : {}),
          ...(x.cited ? { cited: x.cited } : {}),
        })),
        totals,
        failed: items
          .filter((x) => x.status === "failed")
          .map((x) => ({ key: x.key, why: x.error ?? "" })),
        not_run: items.filter((x) => x.status === "not_run").map((x) => x.key),
      },
      usd: 0,
      ms: 0,
    };
  }

  async function handoffStep(step: HandoffStep): Promise<WorkflowStepResult> {
    const target = handoffTarget(step.to);
    if (!target) throw new WireError(`the ${step.to} hand-off is not available on this server`);
    const value = resolveWire(step.from, scope());
    const title = step.title ? resolveWire(step.title, scope()) : undefined;
    const hctx = {
      workflowId: o.workflowId,
      ...(typeof title === "string" && title.trim() ? { title: title.trim() } : {}),
      def,
      tier: o.tier,
      ...(o.place ? { place: o.place } : {}),
      evidence,
      signal: ctl.signal,
      record: wrec,
    };
    const out = await target.run(value, hctx);
    // Offers afterwards (slides, a file): each is a card with its own Start; one that cannot be made is noted, not fatal.
    const then: string[] = [];
    for (const t of step.then ?? []) {
      try {
        then.push((await handoffTarget(t)!.run(value, hctx)).text);
      } catch (e) {
        then.push(plain(e));
      }
    }
    const output = then.length ? { ...out, text: [out.text, ...then].join("\n\n") } : out;
    return { id: step.id, block: "handoff", status: "done", output, usd: 0, ms: 0 };
  }

  function gateStep(step: GateStep): WorkflowStepResult {
    if (mode !== "job") throw new WireError("a Start card needs a job (mode: job)");
    const shows = resolveWire(step.shows, scope());
    const list = resolveWire(step.items, scope());
    if (!Array.isArray(list)) throw new WireError(`${step.items} is not a list`);
    const perItem = num(step.per_item_cents, 0) / 100;
    const estimateUsd = round6(perItem * list.length);
    const factor = num(step.cap_factor_pct, () => wfSetting("cap_factor_pct")) / 100;
    const signoffUsd = num(step.signoff_above_cents, () => wfSetting("signoff_cents")) / 100;
    const sec = step.seconds_per_item === undefined ? null : num(step.seconds_per_item, 0);
    const offer: WorkflowOffer = {
      stepId: step.id,
      shows,
      items: list.length,
      estimateUsd,
      capUsd: round6(estimateUsd * factor),
      seconds: sec === null ? null : Math.round(sec * list.length),
      signOff: estimateUsd > signoffUsd || list.length > maxItemsWithoutSignOff(o.tier),
    };
    state.offer = offer;
    // Phase "offer" stops here with the card; Start runs phase "run", which passes the gate (above) and goes on.
    return { id: step.id, block: "gate", status: "waiting", output: offer, usd: 0, ms: 0 };
  }
}

function firstProblem(flags: readonly CheckFlag[], check: string): string {
  return flags.find((f) => !f.ok)?.text ?? `the ${check} check failed`;
}

function plain(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return (m || "it failed").slice(0, 300);
}

function summary(r: WorkflowStepResult): Record<string, unknown> {
  const status: StepStatus = r.status;
  return {
    status,
    usd: r.usd,
    ...(r.items
      ? {
          items: r.items.length,
          done: r.items.filter((x) => x.status === "done").length,
          failed: r.items.filter((x) => x.status === "failed").length,
        }
      : {}),
    ...(r.skills ? { skills: r.skills } : {}),
    ...(r.error ? { error: r.error } : {}),
  };
}

/** The value a finished step left (for callers that show a step's output). */
export { stepValue };
