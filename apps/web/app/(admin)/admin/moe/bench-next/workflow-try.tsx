"use client";

/**
 * "Try the draft" under a workflow on Edit & publish: the admin types one to five cases in the workflow's own input
 * (a question, an ask, or a list of items), sets what it may spend, and presses Run. The server runs the admin's
 * drafts (this workflow and anything it reads) and live on each case (POST …/content/workflow-evals) and returns what
 * each side did and spent; they show side by side. It runs only from the button: never on save or on load.
 */

import { useState } from "react";

import { errorLine } from "@/lib/moe-bench/bench-api";
import {
  runWorkflowEval,
  type WorkflowEvalArm,
  type WorkflowEvalReport,
} from "@/lib/moe-bench/content-api";

import { btnClass, caps, mono } from "./bench-next-ui";
import { costWords } from "./runs-data";

/** The server's limits on one try (routes/admin/moe-content.ts WorkflowEvalBody). */
const MAX_CASES = 5;
const CAP_MIN = 0.05;
const CAP_MAX = 20;

type InputKind = "question" | "brief" | "list";
type Case = { text: string; about: string };

const TRY_COPY = {
  title: "Try the draft",
  intro:
    "Runs your drafts (this workflow and anything it reads) and live on the same cases, side by side. Nothing is saved or sent anywhere. It spends real money, up to the limit below.",
  label: {
    question: "Question",
    brief: "The ask",
    list: "Items, one per line",
  } satisfies Record<InputKind, string>,
  about: "What to find for each item, one per line (optional)",
  caseN: (n: number) => `Case ${n}`,
  add: "Add a case",
  remove: "Remove",
  cap: "Spend at most",
  capHint: `Between $${CAP_MIN.toFixed(2)} and $${CAP_MAX.toFixed(2)}, shared across the cases.`,
  badCap: `Set a limit between $${CAP_MIN.toFixed(2)} and $${CAP_MAX.toFixed(2)}.`,
  run: "Run draft and live",
  running: "Running… this can take a few minutes.",
  spent: (draft: number, live: number) =>
    `Spent: your draft ${costWords(draft)} · live ${costWords(live)}`,
  draft: "Your draft",
  live: "Live",
  noResult: "Handed nothing back.",
} as const;

const STATUS_WORDS: Record<string, string> = {
  done: "Finished",
  failed: "Failed",
  stopped: "Stopped",
  capped: "Stopped at the spend limit",
  waiting: "Stopped before its Start step",
  missing: "No such workflow here",
};

/** "Failed at step check-sources · $0.04". */
function armLine(arm: WorkflowEvalArm): string {
  const status = STATUS_WORDS[arm.status] ?? arm.status;
  const at = arm.failedStep ? ` at step ${arm.failedStep}` : "";
  return `${status}${at} · ${costWords(arm.usd)}`;
}

/** The workflow's input shape (its definition's `input`): what one case is typed as. */
function inputKindOf(definition: unknown): InputKind {
  const input = (definition as { input?: unknown } | null)?.input;
  return input === "brief" || input === "list" ? input : "question";
}

const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** A typed case as the workflow's input; null when it is empty. */
function caseInput(kind: InputKind, c: Case): Record<string, unknown> | null {
  if (kind === "list") {
    const items = lines(c.text);
    if (!items.length) return null;
    const about = lines(c.about);
    return { items, ...(about.length ? { about } : {}) };
  }
  const text = c.text.trim();
  return text ? { text } : null;
}

const FIELD =
  "w-full rounded-md border border-paper-parchment bg-[var(--bn-field)] px-2.5 py-1.5 text-[13px] leading-[1.5] text-ink-black focus:outline-2 focus:-outline-offset-1 focus:outline-accent-amber";

function ArmCell({ title, arm }: { title: string; arm: WorkflowEvalArm }) {
  const bad = arm.status !== "done";
  return (
    <div className="min-w-0">
      <div className={caps}>{title}</div>
      <div
        className={`mt-1 text-[12.5px] font-semibold ${bad ? "text-[var(--bn-bad-ink)]" : "text-[var(--bn-ok-ink)]"}`}
      >
        {armLine(arm)}
      </div>
      {arm.error ? (
        <div className="mt-0.5 text-[12px] text-[var(--bn-bad-ink)]">{arm.error}</div>
      ) : null}
      <pre className="m-0 mt-1.5 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-paper-parchment bg-[var(--bn-field)] p-2 font-body text-[12.5px] leading-[1.5] text-ink-dark">
        {arm.result ?? TRY_COPY.noResult}
      </pre>
    </div>
  );
}

