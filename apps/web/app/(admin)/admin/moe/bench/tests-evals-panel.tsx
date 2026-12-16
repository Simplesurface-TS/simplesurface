"use client";

/**
 * Run tests & evals (the EditTests board).
 *
 * - Contract tests, per changed key (POST …/tests): "13 of 14 pass". A fail turns Publish off; a warning doesn't.
 * - Evals: recorded turns replayed with draft and with live (use-content-eval.ts). The source is the dock's chat; pick
 *   how many turns, a spend cap and the mode, then start. Each graded turn shows live against draft as check counts
 *   and what changed, and a turn opens its reply diff. Evals inform; they never block Publish.
 * - An eval whose draft arm ran without the drafts (or whose live arm ran with them) is invalid: it reads "Draft not
 *   applied · eval invalid" and shows no score.
 */

import { useEffect, useMemo, useState } from "react";
import {
  evalCostDiff,
  type EvalResponse,
  type EvalResultRow,
  type TestsResponse,
} from "@simplesurface/shared";

import { errorLine, formatUsd } from "@/lib/moe-bench/bench-api";
import { TERM_HINTS } from "./bench-help";
import { HereLine } from "./bench-tour";
import { Banner, Caps, Icon, KindChip, Mono, NameAndKey, Pill, btnClass } from "./bench-ui";
import {
  canPublish,
  keyLabel,
  kindChipOf,
  wordDiff,
  runContentTests,
  testTally,
  type ContentStore,
  costWords,
  turnCostWords,
} from "@/lib/moe-bench/content-api";

// The word diff is shared with the new Bench (lib/moe-bench/content-api.ts).
export { wordDiff } from "@/lib/moe-bench/content-api";
import { TestLines } from "./content-editor";
import { DocEval } from "./doc-eval";
import { EVAL_DEFAULTS, type ContentEval } from "./use-content-eval";
import { ThemeSamplePanel } from "./theme-sample-panel";

export const TESTS_COPY = {
  title: "Run tests & evals",
  lastRun: (at: string) => `last run ${at}`,
  failing: (n: number) =>
    `${n} automatic ${n === 1 ? "test fails" : "tests fail"} · Publish is off`,
  allPass: "Every automatic test passes · Publish is on",
  storeOff: "Every automatic test passes · Publish is off while the content store is off",
  contract: "Automatic tests · for each change",
  tally: (p: number, t: number) => `${p} of ${t} pass`,
  rerun: "Run the tests again",
  running: "Running the automatic tests…",
  evals: "Evals · recorded turns replayed, live and draft",
  evalsSource: (n: number, tier: string | null, dock = true) =>
    `${dock ? "this chat" : "the run on screen"} · ${n} ${n === 1 ? "turn" : "turns"}${tier ? ` · ${tier}` : ""}`,
  noChat:
    "Evals replay a chat's recorded turns. Ask in the dock, or load a recorded run (Open a chat in the dock's header, or the Runs tab); either one is replayed.",
  turns: "Turns",
  cap: "Spend cap ($)",
  mode: "Mode",
  modes: { both: "Draft and live", vs_recording: "Draft against the recording" },
  start: "Start evals",
  stop: "Stop",
  spent: (s: number, cap: number) => `${formatUsd(s)} of ${formatUsd(cap)}`,
  stale: "stale: drafts changed",
  noChange: "no change",
  nowPasses: (id: string) => `${id} now passes`,
  nowFails: (id: string) => `${id} now fails`,
  turnLabel: (item: number, turn: number, items: number) =>
    `${items > 1 ? `Chat ${item + 1} · ` : ""}Turn ${turn + 1}`,
  checks: (r: EvalResultRow | undefined) =>
    r ? `${r.checks.filter((c) => c.passed).length} of ${r.checks.length}` : "—",
  replyDiff: (label: string) => `Reply diff · ${label}`,
  liveReply: "Live reply today",
  recordedReply: "Recorded reply",
  draftReply: "Draft",
  /** Per arm, the checks passed over every graded turn: "live 5 of 6 checks → draft 5 of 6 checks · same on both". */
  summary: (ev: EvalResponse) => {
    const c = checkTotals(ev);
    const arm = (x: { passed: number; total: number }) =>
      x.total ? `${x.passed} of ${x.total} checks` : "no checks";
    const same = c.live && c.live.passed === c.draft.passed && c.live.total === c.draft.total;
    const cost = costWords(evalCost(ev));
    return `${c.live ? `live ${arm(c.live)} → ` : ""}draft ${arm(c.draft)}${same ? " · same on both" : ""} · ${formatUsd(ev.summary.usd)}${cost ? ` · ${cost}` : ""}`;
  },
  close: "Close",
  goPublish: "Go to Publish",
  invalid: "Draft not applied · eval invalid",
  invalidWhy: (why: string) => `Draft not applied · eval invalid (${why})`,
  capRange: "The spend cap is a dollar amount from 0.05 to 20.",
  turnsRange: "Turns is a whole number from 1 to 10.",
  open: "Reply diff",
  oneDocument: (arm: "live" | "draft") =>
    `Only the ${arm} arm kept its simpledoc (the other wrote none, or it was dropped after 90 days).`,
} as const;

