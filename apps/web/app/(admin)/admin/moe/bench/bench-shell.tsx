"use client";

/**
 * The bench page (the spec's shell, on every board): "Moe bench" and a subtitle, Admin only and the Watch | Build
 * toggle; a panel with the workflow picker (and, in Watch, the live slot: the dock's workspace and what is
 * recorded) over the tabs Map | Steps | Runs | Evals. Under it the page's states (a route error, tracing off), the
 * follow banner, then the body row: the docked Moe (400 open, a 48 rail collapsed) and the tab.
 *
 * The docked chat (bench-dock.tsx) is the only way to run a turn here; it is mounted once, so a tab change never
 * remounts it, and whatever tab is showing follows the turn running in it (use-dock-follow.ts). A job started from its
 * offer card opens in the job panel and is followed live. Runs holds the recorded runs, the thread of the run on
 * screen, its report and its files.
 *
 * `?follow=<chatId>` ("Watch on bench" in the app's chat) follows that chat instead, in whatever workspace it is: its
 * running turn and jobs, its frames, and its last turn on screen when nothing runs; the follow banner names it.
 *
 * Watch shows no Build controls; Build lets the map's nodes be dragged and tidied and draws the full node boxes.
 *
 * Edit → Publish (the content store, Move 3), in Build: the drafts bar in the workflow row (N draft changes, Run tests
 * & evals, Publish, Versions) and the drafts tray under it; the inspector edits content slots (through the store's
 * context); the dock runs on the drafts while its toggle says Draft. Publish and Roll back open our own dialog.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import type { BenchResultRow, BenchRunListItem } from "@simplesurface/shared";

import { setFilingShowHost, setReportOpenHost } from "@/components/moe/filing/show-filing";
import { contentModeOf, markBenchPage, setContentMode } from "@/lib/moe-bench-dock";
import { useSessionsStore } from "@/lib/sessions-store";

import {
  errorLine,
  isRateLimited,
  listBenchRuns,
  mergeRuns,
  retryAfter,
  RUNS_PAGE,
} from "@/lib/moe-bench/bench-api";
import { BenchDock, useBenchDock } from "./bench-dock";
import { TOUR_COPY, markTourSeen, tourSeen, type HereId, type TourStep } from "./bench-help";
import { FollowBanner, RouteErrorBanner, TraceOffBanner } from "./bench-states";
import { BenchTour, HereLine } from "./bench-tour";
import { Banner, Caps, Icon, Panel, Pill, Seg, btnClass, segClass } from "./bench-ui";
import { WORKFLOWS, type Workflow } from "./bench-views";
import {
  ContentStoreContext,
  draftTurnRefused,
  useContentStore,
} from "@/lib/moe-bench/content-api";
import { DOC_COPY, useFilingDoc } from "@/lib/moe-bench/docs-api";
import { DocumentPane, type DocHighlight, type DocOpen, type DocShow } from "./document-pane";
import { DraftsBar, DraftsTray, TRAY_COPY, openTarget } from "./drafts-tray";
import { PublishDialog, type PublishTarget } from "./publish-dialog";
import { TestsEvalsPanel, checkTotals } from "./tests-evals-panel";
import { useContentEval } from "./use-content-eval";
import { VersionsPanel } from "./versions-panel";
import { EvalsPanel } from "./evals-panel";
import { FilesPanel } from "./files-panel";
import { JobPanel, OpenChat } from "./job-panel";
import { MapPanel, type MapFocus, type MapMode } from "./map-panel";
import { BenchPollCarrier } from "./poll-carrier";
import { ReportPanel } from "./report-panel";
import { RunsPicker } from "./runs-picker";
import { StepsPanel, type NodeFilter } from "./steps-panel";
import { SwitchesStrip } from "./switches-strip";
import { ThreadView } from "./thread-view";
import { reachedNodes, threadFileRows } from "./trace-shapes";
import { useBenchRun, type RunRef } from "./use-bench-run";
import { useLinkedPosts } from "./use-bench-records";
import { followParam, latestTurn, runningJob, runningTurn, useDockFollow } from "./use-dock-follow";
import type { MadeBy } from "./what-made-this";
// feat/workflows: the Workflows tab (workflows and the skill library, both content).
import { WorkflowsPanel } from "./workflows-panel";
import {
  WORKFLOWS_COPY,
  publishedWorkflows,
  workflowNodeIds,
} from "@/lib/moe-bench/workflow-steps";

const TABS = ["Map", "Steps", "Runs", "Evals", WORKFLOWS_COPY.tab, DOC_COPY.tab] as const;
type Tab = (typeof TABS)[number];

/** The "what you can do here" line each tab shows above its content (bench-help.ts HERE_COPY). */
const HERE_BY_TAB: Record<Tab, HereId> = {
  Map: "map",
  Steps: "steps",
  Runs: "runs",
  Evals: "evals",
  [WORKFLOWS_COPY.tab]: "workflows",
  [DOC_COPY.tab]: "document",
};