export function WorkflowTry({
  workflowId,
  definition,
}: {
  workflowId: string;
  definition: unknown;
}) {
  const kind = inputKindOf(definition);
  const [cases, setCases] = useState<Case[]>([{ text: "", about: "" }]);
  const [cap, setCap] = useState("1.00");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [report, setReport] = useState<WorkflowEvalReport | null>(null);

  const inputs = cases.map((c) => caseInput(kind, c)).filter((c) => c !== null);
  const capUsd = Number(cap);
  const capOk = Number.isFinite(capUsd) && capUsd >= CAP_MIN && capUsd <= CAP_MAX;

  const setCase = (i: number, patch: Partial<Case>) =>
    setCases((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  const run = async () => {
    if (!capOk) return setNote(TRY_COPY.badCap);
    if (!inputs.length || busy) return;
    setBusy(true);
    setNote(null);
    try {
      setReport(await runWorkflowEval({ workflowId, cases: inputs, capUsd }));
    } catch (err) {
      setNote(errorLine(err, "The try did not run."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-[18px] border-t border-paper-sand pt-3" data-testid="bn-workflow-try">
      <div className={caps}>{TRY_COPY.title}</div>
      <p className="m-0 mt-1 text-[12px] text-ink-medium">{TRY_COPY.intro}</p>
      <div className="mt-2.5 flex flex-col gap-2.5">
        {cases.map((c, i) => (
          <div key={i} className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-ink-dark">
                {TRY_COPY.caseN(i + 1)}
              </span>
              {cases.length > 1 ? (
                <button
                  type="button"
                  className={btnClass({ sm: true })}
                  disabled={busy}
                  onClick={() => setCases((cs) => cs.filter((_, j) => j !== i))}
                >
                  {TRY_COPY.remove}
                </button>
              ) : null}
            </div>
            <textarea
              aria-label={`${TRY_COPY.caseN(i + 1)}: ${TRY_COPY.label[kind]}`}
              placeholder={TRY_COPY.label[kind]}
              rows={kind === "list" ? 4 : 2}
              value={c.text}
              disabled={busy}
              onChange={(e) => setCase(i, { text: e.target.value })}
              className={FIELD}
            />
            {kind === "list" ? (
              <textarea
                aria-label={`${TRY_COPY.caseN(i + 1)}: ${TRY_COPY.about}`}
                placeholder={TRY_COPY.about}
                rows={2}
                value={c.about}
                disabled={busy}
                onChange={(e) => setCase(i, { about: e.target.value })}
                className={FIELD}
              />
            ) : null}
          </div>
        ))}
        {cases.length < MAX_CASES ? (
          <button
            type="button"
            className={`${btnClass({ sm: true })} self-start`}
            disabled={busy}
            onClick={() => setCases((cs) => [...cs, { text: "", about: "" }])}
          >
            {TRY_COPY.add}
          </button>
        ) : null}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-[12.5px] text-ink-dark">
          {TRY_COPY.cap}
          <span className="flex h-[26px] items-center gap-0.5 rounded-md border border-paper-parchment bg-[var(--bn-field)] px-2">
            $
            <input
              type="number"
              aria-label={TRY_COPY.cap}
              min={CAP_MIN}
              max={CAP_MAX}
              step={0.05}
              value={cap}
              disabled={busy}
              onChange={(e) => setCap(e.target.value)}
              className="w-16 border-0 bg-transparent text-right text-ink-black outline-0"
            />
          </span>
        </label>
        <button
          type="button"
          className={btnClass({ sm: true, primary: true })}
          disabled={busy || !inputs.length}
          onClick={() => void run()}
        >
          {TRY_COPY.run}
        </button>
        <span className="text-[12px] text-ink-medium">
          {busy ? TRY_COPY.running : TRY_COPY.capHint}
        </span>
      </div>
      {note ? (
        <div role="alert" className="mt-2 text-[12px] text-[var(--bn-bad-ink)]">
          {note}
        </div>
      ) : null}
      {report ? (
        <div className="mt-3 flex flex-col gap-3" data-testid="bn-workflow-try-report">
          <div className="text-[12.5px] font-semibold text-ink-dark">
            {TRY_COPY.spent(report.cost.draftUsd, report.cost.liveUsd)}
          </div>
          {report.cases.map((c, i) => (
            <div key={i} className="rounded-md border border-paper-parchment p-2.5">
              <div className={mono}>{TRY_COPY.caseN(i + 1)}</div>
              <div className="mt-2 grid grid-cols-2 gap-3 max-[900px]:grid-cols-1">
                <ArmCell title={TRY_COPY.draft} arm={c.draft} />
                <ArmCell title={TRY_COPY.live} arm={c.live} />
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