/** The eval's cost, draft against live: the server's, else worked out here (an eval stored before it had one). */
export function evalCost(ev: Pick<EvalResponse, "mode" | "plan" | "results" | "summary">) {
  return ev.summary?.cost ?? evalCostDiff(ev.mode, ev.plan ?? [], ev.results ?? []);
}

/** Checks passed and run per arm, over the eval's graded turns (the summary's own counts are whole turns). */
export function checkTotals(ev: Pick<EvalResponse, "results" | "mode">) {
  const sum = (arm: "draft" | "live") => {
    let passed = 0;
    let total = 0;
    // A row that ran on the wrong content is not counted (the eval reads invalid instead).
    for (const r of ev.results)
      if (r.arm === arm && !resultInvalid(r)) {
        total += r.checks.length;
        passed += r.checks.filter((c) => c.passed).length;
      }
    return { passed, total };
  };
  return { live: ev.mode === "both" ? sum("live") : null, draft: sum("draft") };
}

/** The eval form's bounds (StartEvalBodySchema). */
export const EVAL_LIMITS = { n: [1, 10], capUsd: [0.05, 20] } as const;

/** A typed spend cap, or null when it isn't a number in range. */
export function parseCap(raw: string): number | null {
  const v = Number(raw.trim());
  return raw.trim() !== "" &&
    Number.isFinite(v) &&
    v >= EVAL_LIMITS.capUsd[0] &&
    v <= EVAL_LIMITS.capUsd[1]
    ? v
    : null;
}

/** A typed turn count, or null when it isn't a whole number in range. */
export function parseTurns(raw: string): number | null {
  const v = Number(raw.trim());
  return raw.trim() !== "" && Number.isInteger(v) && v >= EVAL_LIMITS.n[0] && v <= EVAL_LIMITS.n[1]
    ? v
    : null;
}

/** A graded turn that didn't run on the content its arm needs: the draft arm without drafts, the live arm with them. */
export const resultInvalid = (r: EvalResultRow | undefined): boolean =>
  !!r && r.draftApplied !== (r.arm === "draft");

/** The eval is invalid as a whole: the server says so, or one of its rows did not run on its arm's content. */
export const evalInvalid = (ev: EvalResponse): string | null =>
  ev.summary.invalid ?? (ev.results.some(resultInvalid) ? "a turn ran on the wrong content" : null);

// ---------------------------------------------------------------------------
// Word diff (live or recorded reply against the draft reply)
// ---------------------------------------------------------------------------

