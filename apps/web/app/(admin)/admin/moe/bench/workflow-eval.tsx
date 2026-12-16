"use client";

/**
 * "Try the draft" for one workflow (the Workflows tab): runs the admin's draft of it, and every draft it reads, against
 * live on a few cases (POST /admin/moe/bench/content/workflow-evals), and shows per case what each arm did (the step
 * that failed and why, what it handed off) and the cost draft against live, in the bench's cost words. Nothing is
 * written anywhere; a job runs through its Gate.
 */

import { useState } from "react";

import { errorLine, formatUsd } from "@/lib/moe-bench/bench-api";
import {
  costWords,
  runWorkflowEval,
  type WorkflowEvalArm as Arm,
  type WorkflowEvalReport,
} from "@/lib/moe-bench/content-api";
import { Caps, Mono, btnClass } from "./bench-ui";

export const EVAL_COPY = {
  title: "Try the draft",
  cases: "Cases (a JSON list of inputs, up to 5)",
  cap: "Spend at most (US$)",
  run: "Run draft and live",
  running: "Running…",
  badCases: "Cases must be a JSON list of 1 to 5 inputs.",
  draft: "Draft",
  live: "Live",
} as const;

const SAMPLE: Record<string, unknown> = {
  question: { text: "What is the market size of quick-service restaurants in the UK?" },
  brief: { text: "Quick-service restaurants in the UK: size, growth, players." },
  list: { items: ["McDonald's", "KFC"], about: ["UK revenue", "outlets"] },
};

function ArmCell({ arm }: { arm: Arm }) {
  return (
    <div className="flex flex-col gap-0.5 text-xs">
      <span className="font-semibold">
        {arm.status}
        {arm.failedStep ? ` at ${arm.failedStep}` : ""} · {formatUsd(arm.usd)}
      </span>
      {arm.error ? <span className="text-[var(--bench-red-ink)]">{arm.error}</span> : null}
      {arm.result ? (
        <span className="line-clamp-3 text-[var(--bench-ink-3)]">{arm.result}</span>
      ) : null}
    </div>
  );
}

export function WorkflowEval({ workflowId, input }: { workflowId: string; input: string }) {
  const [cases, setCases] = useState(() =>
    JSON.stringify([SAMPLE[input] ?? SAMPLE.question], null, 1)
  );
  const [cap, setCap] = useState("1");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [report, setReport] = useState<WorkflowEvalReport | null>(null);

  const run = async () => {
    let list: unknown;
    try {
      list = JSON.parse(cases);
    } catch {
      list = null;
    }
    if (!Array.isArray(list) || list.length < 1 || list.length > 5)
      return setNote(EVAL_COPY.badCases);
    setBusy(true);
    setNote(null);
    try {
      setReport(await runWorkflowEval({ workflowId, cases: list, capUsd: Number(cap) || 1 }));
    } catch (err) {
      setNote(errorLine(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="flex flex-col gap-2 border-t border-[var(--bench-line)] pt-3"
      data-testid="workflow-eval"
    >
      <Caps>{EVAL_COPY.title}</Caps>
      <label className="flex flex-col gap-1 text-xs">
        {EVAL_COPY.cases}
        <textarea
          aria-label={EVAL_COPY.cases}
          value={cases}
          rows={4}
          spellCheck={false}
          onChange={(e) => setCases(e.target.value)}
          className="rounded-md border border-[var(--bench-tile-line)] p-2 font-mono text-xs"
        />
      </label>
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-1 text-xs">
          {EVAL_COPY.cap}
          <input
            aria-label={EVAL_COPY.cap}
            value={cap}
            onChange={(e) => setCap(e.target.value)}
            className="h-[26px] w-16 rounded-md border border-[var(--bench-tile-line)] px-1.5 text-xs"
          />
        </label>
        <button
          type="button"
          className={btnClass("primary", true)}
          disabled={busy}
          onClick={() => void run()}
        >
          {busy ? EVAL_COPY.running : EVAL_COPY.run}
        </button>
      </div>
      {note ? <p className="m-0 text-xs text-[var(--bench-red-ink)]">{note}</p> : null}
      {report ? (
        <div className="flex flex-col gap-2" data-testid="workflow-eval-report">
          <p className="m-0 text-xs">{costWords(report.cost)}</p>
          {report.cases.map((c, i) => (
            <div
              key={i}
              className="grid grid-cols-[auto_1fr_1fr] gap-2 rounded-md border border-[var(--bench-line)] p-2"
            >
              <Mono>{i + 1}</Mono>
              <div>
                <Caps>{EVAL_COPY.draft}</Caps>
                <ArmCell arm={c.draft} />
              </div>
              <div>
                <Caps>{EVAL_COPY.live}</Caps>
                <ArmCell arm={c.live} />
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