const SUBTITLE: Record<MapMode, string> = {
  watch: "Watch mode: ask Moe in the docked chat; the map lights up as Moe works.",
  build:
    "Build mode: change Moe's text, settings and models. Every edit is a draft until you publish it; the engine's code is never edited here.",
};

export function BenchShell() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [tab, setTab] = useState<Tab>("Map");
  const [mode, setMode] = useState<MapMode>("watch");
  const [workflow, setWorkflow] = useState<Workflow>("Chat turn");
  // The guided tour: opens by itself once (the first visit in this browser); the header button opens it again.
  const [tourOpen, setTourOpen] = useState(false);
  useEffect(() => {
    if (!tourSeen()) setTourOpen(true);
  }, []);
  const closeTour = useCallback(() => {
    markTourSeen();
    setTourOpen(false);
  }, []);
  const showTourStep = useCallback((show: NonNullable<TourStep["show"]>) => {
    if (show.mode) setMode(show.mode);
    if (show.tab) setTab(show.tab);
  }, []);
  // "What made this?": a part of the dock's chat opens its node on the map.
  const [focus, setFocus] = useState<MapFocus | null>(null);
  // The Steps tab narrowed to one node's rows (set from the map's inspector).
  const [stepsFilter, setStepsFilter] = useState<NodeFilter | null>(null);
  const [runs, setRuns] = useState<BenchRunListItem[] | null>(null);
  const [traceOn, setTraceOn] = useState<boolean | null>(null);
  // Where a record's trace opens in the trace viewer (null: no viewer here, the link is hidden).
  const [traceUrlBase, setTraceUrlBase] = useState<string | null>(null);
  const [runsError, setRunsError] = useState<string | null>(null);
  // A 429 on the runs list: read it again when the server says, keeping what is shown and saying nothing.
  const runsRetry = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (runsRetry.current) clearTimeout(runsRetry.current);
    },
    []
  );
  // "Show older": the list loads one light page; older pages are read on request, behind the oldest run shown.
  const [moreRuns, setMoreRuns] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const olderLoaded = useRef(false);
  const runsShown = useRef<BenchRunListItem[] | null>(null);
  runsShown.current = runs;
  const loadOlderRuns = useCallback((): Promise<void> => {
    const shown = runsShown.current;
    const oldest = shown?.length ? shown[shown.length - 1] : undefined;
    if (!oldest) return Promise.resolve();
    setLoadingOlder(true);
    return listBenchRuns(RUNS_PAGE, oldest.startedAt)
      .then((res) => {
        olderLoaded.current = true;
        setRuns((kept) => mergeRuns(kept ?? [], res.runs));
        // The page repeats the run it starts from: a page with nothing else is the end of the record.
        setMoreRuns(res.runs.length >= RUNS_PAGE);
        setRunsError(null);
      })
      .catch((err: unknown) => {
        setRunsError(errorLine(err, "Could not load older runs."));
      })
      .finally(() => setLoadingOlder(false));
  }, []);
  const loadRuns = useCallback((): Promise<void> => {
    if (runsRetry.current) clearTimeout(runsRetry.current);
    runsRetry.current = null;
    return listBenchRuns(RUNS_PAGE)
      .then((res) => {
        // Older pages the analyst already read stay: a refresh brings the newest in, it does not forget the rest.
        setRuns((kept) => (olderLoaded.current && kept ? mergeRuns(res.runs, kept) : res.runs));
        if (!olderLoaded.current) setMoreRuns(res.runs.length >= RUNS_PAGE);
        setTraceOn(res.traceOn);
        setTraceUrlBase(res.traceViewer?.urlBase ?? null);
        setRunsError(null);
      })
      .catch((err: unknown) => {
        if (isRateLimited(err)) {
          setRuns((r) => r ?? []);
          runsRetry.current = setTimeout(() => void loadRuns(), retryAfter(err));
          return;
        }
        setRuns([]);
        setRunsError(
          (err as { status?: number } | null)?.status === 404
            ? "Moe bench routes are off (MOE_BENCH)"
            : errorLine(err, "Could not load the runs.")
        );
      });
  }, []);

  // The content store (Edit → Publish): keys and drafts, the eval, the panels and the dialog.
  const signedIn = clerkLoaded && !!isSignedIn;
  const store = useContentStore(signedIn);
  const evals = useContentEval(signedIn);
  const [trayOpen, setTrayOpen] = useState(true);
  const [contentPanel, setContentPanel] = useState<"tests" | "versions" | null>(null);
  // "Compare draft and live" (the dock): the evals form set to one turn. Only the form's Start spends.
  const [evalPreset, setEvalPreset] = useState<{ n: number; nonce: number } | null>(null);
  const [publishTarget, setPublishTarget] = useState<PublishTarget | null>(null);
  const [versionsKey, setVersionsKey] = useState(0);
  const [dockContentMode, setDockContentMode] = useState<"draft" | "live">("draft");

  // The bench's one poll: the dock chat's read carries the followed turn's steps and the followed job's read.
  const carrier = useMemo(() => new BenchPollCarrier(), []);
  // A turn that has finished (its recorded steps are in) is now "ok" in the runs list.
  const {
    state,
    reset,
    loadRun,
    selectRound,
    refreshThread,
    followTurn,
    followFrame,
    followEnded,
  } = useBenchRun({
    onTurnSettled: () => void loadRuns(),
    carrier,
  });

  // The docked chat, and following it: its frames light the screen as they come; its record (polled) names the turn
  // and the jobs, and ends a turn whose closing frame was missed.
  // While the page is up, the requests after a turn say they come from the bench (lib/moe-bench-dock.ts).
  // A layout effect, like the dock's docked id (bench-dock.tsx): in place before any child's passive effect sends.
  useLayoutEffect(() => markBenchPage(), []);
  // `?follow=<chatId>`: read once the page is in the browser (never during the server render).
  const [followId, setFollowId] = useState<string | null>(null);
  useEffect(() => setFollowId(followParam(window.location.search)), []);
  const dock = useBenchDock();
  const dockWorkspace = dock.workspaceId;
  // The dock runs on the drafts while its toggle says Draft and there are drafts; its requests then say so.
  const draftCount = store.drafts.length;
  const dockMode = draftCount > 0 && store.status === "ready" ? dockContentMode : "live";
  useEffect(() => {
    if (!dockWorkspace) return;
    setContentMode(dockWorkspace, dockMode);
    return () => setContentMode(dockWorkspace, null);
  }, [dockWorkspace, dockMode]);
  // The rounds the chat's record lists: a new turn's run:started is none of them (its run id is the thread's).
  const chatRounds = useRef<string[]>([]);
  // The followed chat's workspace (the dock's, or the named chat's own once read): its frames are followed.
  const frameWorkspace = useRef<string | null>(null);
  // The dock's content mode as its turn was sent: read from the marker the request went out with, at run:started.
  const pendingMode = useRef<"draft" | "live" | null>(null);
  const onDockFrame = useCallback(
    (frame: Record<string, unknown>) => {
      if (
        frame.type === "run:started" &&
        frameWorkspace.current &&
        frameWorkspace.current === dockWorkspace
      )
        pendingMode.current = contentModeOf(dockWorkspace);
      if (frameWorkspace.current) followFrame(frame, frameWorkspace.current, chatRounds.current);
    },
    [followFrame, dockWorkspace]
  );
  const follow = useDockFollow({
    workspaceId: dockWorkspace,
    follow: followId,
    onFrame: onDockFrame,
    carrier,
  });
  frameWorkspace.current = follow.workspaceId;
  chatRounds.current = follow.chat ? follow.chat.turns.map((t) => t.roundId) : [];
  const liveTurn = runningTurn(follow.chat);
  const lastTurn = latestTurn(follow.chat);
  const dockTurn = liveTurn ?? lastTurn;
  // A named chat's running turn takes the screen (the page was opened to watch it), once per turn.
  const takenTurn = useRef<string | null>(null);
  // The dock's content mode when each of its turns started (roundId → mode): a turn is judged by what it was sent as,
  // never by the toggle now.
  const turnModes = useRef(new Map<string, "draft" | "live">());
  useEffect(() => {
    if (
      liveTurn &&
      liveTurn.workspaceId === dockWorkspace &&
      !turnModes.current.has(liveTurn.roundId)
    ) {
      turnModes.current.set(liveTurn.roundId, pendingMode.current ?? dockMode);
      pendingMode.current = null;
    }
  }, [liveTurn, dockWorkspace, dockMode]);
  useEffect(() => {
    if (!dockTurn || !follow.workspaceId) return;
    if (dockTurn === liveTurn) {
      const fresh = !!followId && takenTurn.current !== dockTurn.roundId;
      // A new turn is a chat turn: the map stops fading to a job's or a filing's nodes.
      if (takenTurn.current !== dockTurn.roundId) setWorkflow("Chat turn");
      takenTurn.current = dockTurn.roundId;
      followTurn(
        {
          runId: dockTurn.runId,
          roundId: dockTurn.roundId,
          workspaceId: dockTurn.workspaceId,
          tier: dockTurn.tier,
        },
        { priorRounds: chatRounds.current, fresh }
      );
    }
    // Every outcome but "ok" (today only "error") reads as an error; a stopped outcome, when the contract has one,
    // will need its own word here.
    else followEnded(dockTurn.runId, dockTurn.roundId, dockTurn.outcome === "ok" ? "ok" : "error");
  }, [dockTurn, liveTurn, follow.workspaceId, followId, followTurn, followEnded]);

  // A named chat with nothing running: its last turn on screen, once, so the map and the steps show it. In the dock's
  // own workspace the dock opens it too.
  const shownFollow = useRef<string | null>(null);
  useEffect(() => {
    const view = follow.chat;
    if (!followId || !view || view.chatId !== followId || shownFollow.current === followId) return;
    shownFollow.current = followId;
    if (view.workspaceId === dockWorkspace) useSessionsStore.getState().openThread(followId);
    if (!runningTurn(view) && lastTurn) void loadRun(lastTurn);
  }, [followId, follow.chat, dockWorkspace, lastTurn, loadRun]);

  // The job panel: one picked (from "Open a chat"), or the job the dock just started, followed live.
  const [job, setJob] = useState<{ id: string; follow: boolean } | null>(null);
  // The stored result rows the Evals tab last showed: a deck job opened later reads its measures from them.
  const [benchRows, setBenchRows] = useState<BenchResultRow[] | null>(null);
  const dockJobId = runningJob(follow.chat)?.id ?? null;
  const followedJob = useRef<string | null>(null);
  useEffect(() => {
    if (!dockJobId || followedJob.current === dockJobId) return;
    followedJob.current = dockJobId;
    setJob({ id: dockJobId, follow: true });
    setWorkflow("Slides job");
  }, [dockJobId]);
  const running = state.status === "running";

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    void loadRuns();
  }, [clerkLoaded, isSignedIn, loadRuns]);

  // A node filter names seqs of one turn's rows: another run or turn clears it.
  useEffect(() => {
    setStepsFilter(null);
  }, [state.runId, state.roundId]);

  const currentRun =
    state.runId && state.roundId
      ? runs?.find((r) => r.runId === state.runId && r.roundId === state.roundId)
      : undefined;
  const currentKey = currentRun ? `${currentRun.runId}:${currentRun.roundId}` : null;
  // A past run's own tier, or (once the list has the live turn) the tier the server ran it on; null while unknown.
  const runTier = currentRun?.tier ?? state.tier;
  // The record on screen, for the one-row read of a row's bodies (Steps, the inspector).
  const stepSource = useMemo(
    () => (state.runId && state.roundId ? { runId: state.runId, roundId: state.roundId } : null),
    [state.runId, state.roundId]
  );
  // The dashed nodes this run reached through its offers, jobs and filings. Kept as one set while its members stay the
  // same (the thread changes with every streamed word), so the map does not relight for nothing.
  const reachedKey = useMemo(
    () => [...reachedNodes(state.linked, threadFileRows(state.messages))].sort().join(","),
    [state.linked, state.messages]
  );
  const reached = useMemo(() => new Set(reachedKey ? reachedKey.split(",") : []), [reachedKey]);
  // The post-turn records of the turn on screen (next questions, reply chips): under its rows in Steps, on the map.
  const posts = useLinkedPosts(state.runId, state.linked);
  const onShowInSteps = useCallback((filter: NodeFilter) => {
    setStepsFilter(filter);
    setTab("Steps");
  }, []);
  const onPart = useCallback((made: MadeBy) => {
    setTab("Map");
    setFocus((f) => ({ node: made.node, tab: made.tab, nonce: (f?.nonce ?? 0) + 1 }));
  }, []);
  const openTurn = useCallback(
    (t: BenchRunListItem) => {
      setWorkflow("Chat turn");
      void loadRun(t);
    },
    [loadRun]
  );
  const onOpenKey = useCallback(
    (row: Parameters<typeof openTarget>[0]) => {
      const t = openTarget(row);
      store.openEditor(row.key, t?.section);
      if (!t) return;
      setTab("Map");
      setFocus((f) => ({ node: t.node, tab: "Slots", nonce: (f?.nonce ?? 0) + 1 }));
    },
    [store]
  );
  const openPublish = useCallback(() => {
    if (!store.data) return;
    const ev = evals.state.eval;
    const finished =
      ev && (ev.status === "done" || ev.status === "capped" || ev.status === "failed");
    // A stale eval still shows (marked stale) but is not attached; an invalid one shows as invalid, never a score.
    setPublishTarget({
      kind: "publish",
      drafts: store.drafts,
      liveVersion: store.data.liveVersion,
      evalId: finished && !ev.stale && !ev.summary.invalid ? ev.id : null,
      evalSummary: finished ? ev.summary : null,
      evalStale: !!ev?.stale,
      evalChecks: finished ? checkTotals(ev) : null,
    });
  }, [store.data, store.drafts, evals.state.eval]);
  const openJob = useCallback((id: string) => {
    setJob({ id, follow: false });
    setWorkflow(id.startsWith("fil-") ? "Filing into a simpledoc" : "Slides job");
  }, []);
  // The Evals tab mounts the first time it is opened (the first load stays light), and stays mounted after.
  const [evalsOpened, setEvalsOpened] = useState(false);
  useEffect(() => {
    if (tab === "Evals") setEvalsOpened(true);
  }, [tab]);
  // A graded eval row's run, opened in Steps (as "Pick a past run" would open it).
  const openResultRun = useCallback(
    (run: RunRef) => {
      setWorkflow("Chat turn");
      void loadRun(run);
      setTab("Steps");
    },
    [loadRun]
  );
  // A set's turn finished: the runs list reads again, so the turn is there without a manual Refresh.
  const onSetTurnSettled = useCallback(() => void loadRuns(), [loadRuns]);

  // The Document tab: the filing whose parts are lit (a filing record opened, the turn on screen that filed, or the
  // filing a Show named; the latest of these wins) and the chat's Show, routed here while the bench is up.
  const [docFiling, setDocFiling] = useState<string | null>(null);
  const [docShow, setDocShow] = useState<DocShow | null>(null);
  // A report the docked chat opened: the one Moe made for a filing when none was open (the app opens it beside the
  // chat; here the Document tab opens it, "New report from Moe"), or one the analyst asked to see.
  const [docOpen, setDocOpen] = useState<DocOpen | null>(null);
  const docNonce = useRef(0);
  // Another bench workspace: the run on screen, the job panel and the Document tab's picks belong to the old one.
  const seenWorkspace = useRef<string | null>(null);
  useEffect(() => {
    const before = seenWorkspace.current;
    seenWorkspace.current = dockWorkspace;
    // The first value read from storage is not a switch.
    if (before === null || before === dockWorkspace) return;
    reset();
    setJob(null);
    setDocFiling(null);
    setDocShow(null);
    setDocOpen(null);
    setStepsFilter(null);
  }, [dockWorkspace, reset]);
  const jobFiling = job?.id.startsWith("fil-") ? job.id : null;
  const turnFilingRef = state.roundId
    ? [...state.linked]
        .reverse()
        .find((l) => l.scope === "filing" && l.forRoundId === state.roundId && l.jobId)
    : undefined;
  const turnFiling = turnFilingRef?.jobId ?? null;
  useEffect(() => {
    if (!jobFiling) return;
    setDocFiling(jobFiling);
    setDocShow(null);
  }, [jobFiling]);
  useEffect(() => {
    if (!turnFiling) return;
    setDocFiling(turnFiling);
    setDocShow(null);
  }, [turnFiling]);
  useEffect(
    () =>
      setFilingShowHost((documentId, filingId, sid) => {
        // The pane opens the report it shows (bench workspace reports only): that is the open report beside the chat.
        setDocFiling(filingId);
        setDocOpen(null);
        setDocShow({ documentId, filingId, sid, nonce: ++docNonce.current });
        setTab(DOC_COPY.tab);
        return true;
      }),
    []
  );
  useEffect(
    () =>
      setReportOpenHost((documentId, reason) => {
        setDocShow(null);
        setDocOpen({ documentId, fromMoe: reason === "created", nonce: ++docNonce.current });
        return true;
      }),
    []
  );
  const onShowInDocument = useCallback((filingId: string) => {
    setDocFiling(filingId);
    setDocShow(null);
    setTab(DOC_COPY.tab);
  }, []);
  // A newer sign of the lit filing (its record grew, a turn ended) reads its parts again when the last read found none.
  const filingRef =
    follow.chat?.filings.find((f) => f.jobId === docFiling) ??
    state.linked.find((l) => l.scope === "filing" && l.jobId === docFiling);
  const filingDoc = useFilingDoc(docFiling, `${filingRef?.steps ?? ""}.${state.refreshKey}`);
  const docHighlight = useMemo<DocHighlight | null>(() => {
    if (!docFiling) return null;
    const value = filingDoc.status === "ready" ? filingDoc.value : null;
    const forRound =
      value?.forRoundId ?? (turnFiling === docFiling ? (turnFilingRef?.forRoundId ?? null) : null);
    const sameChat = !value || value.chatId === state.runId;
    const at = forRound && sameChat ? state.rounds.indexOf(forRound) : -1;
    return {
      filingId: docFiling,
      turn: at >= 0 ? at + 1 : null,
      // The record's report, else (not read yet) the report a Show named for it.
      documentId:
        value?.parts.documentId ?? (docShow?.filingId === docFiling ? docShow.documentId : null),
      sids: value ? [...value.parts.added, ...value.parts.changed] : [],
      blocks: value?.parts.blocks ?? null,
      partsMissing: filingDoc.status === "missing",
    };
  }, [
    docFiling,
    filingDoc,
    turnFiling,
    turnFilingRef?.forRoundId,
    state.runId,
    state.rounds,
    docShow,
  ]);

  // The picker also offers every published workflow (workflow:<id>): the map lights the nodes its definition runs.
  const published = useMemo(() => publishedWorkflows(store.data?.keys ?? []), [store.data]);
  const pickedFlow = published.find((p) => p.key === workflow) ?? null;
  const workflowView = useMemo(
    () =>
      pickedFlow ? { title: pickedFlow.title, nodes: workflowNodeIds(pickedFlow.value) } : null,
    [pickedFlow]
  );
  const turnNo = state.roundId ? state.rounds.indexOf(state.roundId) + 1 : 0;
  const heading =
    workflow === "Chat turn"
      ? !state.runId
        ? "Chat turn · all of Moe's parts"
        : `Chat turn${turnNo > 0 ? ` · Turn ${turnNo}` : ""} · ${running ? "live" : "loaded"}`
      : (pickedFlow?.title ?? workflow);
  // The banner is for a chat followed from the app ("Watch on bench", ?follow=); the dock's own turns get the pill.
  const following = follow.chat && follow.busy ? follow.chat.title : null;
  const dockTitle = follow.chat?.title ?? null;

  return (
    <ContentStoreContext.Provider value={store}>
      <div className="moe-bench flex h-full min-h-0 flex-col gap-4 overflow-clip p-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="m-0 text-xl font-semibold leading-7">Moe bench</h1>
            </div>
            <p className="m-0 mt-0.5 text-[13px] leading-5 text-[var(--bench-ink-3)]">
              {SUBTITLE[mode]}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <SwitchesStrip
              enabled={signedIn}
              canPublish={store.data?.canPublish !== false}
              liveVersion={store.data?.liveVersion ?? null}
              onPublished={() => {
                void store.refresh();
                setVersionsKey((k) => k + 1);
              }}
            />
            <button
              type="button"
              data-testid="tour-open"
              aria-expanded={tourOpen}
              onClick={() => setTourOpen(true)}
              className={btnClass("secondary")}
            >
              {TOUR_COPY.open}
            </button>
            <Pill>
              <Icon name="shield" size={13} />
              Admin only
            </Pill>
            <Seg label="Bench mode">
              {(["watch", "build"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  onClick={() => setMode(m)}
                  className={`${segClass(mode === m)} px-3.5`}
                >
                  {m === "watch" ? "Watch" : "Build"}
                </button>
              ))}
            </Seg>
          </div>
        </header>

        <Panel>
          <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Caps className="mr-1">Workflow</Caps>
              {[
                ...WORKFLOWS.map((w) => ({ key: w as Workflow, title: w as string })),
                ...published.map((p) => ({ key: p.key as Workflow, title: p.title })),
              ].map(({ key: w, title }) => (
                <button
                  key={w}
                  type="button"
                  aria-pressed={workflow === w}
                  onClick={() => setWorkflow(w)}
                  className={`h-[30px] rounded-md px-2.5 text-[13px] focus-visible:outline-2 focus-visible:outline-[var(--bench-accent)] ${
                    workflow === w
                      ? "border-[1.5px] border-[var(--bench-accent)] bg-[var(--bench-accent-tint)] font-semibold text-[var(--bench-accent-ink)]"
                      : "border border-[var(--bench-tile-line)] bg-white text-[var(--bench-ink-2)] hover:text-[var(--bench-ink)]"
                  }`}
                >
                  {title}
                </button>
              ))}
            </div>
            {mode === "build" ? (
              <DraftsBar
                store={store}
                trayOpen={trayOpen}
                onToggleTray={() => setTrayOpen((o) => !o)}
                onRunTests={() => {
                  setEvalPreset(null);
                  setContentPanel("tests");
                }}
                onPublish={openPublish}
                onVersions={() => setContentPanel("versions")}
              />
            ) : null}
            {mode === "watch" && dock.workspaceName ? (
              <div data-testid="live-slot" className="flex flex-wrap items-center gap-2">
                <Pill tone="tint">{dock.workspaceName}</Pill>
                <span className="text-xs text-[var(--bench-ink-3)]">
                  Recorded: on preview every turn is kept; on live only bench workspaces are kept
                </span>
                {following ? <Pill>Following: this chat</Pill> : null}
              </div>
            ) : null}
          </div>
          <div
            role="tablist"
            aria-label="Bench"
            className="flex gap-0.5 border-t border-[var(--bench-line)] px-3"
          >
            {TABS.map((t) => (
              <button
                key={t}
                role="tab"
                type="button"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={`-mb-px h-[34px] border-b-2 px-3.5 text-[13px] ${
                  tab === t
                    ? "border-[var(--bench-accent)] font-semibold text-[var(--bench-ink)]"
                    : "border-transparent font-medium text-[var(--bench-ink-3)] hover:text-[var(--bench-ink)]"
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </Panel>

        {mode === "build" && store.data && !store.data.storeOn ? (
          <Banner tone="amber" testId="store-off">
            {TRAY_COPY.storeOff}
          </Banner>
        ) : null}
        {mode === "build" && store.status === "error" && store.error ? (
          <Banner tone="red">{store.error}</Banner>
        ) : null}
        {mode === "build" && trayOpen ? <DraftsTray store={store} onOpen={onOpenKey} /> : null}
        {runsError ? <RouteErrorBanner error={runsError} onRetry={() => void loadRuns()} /> : null}
        {traceOn === false ? <TraceOffBanner /> : null}
        {state.error ? <Banner tone="red">{state.error}</Banner> : null}
        {followId ? <FollowBanner title={follow.chat?.title ?? "this chat"} /> : null}

        <div className="flex min-h-0 flex-1 items-stretch gap-4">
          {/* The page never scrolls: the dock keeps its own height (the chat scrolls its thread into view, which would
            otherwise scroll the page), and the tab column scrolls on its own. */}
          <div className="h-full min-h-0 flex-none">
            <BenchDock
              dock={dock}
              chatTitle={dockTitle}
              busy={follow.busy}
              onPart={onPart}
              content={
                store.status === "ready" && store.data
                  ? {
                      drafts: draftCount,
                      liveVersion: store.data.liveVersion,
                      storeOn: store.data.storeOn,
                      mode: dockMode,
                      // The dock's turn on screen went out as a draft turn, and its gate row says live was used.
                      refused:
                        !!state.roundId &&
                        draftTurnRefused(turnModes.current.get(state.roundId), state.steps),
                      onMode: setDockContentMode,
                      // Compare opens the evals form set to one turn, draft and live; nothing is spent until Start
                      // (it used to start the paid replay itself).
                      onCompare: () => {
                        setEvalPreset((p) => ({ n: 1, nonce: (p?.nonce ?? 0) + 1 }));
                        setContentPanel("tests");
                      },
                    }
                  : null
              }
              picker={(close) => (
                <OpenChat
                  initialChatId={followId}
                  onOpenTurn={(t) => {
                    close();
                    openTurn(t);
                  }}
                  onOpenJob={(id) => {
                    close();
                    openJob(id);
                  }}
                />
              )}
            />
          </div>
          {/* The scrollbar's room is always kept: the map sizes itself to this column's width and its height to that,
            so a scrollbar coming and going changed the width, which changed the height, which brought the scrollbar
            back, and the map re-laid out every frame (Windows' scrollbars take room). */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto [scrollbar-gutter:stable]">
            {contentPanel === "tests" && store.status === "ready" ? (
              <TestsEvalsPanel
                store={store}
                evals={evals}
                sourceChatId={follow.chatId ?? state.runId}
                sourceTurns={
                  follow.chat?.turns.length ?? (state.runId ? state.rounds.length : null)
                }
                sourceTier={lastTurn?.tier ?? state.tier ?? null}
                sourceIsDock={!!follow.chatId}
                preset={evalPreset}
                onPublish={openPublish}
                onClose={() => setContentPanel(null)}
              />
            ) : null}
            {contentPanel === "versions" && store.status === "ready" ? (
              <VersionsPanel
                storeOn={store.data?.storeOn ?? true}
                canPublish={store.data?.canPublish !== false}
                refreshKey={versionsKey}
                onRollback={(version, liveVersion) =>
                  setPublishTarget({ kind: "rollback", version, liveVersion })
                }
                onClose={() => setContentPanel(null)}
              />
            ) : null}
            {job ? (
              <JobPanel
                key={job.id}
                jobId={job.id}
                follow={job.follow}
                carrier={carrier}
                results={benchRows}
                onClose={() => setJob(null)}
                onShowInDocument={onShowInDocument}
                filingTurn={docHighlight?.filingId === job.id ? docHighlight.turn : null}
              />
            ) : null}
            <HereLine id={HERE_BY_TAB[tab]} />
            {tab === "Map" ? (
              <MapPanel
                steps={state.steps}
                marks={state.marks}
                running={running}
                tier={runTier}
                runKey={state.runId && state.roundId ? `${state.runId}:${state.roundId}` : null}
                onShowInSteps={onShowInSteps}
                reached={reached}
                stepSource={stepSource}
                posts={posts}
                mode={mode}
                workflow={workflow}
                workflowView={workflowView}
                heading={heading}
                focus={focus}
              />
            ) : tab === "Steps" ? (
              <StepsPanel
                live={state.liveSteps}
                steps={state.steps}
                note={state.stepsNote}
                running={running}
                traceOn={traceOn}
                traceUrlBase={traceUrlBase}
                rounds={state.rounds}
                roundId={state.roundId}
                onSelectRound={(id) => void selectRound(id)}
                nodeFilter={stepsFilter}
                onClearNodeFilter={() => setStepsFilter(null)}
                source={stepSource}
                linked={state.linked}
                posts={posts}
                onOpenJob={openJob}
              />
            ) : tab === "Runs" ? (
              <div className="flex flex-col gap-4">
                <Panel className="flex flex-col gap-3 p-4">
                  <RunsPicker
                    runs={runs}
                    currentKey={currentKey}
                    onPick={(run) => void loadRun(run)}
                    onRefresh={() => void loadRuns()}
                    hasOlder={moreRuns}
                    loadingOlder={loadingOlder}
                    onShowOlder={() => void loadOlderRuns()}
                  />
                  {state.messages.length > 0 ? (
                    <div className="max-h-96 overflow-y-auto border-t border-[var(--bench-line)] pt-3">
                      <ThreadView
                        messages={state.messages}
                        sources={state.sources}
                        running={running}
                        onFileSettled={() => void refreshThread()}
                      />
                    </div>
                  ) : null}
                </Panel>
                <div className="grid gap-4 xl:grid-cols-2">
                  <Panel aria-label="simpledoc" className="min-w-0 p-4">
                    <ReportPanel runId={state.runId} refreshKey={state.refreshKey} />
                  </Panel>
                  <Panel aria-label="Files" className="min-w-0 p-4">
                    <FilesPanel
                      workspaceId={state.workspaceId}
                      messages={state.messages}
                      refreshKey={state.refreshKey}
                    />
                  </Panel>
                </div>
              </div>
            ) : tab === WORKFLOWS_COPY.tab ? (
              <WorkflowsPanel store={store} editable={mode === "build"} />
            ) : null}
            {/* The Evals tab stays mounted once opened (hidden on the other tabs): its picks, the batch on show and a
              set that is running survive a tab switch. Unmounting it reset the pickers and cancelled a running set. */}
            {evalsOpened ? (
              <div hidden={tab !== "Evals"}>
                <Panel className="p-4">
                  <EvalsPanel
                    onRows={setBenchRows}
                    onOpenRun={openResultRun}
                    onOpenJob={openJob}
                    onTurnSettled={onSetTurnSettled}
                  />
                </Panel>
              </div>
            ) : null}
            <DocumentPane
              key={dockWorkspace ?? "none"}
              workspaceId={dockWorkspace}
              workspaceName={dock.workspaceName}
              visible={tab === DOC_COPY.tab}
              highlight={docHighlight}
              show={docShow}
              open={docOpen}
              refreshKey={state.refreshKey}
              onSeeChange={openJob}
            />
          </div>
        </div>
        {tourOpen ? <BenchTour onShow={showTourStep} onClose={closeTour} /> : null}
        {publishTarget ? (
          <PublishDialog
            target={publishTarget}
            store={store}
            onClose={() => setPublishTarget(null)}
            onPublished={() => setVersionsKey((k) => k + 1)}
            onVersionsChanged={() => setVersionsKey((k) => k + 1)}
            onSeeVersions={() => setContentPanel("versions")}
          />
        ) : null}
      </div>
    </ContentStoreContext.Provider>
  );
}