export type DiffPart = { op: "same" | "add" | "del"; text: string };
/** What a turn's checks did between live (or the recording) and draft: "voice_clean now passes", or no change. */
export function checkChange(live: EvalResultRow | undefined, draft: EvalResultRow | undefined) {
  if (!live || !draft) return null;
  const was = new Map(live.checks.map((c) => [c.id, c.passed]));
  const lines: string[] = [];
  for (const c of draft.checks) {
    const before = was.get(c.id);
    if (before === false && c.passed) lines.push(TESTS_COPY.nowPasses(c.id));
    if (before === true && !c.passed) lines.push(TESTS_COPY.nowFails(c.id));
  }
  return lines.length ? lines.join(" · ") : TESTS_COPY.noChange;
}

function ReplyDiff({
  label,
  before,
  beforeTitle,
  after,
}: {
  label: string;
  before: string;
  beforeTitle: string;
  after: string;
}) {
  const parts = useMemo(() => wordDiff(before, after), [before, after]);
  return (
    <div data-testid="reply-diff" className="flex flex-col gap-1.5">
      <Caps>{TESTS_COPY.replyDiff(label)}</Caps>
      <div className="grid gap-2 md:grid-cols-2">
        <div className="min-w-0">
          <Mono>{beforeTitle}</Mono>
          <p className="m-0 whitespace-pre-wrap rounded border border-[var(--bench-line)] bg-[var(--bench-code-bg)] p-2 text-xs leading-[18px]">
            {parts
              .filter((p) => p.op !== "add")
              .map((p, i) =>
                p.op === "del" ? (
                  <del key={i} className="bg-[var(--bench-red-bg)] text-[var(--bench-red-ink)]">
                    {p.text}
                  </del>
                ) : (
                  <span key={i}>{p.text}</span>
                )
              )}
          </p>
        </div>
        <div className="min-w-0">
          <Mono>{TESTS_COPY.draftReply}</Mono>
          <p className="m-0 whitespace-pre-wrap rounded border border-[var(--bench-line)] bg-[var(--bench-code-bg)] p-2 text-xs leading-[18px]">
            {parts
              .filter((p) => p.op !== "del")
              .map((p, i) =>
                p.op === "add" ? (
                  <ins
                    key={i}
                    className="bg-[var(--bench-green-bg)] text-[var(--bench-green-ink)] no-underline"
                  >
                    {p.text}
                  </ins>
                ) : (
                  <span key={i}>{p.text}</span>
                )
              )}
          </p>
        </div>
      </div>
    </div>
  );
}

