"use client";

/**
 * Check a run (B4): the new-run box and the bench runs of the last 7 days on the left, the run in the centre (what was
 * asked, what the analyst saw, the file, the filing), and on the right the keys that shaped it (the ones the turn read,
 * and its file job's: a deck's slide prompts are read in the job), "Run again with my drafts" and the trace.
 *
 * The page marks itself a bench page (lib/moe-bench-dock.ts `markBenchPage`), so the requests after a turn (an offer's
 * Start, the job poll) say `bench: true`; the open run's workspace is the docked one, on drafts when the run ran on
 * them, so a deck started from its offer runs on the same content as the turn. Only this page's workspaces are marked.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";

import { markBenchPage, setBenchDockWorkspace, setContentMode } from "@/lib/moe-bench-dock";
import { BENCH_PREFIX, errorLine, getBenchChat } from "@/lib/moe-bench/bench-api";
import { keyLabel } from "@/lib/moe-bench/content-api";

import {
  btnClass,
  caps,
  colClass,
  colHead,
  colPad,
  DraftDot,
  linkClass,
  mono,
  rowOn,
  Sec,
} from "./bench-next-ui";
import { NewRunBox, type StartedRun } from "./new-run";
import { RunAgainButton, RunAgainPanel, useRunAgain } from "./run-again";
import { RunDetail, toneClass } from "./run-detail";
import type { Run, RunKey, RunsScreenData } from "./types";

const RUNS_COPY = {
  title: "Recent runs",
  window: "Bench workspaces · last 7 days",
  refresh: "Refresh",
  empty: "No bench runs in the last 7 days. Ask Moe above to start one.",
  noFailed: "No failed runs in the last 7 days.",
  loading: "Reading the runs…",
  traceOff:
    "The turn record is off on this server (MOE_TRACE is not set), so bench runs leave nothing to check here.",
  notFound:
    "Nothing is recorded for that run on this server. On live, only runs started from the Bench are recorded.",
  opening: "Opening the run…",
  starting: "Starting…",
  keys: "Keys that shaped it",
  keysLater: "Listed when the run ends.",
  keysUnknown: "This run's record does not list the keys it read (runs before 28 Oct don't).",
  showAll: (n: number) => `Show all ${n}`,
  ranOnDraft: "ran on your draft",
  edit: "Edit →",
  trace: "Open trace in Langfuse ↗",
  traceNote:
    "Every step, prompt, reply, token and cost of this run is there. The Bench shows the answer and the keys.",
  noViewer: "No trace viewer is set up on this server.",
} as const;

const KEYS_SHOWN = 8;
const RELOAD_AFTER_START_MS = 1500;
const RELOAD_AFTER_END_MS = 2500;

function RunList(props: {
  runs: Run[];
  data: RunsScreenData;
  currentRun: string;
  onOpenRun: (id: string) => void;
  box: React.ReactNode;
}) {
  const [filter, setFilter] = useState<"all" | "bad">("all");
  const shown = props.runs.filter((r) => filter === "all" || r.failed);
  const segBtn = (on: boolean) =>
    `rounded-sm border-0 px-[9px] py-0.5 text-[12px] ${
      on
        ? "bg-[var(--bn-field)] font-semibold text-ink-black shadow-elevation-1"
        : "bg-transparent text-ink-dark"
    }`;
  const { data } = props;
  return (
    <aside className={colClass} aria-label="Recent runs">
      {props.box}
      <div className={colHead}>
        <div className="flex items-center justify-between">
          <b>{RUNS_COPY.title}</b>
          <div className="inline-flex gap-0.5 rounded-md bg-paper-sand p-0.5">
            <button
              type="button"
              aria-pressed={filter === "all"}
              className={segBtn(filter === "all")}
              onClick={() => setFilter("all")}
            >
              All
            </button>
            <button
              type="button"
              aria-pressed={filter === "bad"}
              className={segBtn(filter === "bad")}
              onClick={() => setFilter("bad")}
            >
              Failed
            </button>
          </div>
        </div>
        <div className="mt-1 flex items-center gap-2 text-[12px] text-ink-medium">
          <span>{RUNS_COPY.window}</span>
          <span className="flex-1" />
          <button type="button" className={linkClass} onClick={() => void data.reload()}>
            {RUNS_COPY.refresh}
          </button>
        </div>
      </div>
      {data.status === "error" ? (
        <p role="alert" className="m-0 px-[14px] py-2.5 text-[12px] text-[var(--bn-bad-ink)]">
          {data.error}
        </p>
      ) : null}
      {!data.traceOn ? (
        <p data-testid="trace-off" className="m-0 px-[14px] py-2.5 text-[12px] text-ink-medium">
          {RUNS_COPY.traceOff}
        </p>
      ) : null}
      {data.status === "loading" && !props.runs.length ? (
        <p className="m-0 px-[14px] py-2.5 text-[12px] text-ink-medium">{RUNS_COPY.loading}</p>
      ) : data.status === "ready" && !shown.length ? (
        <p className="m-0 px-[14px] py-2.5 text-[12px] text-ink-medium">
          {filter === "bad" ? RUNS_COPY.noFailed : RUNS_COPY.empty}
        </p>
      ) : null}
      <div>
        {shown.map((r) => {
          const on = r.id === props.currentRun;
          return (
            <button
              key={r.id}
              type="button"
              data-run={r.id}
              aria-current={on ? "true" : undefined}
              onClick={() => props.onOpenRun(r.id)}
              className={`block w-full border-0 border-t border-paper-sand px-[14px] py-2.5 text-left ${
                on ? rowOn : "bg-transparent hover:bg-paper-white"
              }`}
            >
              <span className="bn-clamp-2 font-medium text-ink-black">&quot;{r.ask}&quot;</span>
              <span className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-ink-medium">
                <span className={toneClass(r.tone)}>{r.outcome}</span>
                <span>{r.cost}</span>
                <span>{r.duration}</span>
                <span>{r.when}</span>
              </span>
              <span className="mt-1 block truncate text-[12px] text-ink-medium">
                {r.workspace}
                {r.content?.mode === "draft" ? " · on your drafts" : ""}
              </span>
            </button>
          );
        })}
      </div>
    </aside>
  );
}

/**
 * The keys the run's file job read (a deck's slide prompts are read there, not in the turn): its records' done rows,
 * `content.read`, from one chat read. Empty for a run with no job, or a job recorded before keys were.
 */