function EvalRows({ ev }: { ev: EvalResponse }) {
  const invalid = evalInvalid(ev);
  const cost = evalCost(ev);
  const [open, setOpen] = useState<string | null>(null);
  const turns = ev.plan.flatMap((p, item) => p.gradeTurns.map((turn) => ({ item, turn, p })));
  const find = (arm: "draft" | "live", item: number, turn: number) =>
    ev.results.find((r) => r.arm === arm && r.item === item && r.turn === turn);
  // An invalid eval scores nothing: each cell says why instead.
  const score = (r: EvalResultRow | undefined) =>
    invalid || resultInvalid(r) ? TESTS_COPY.invalid : TESTS_COPY.checks(r);
  return (
    <div className="flex flex-col gap-2">
      <table className="w-full border-collapse text-xs leading-[18px]">
        <thead>
          <tr className="text-left text-[var(--bench-ink-3)]">
            <th className="pb-1 pr-3 font-semibold">Turn</th>
            <th className="pb-1 pr-3 font-semibold">{ev.mode === "both" ? "Live" : "Recorded"}</th>
            <th className="pb-1 pr-3 font-semibold">Draft</th>
            <th className="pb-1 pr-3 font-semibold">Cost</th>
            <th className="pb-1 font-semibold">What changed</th>
          </tr>
        </thead>
        <tbody>
          {turns.map(({ item, turn, p }) => {
            const k = `${item}/${turn}`;
            const d = find("draft", item, turn);
            const l = ev.mode === "both" ? find("live", item, turn) : undefined;
            const change = ev.mode === "both" ? checkChange(l, d) : null;
            return (
              <tr
                key={k}
                data-testid="eval-row"
                className="border-t border-[var(--bench-line)] align-top"
              >
                <td className="py-1.5 pr-3">
                  <button
                    type="button"
                    aria-expanded={open === k}
                    aria-label={`${TESTS_COPY.open} · ${TESTS_COPY.turnLabel(item, turn, ev.plan.length)}`}
                    onClick={() => setOpen((o) => (o === k ? null : k))}
                    className="text-left font-semibold underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--bench-accent)]"
                  >
                    {TESTS_COPY.turnLabel(item, turn, ev.plan.length)}
                  </button>{" "}
                  <span className="text-[var(--bench-ink-2)]">{p.messages[turn]}</span>
                </td>
                <td className="whitespace-nowrap py-1.5 pr-3">
                  {ev.mode === "both" ? score(l) : "—"}
                </td>
                <td data-testid="eval-draft-score" className="whitespace-nowrap py-1.5 pr-3">
                  {score(d)}
                </td>
                <td data-testid="eval-cost" className="whitespace-nowrap py-1.5 pr-3">
                  {(() => {
                    const c = cost.turns.find((t) => t.item === item && t.turn === turn);
                    return c ? turnCostWords(c.live, c.draft) : "—";
                  })()}
                </td>
                <td className="py-1.5">{invalid || resultInvalid(d) ? "" : (change ?? "")}</td>
              </tr>
            );
          })}
        </tbody>
        {cost.paired > 0 ? (
          <tfoot>
            <tr data-testid="eval-cost-total" className="border-t border-[var(--bench-line)]">
              <td colSpan={5} className="py-1.5 font-semibold">
                {costWords(cost)}
              </td>
            </tr>
          </tfoot>
        ) : null}
      </table>
      {open
        ? (() => {
            const [item, turn] = open.split("/").map(Number) as [number, number];
            const d = find("draft", item, turn);
            const before =
              ev.mode === "both"
                ? find("live", item, turn)?.reply
                : ev.plan[item]?.recorded[String(turn)]?.reply;
            if (!d || before === undefined) return null;
            const l = ev.mode === "both" ? find("live", item, turn) : undefined;
            // Each arm's document, side by side: only when both kept one and the eval is valid.
            const docs =
              !invalid && !resultInvalid(d) && !resultInvalid(l) && l?.document && d.document
                ? { live: l.document, draft: d.document }
                : null;
            return (
              <>
                <ReplyDiff
                  label={TESTS_COPY.turnLabel(item, turn, ev.plan.length)}
                  before={before}
                  beforeTitle={ev.mode === "both" ? TESTS_COPY.liveReply : TESTS_COPY.recordedReply}
                  after={d.reply}
                />
                {!docs && !invalid && ev.mode === "both" && !!l?.document !== !!d.document ? (
                  <p data-testid="one-document" className="m-0 text-xs text-[var(--bench-ink-3)]">
                    {TESTS_COPY.oneDocument(d.document ? "draft" : "live")}
                  </p>
                ) : null}
                {docs ? (
                  <DocEval
                    live={docs.live}
                    draft={docs.draft}
                    liveTitle={`Live${l!.contentVersion !== null ? ` · v${l!.contentVersion}` : ""}`}
                    liveScore={TESTS_COPY.checks(l)}
                    draftScore={TESTS_COPY.checks(d)}
                  />
                ) : null}
              </>
            );
          })()
        : null}
    </div>
  );
}

export function TestsEvalsPanel({
  store,
  evals,
  sourceChatId,
  sourceTurns = null,
  sourceTier = null,
  sourceIsDock = true,
  preset = null,
  onClose,
  onPublish,
}: {
  store: ContentStore;
  evals: ContentEval;
  /** The dock's chat: the eval replays its recorded turns. */
  sourceChatId: string | null;
  sourceTurns?: number | null;
  sourceTier?: string | null;
  /** The source is the dock's chat (else the run loaded on screen). */
  sourceIsDock?: boolean;
  /** The form as "Compare draft and live" sets it (turns; draft and live). It only fills the form: Start spends. */
  preset?: { n: number; nonce: number } | null;
  onClose: () => void;
  /** Opens the publish dialog ("Go to Publish", once every test passes). */
  onPublish?: () => void;
}) {
  const [tests, setTests] = useState<TestsResponse | null>(null);
  const [testsAt, setTestsAt] = useState<string | null>(null);
  const [testsBusy, setTestsBusy] = useState(false);
  const [testsError, setTestsError] = useState<string | null>(null);
  // The raw text as typed: checked on blur and on submit, never clamped mid-typing.
  const [nText, setNText] = useState(String(EVAL_DEFAULTS.n));
  const [capText, setCapText] = useState(String(EVAL_DEFAULTS.capUsd));
  const [formError, setFormError] = useState<string | null>(null);
  const n = parseTurns(nText);
  const cap = parseCap(capText);
  const checkForm = () =>
    setFormError(n === null ? TESTS_COPY.turnsRange : cap === null ? TESTS_COPY.capRange : null);
  const [mode, setMode] = useState<"both" | "vs_recording">(EVAL_DEFAULTS.mode);
  useEffect(() => {
    if (!preset) return;
    setNText(String(preset.n));
    setMode("both");
    setFormError(null);
  }, [preset]);

  const { refresh } = store;
  const runTests = async () => {
    setTestsBusy(true);
    setTestsError(null);
    try {
      setTests(await runContentTests());
      setTestsAt(new Date().toLocaleTimeString());
      void refresh();
    } catch (err) {
      setTestsError(errorLine(err, "Could not run the automatic tests."));
    } finally {
      setTestsBusy(false);
    }
  };
  // Opening the panel runs the tests once.
  useEffect(() => {
    void runTests();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tally = tests ? testTally(tests.keys) : null;
  const ev = evals.state.eval;
  const storeOn = store.data?.storeOn ?? true;

  return (
    <section
      aria-label="Run tests and evals"
      data-testid="tests-evals-panel"
      className="box-border flex flex-col gap-4 rounded-[10px] border border-[var(--bench-line)] bg-white p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="m-0 text-[15px] font-semibold">{TESTS_COPY.title}</h2>
        {testsAt ? <Mono>{TESTS_COPY.lastRun(testsAt)}</Mono> : null}
        {tally ? (
          <Pill
            tone={tally.failed > 0 ? "red" : storeOn ? "ran" : "plain"}
            data-testid="tests-status"
          >
            {tally.failed > 0
              ? TESTS_COPY.failing(tally.failed)
              : storeOn
                ? TESTS_COPY.allPass
                : TESTS_COPY.storeOff}
          </Pill>
        ) : null}
        <span className="flex-1" />
        {onPublish && tally && tally.failed === 0 && canPublish(store) ? (
          <button type="button" onClick={onPublish} className={btnClass("primary", true)}>
            {TESTS_COPY.goPublish}
          </button>
        ) : null}
        <button
          type="button"
          aria-label={TESTS_COPY.close}
          onClick={onClose}
          className={btnClass("secondary", true)}
        >
          <Icon name="x" size={12} />
        </button>
      </div>
      <HereLine id="tests" className="-mt-2" />

      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2" title={TERM_HINTS.automaticTests}>
          <Caps>{TESTS_COPY.contract}</Caps>
          {tally ? <Mono>{TESTS_COPY.tally(tally.passed, tally.total)}</Mono> : null}
          <span className="flex-1" />
          <button
            type="button"
            disabled={testsBusy}
            onClick={() => void runTests()}
            className={btnClass("secondary", true)}
          >
            {TESTS_COPY.rerun}
          </button>
        </div>
        {testsBusy && !tests ? (
          <p className="m-0 text-xs text-[var(--bench-ink-3)]">{TESTS_COPY.running}</p>
        ) : null}
        {testsError ? <Banner tone="red">{testsError}</Banner> : null}
        <div className="grid gap-2 md:grid-cols-2">
          {tests?.keys.map((k) => (
            <div
              key={k.key}
              data-testid="contract-key"
              className="flex flex-col gap-1 rounded-md border border-[var(--bench-line)] p-2"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <KindChip kind={kindChipOf(k.key)} />
                <NameAndKey name={keyLabel(k.key)} techKey={k.key} />
              </div>
              <TestLines tests={k.tests} />
            </div>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-2 border-t border-[var(--bench-line)] pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <span title={TERM_HINTS.evals}>
            <Caps>{TESTS_COPY.evals}</Caps>
          </span>
          {sourceChatId && sourceTurns ? (
            <Mono>{TESTS_COPY.evalsSource(sourceTurns, sourceTier, sourceIsDock)}</Mono>
          ) : null}
          {ev ? (
            evalInvalid(ev) ? (
              <Pill tone="red" data-testid="eval-invalid">
                {TESTS_COPY.invalidWhy(evalInvalid(ev)!)}
              </Pill>
            ) : (
              <Mono>{TESTS_COPY.summary(ev)}</Mono>
            )
          ) : null}
          {ev?.stale ? <Pill tone="running">{TESTS_COPY.stale}</Pill> : null}
        </div>
        {!sourceChatId ? (
          <p className="m-0 text-xs text-[var(--bench-ink-3)]">{TESTS_COPY.noChat}</p>
        ) : evals.state.running ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Pill tone="running">{evals.state.progress ?? "…"}</Pill>
            {ev ? <span>{TESTS_COPY.spent(ev.spentUsd, ev.capUsd)}</span> : null}
            <button
              type="button"
              onClick={() => void evals.stop()}
              className={btnClass("secondary", true)}
            >
              {TESTS_COPY.stop}
            </button>
          </div>
        ) : (
          <form
            className="flex flex-wrap items-end gap-3 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              checkForm();
              if (n === null || cap === null) return;
              void evals.start({ sourceChatId, n, capUsd: cap, mode });
            }}
          >
            <label className="flex flex-col gap-0.5">
              {TESTS_COPY.turns}
              <input
                type="number"
                min={1}
                max={10}
                step={1}
                value={nText}
                aria-invalid={n === null}
                onChange={(e) => setNText(e.target.value)}
                onBlur={checkForm}
                className="h-8 w-20 rounded-md border border-[var(--bench-tile-line)] px-2"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              {TESTS_COPY.cap}
              <input
                type="number"
                min={0.05}
                max={20}
                step={0.05}
                value={capText}
                aria-invalid={cap === null}
                onChange={(e) => setCapText(e.target.value)}
                onBlur={checkForm}
                className="h-8 w-24 rounded-md border border-[var(--bench-tile-line)] px-2"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              {TESTS_COPY.mode}
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as "both" | "vs_recording")}
                className="h-8 rounded-md border border-[var(--bench-tile-line)] bg-white px-2"
              >
                {(["both", "vs_recording"] as const).map((m) => (
                  <option key={m} value={m}>
                    {TESTS_COPY.modes[m]}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="submit"
              disabled={n === null || cap === null}
              className={btnClass("primary")}
            >
              {TESTS_COPY.start}
            </button>
            {formError ? (
              <p
                role="alert"
                data-testid="eval-form-error"
                className="m-0 w-full text-[var(--bench-red-ink)]"
              >
                {formError}
              </p>
            ) : null}
          </form>
        )}
        {evals.state.note ? <Banner tone="amber">{evals.state.note}</Banner> : null}
        {ev ? <EvalRows ev={ev} /> : null}
        <ThemeSamplePanel store={store} />
      </div>
    </section>
  );
}