function useJobKeys(run: Run): string[] {
  const jobId = run.file?.kind === "job" ? run.file.id : null;
  const [keys, setKeys] = useState<{ jobId: string; keys: string[] } | null>(null);
  useEffect(() => {
    if (!jobId) return;
    let alive = true;
    getBenchChat(run.runId, { job: { jobId } })
      .then((chat) => {
        const read = (chat.job?.records ?? []).flatMap((r) =>
          r.trace.flatMap((s) => {
            const got = (s.output as { content?: { read?: unknown } } | null)?.content?.read;
            return s.kind === "done" && Array.isArray(got)
              ? got.filter((k): k is string => typeof k === "string")
              : [];
          })
        );
        if (alive) setKeys({ jobId, keys: [...new Set(read)] });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [jobId, run.runId, run.file?.status]);
  return jobId && keys?.jobId === jobId ? keys.keys : [];
}

function KeysSection({ run, onOpenKey }: { run: Run; onOpenKey: (key: string) => void }) {
  const [all, setAll] = useState(false);
  const jobKeys = useJobKeys(run);
  const keys = useMemo(() => {
    const drafts = new Set(run.content?.mode === "draft" ? run.content.drafts : []);
    const byKey = new Map<string, RunKey>((run.keys ?? []).map((k) => [k.key, k]));
    for (const key of jobKeys)
      if (!byKey.has(key))
        byKey.set(key, { key, name: keyLabel(key), ...(drafts.has(key) ? { draft: true } : {}) });
    return [...byKey.values()].sort(
      (a, b) => Number(!!b.draft) - Number(!!a.draft) || a.name.localeCompare(b.name)
    );
  }, [run.keys, run.content, jobKeys]);
  if (run.running && !run.keys)
    return <p className="m-0 text-[12px] text-ink-medium">{RUNS_COPY.keysLater}</p>;
  if (!keys.length)
    return <p className="m-0 text-[12px] text-ink-medium">{RUNS_COPY.keysUnknown}</p>;
  const shown = all ? keys : keys.slice(0, KEYS_SHOWN);
  return (
    <>
      {shown.map((k) => (
        <button
          key={k.key}
          type="button"
          onClick={() => onOpenKey(k.key)}
          className="group flex w-full justify-between gap-2 border-0 border-t border-paper-sand bg-transparent py-1.5 text-left first-of-type:border-t-0"
        >
          <span className="flex min-w-0 flex-col">
            <span className="block text-ink-black group-hover:text-[var(--bn-teal)] group-hover:underline">
              {k.draft ? (
                <span className="mr-1.5">
                  <DraftDot inline />
                </span>
              ) : null}
              {k.name}
            </span>
            <span className={mono}>{k.key}</span>
          </span>
          <span className="whitespace-nowrap text-[12px] text-[var(--bn-teal)]">
            {RUNS_COPY.edit}
          </span>
        </button>
      ))}
      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px] text-ink-medium">
        {keys.length > KEYS_SHOWN && !all ? (
          <button type="button" className={linkClass} onClick={() => setAll(true)}>
            {RUNS_COPY.showAll(keys.length)}
          </button>
        ) : null}
        {keys.some((k) => k.draft) ? (
          <span>
            <DraftDot inline /> {RUNS_COPY.ranOnDraft}
          </span>
        ) : null}
      </div>
    </>
  );
}

/** A run the box just started, shown at the top until the list has it. */
function pendingRun(p: StartedRun): Run {
  return {
    id: p.id,
    runId: p.runId,
    workspaceId: p.workspaceId,
    workspace: p.workspace,
    ask: p.ask,
    when: "Now",
    cost: "$0",
    duration: "…",
    usd: 0,
    outcome: "Still running",
    tone: "ask",
    failed: false,
    running: true,
    file: null,
    filed: 0,
    keys: null,
    content: null,
    traceUrl: null,
  };
}

export function RunsScreen(props: {
  data: RunsScreenData;
  currentRun: string;
  onOpenRun: (id: string) => void;
  onOpenKey: (id: string) => void;
}) {
  const { data, currentRun, onOpenRun } = props;
  const [pending, setPending] = useState<StartedRun | null>(null);
  const [extra, setExtra] = useState<{ id: string; run: Run | null } | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [fileVersion, setFileVersion] = useState(0);
  const again = useRunAgain();

  // Every request this page makes after a turn says bench (the job poll, an offer's Start).
  useLayoutEffect(() => markBenchPage(), []);

  const runs = useMemo(() => {
    const listed = data.runs;
    return pending && !listed.some((r) => r.id === pending.id)
      ? [pendingRun(pending), ...listed]
      : listed;
  }, [data.runs, pending]);

  const listedRun = runs.find((r) => r.id === currentRun);
  const r: Run | null =
    listedRun ??
    (extra?.id === currentRun ? extra.run : null) ??
    (currentRun ? null : (runs[0] ?? null));

  // A run past the list (a deep link, an older run a key shaped): read it on its own.
  const { fetchRun } = data;
  useEffect(() => {
    if (!currentRun || listedRun || extra?.id === currentRun || data.status === "loading") return;
    let alive = true;
    setFetchError(null);
    fetchRun(currentRun)
      .then((run) => alive && setExtra({ id: currentRun, run }))
      .catch((err: unknown) => {
        if (!alive) return;
        setExtra({ id: currentRun, run: null });
        setFetchError(errorLine(err, "Could not read the run."));
      });
    return () => {
      alive = false;
    };
  }, [currentRun, listedRun, extra?.id, data.status, fetchRun]);

  // A run opened by its id says so in the address, so the link opens it again (`?run=`).
  useEffect(() => {
    if (!currentRun) return;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get("run") === currentRun) return;
      url.searchParams.set("run", currentRun);
      window.history.replaceState(window.history.state, "", url.toString());
    } catch {
      // No address to keep: the page still works.
    }
  }, [currentRun]);

  // The open run's workspace is the docked one, on drafts when the run ran on them (an offer's Start follows it).
  const dockWs = r?.workspaceId ?? null;
  const dockDraft = r?.content?.mode === "draft";
  useLayoutEffect(() => {
    if (!dockWs) return;
    setBenchDockWorkspace(dockWs);
    setContentMode(dockWs, dockDraft ? "draft" : null);
    return () => {
      setBenchDockWorkspace(null);
      setContentMode(dockWs, null);
    };
  }, [dockWs, dockDraft]);

  const { reload } = data;
  const later = useCallback(
    (ms: number) => {
      setTimeout(() => void reload(), ms);
    },
    [reload]
  );

  const onStarted = useCallback(
    (p: StartedRun) => {
      setPending(p);
      onOpenRun(p.id);
      later(RELOAD_AFTER_START_MS);
    },
    [onOpenRun, later]
  );
  const onEnded = useCallback(() => later(RELOAD_AFTER_END_MS), [later]);
  // H7: a turn picked in the chat's list is the run on the page: heading, reply, file and panels all follow it. It is
  // held here too, since a turn with only a box is not found by its id alone.
  const onPickTurn = useCallback(
    (turn: Run) => {
      setExtra({ id: turn.id, run: turn });
      onOpenRun(turn.id);
    },
    [onOpenRun]
  );
  const onFileSettled = useCallback(() => {
    setFileVersion((v) => v + 1);
    void reload();
  }, [reload]);

  const box = (
    <NewRunBox
      drafts={data.myDrafts.length}
      openRun={
        // Only a bench workspace's chat can be continued from here: a run opened by its id ("Watch on bench") may be
        // in an analyst's own workspace, and the Bench never posts into one.
        r && !r.running && r.workspace.startsWith(BENCH_PREFIX)
          ? { runId: r.runId, workspaceId: r.workspaceId, workspace: r.workspace }
          : null
      }
      onStarted={onStarted}
      onEnded={onEnded}
    />
  );

  return (
    <>
      <RunList runs={runs} data={data} currentRun={r?.id ?? ""} onOpenRun={onOpenRun} box={box} />
      <section className={colClass} aria-label="The run">
        <div className={colPad}>
          {r ? (
            <>
              <RunDetail
                run={r}
                fileVersion={fileVersion}
                onFileSettled={onFileSettled}
                onPickTurn={onPickTurn}
              />
              <RunAgainPanel run={r} again={again} />
            </>
          ) : currentRun && extra?.id !== currentRun ? (
            <p className="m-0 text-ink-medium">{RUNS_COPY.opening}</p>
          ) : currentRun ? (
            <p className="m-0 text-ink-medium">{fetchError ?? RUNS_COPY.notFound}</p>
          ) : null}
        </div>
      </section>
      <aside className={colClass} aria-label="What shaped the run">
        {r ? (
          <>
            <Sec title={RUNS_COPY.keys}>
              <KeysSection key={r.id} run={r} onOpenKey={props.onOpenKey} />
            </Sec>
            <Sec>
              <RunAgainButton run={r} again={again} myDrafts={data.myDrafts} />
            </Sec>
            <Sec>
              {r.traceUrl ? (
                <>
                  <a
                    href={r.traceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className={btnClass({ block: true })}
                  >
                    {RUNS_COPY.trace}
                  </a>
                  <div className="mt-1.5 text-[12px] text-ink-medium">{RUNS_COPY.traceNote}</div>
                </>
              ) : (
                <div className="text-[12px] text-ink-medium">
                  {data.traceOn ? RUNS_COPY.noViewer : RUNS_COPY.traceOff}
                </div>
              )}
            </Sec>
          </>
        ) : (
          <Sec>
            <div className={`${caps} mb-1`}>{RUNS_COPY.keys}</div>
            <p className="m-0 text-[12px] text-ink-medium">{RUNS_COPY.empty}</p>
          </Sec>
        )}
      </aside>
    </>
  );
}
