"use client";

/**
 * Check a run's data container (B4): the bench runs of the last 7 days from GET /admin/moe/bench/runs?bench=1&since=,
 * each as the screen's `Run`. `myDrafts` comes from the host content store's drafts (`store.drafts`), the same one
 * fetch Edit & publish reads. The outcome words and the "Failed" rule are the shared benchRunVerdict's.
 *
 * Edit & publish's "Recent runs this key shaped" reads the same route with `key` (findBenchRuns({ bench, key, since })),
 * each item through `toRun`; a row's run id on this screen is its roundId.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  benchRunVerdict,
  traceIdForRecord,
  type BenchBoxTurn,
  type BenchRunListItem,
  type BenchRunsResponse,
} from "@simplesurface/shared";

import { errorLine, findBenchRuns, getBenchChat, getBoxTurns } from "@/lib/moe-bench/bench-api";
import { keyLabel, type ContentStore } from "@/lib/moe-bench/content-api";

import type { Run, RunsScreenData } from "./types";

const RUNS_WINDOW_DAYS = 7;
const RUNS_LIMIT = 100;
const DAY_MS = 24 * 60 * 60_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "$0.33"; "under $0.01" for a cost too small to show in cents. */
export function costWords(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0";
  return usd < 0.01 ? "under $0.01" : `$${usd.toFixed(2)}`;
}

/** "38 s", "2 min 40 s". */
export function durationWords(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 s";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${Math.max(1, s)} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${String(rest).padStart(2, "0")} s` : `${m} min`;
}

/** "Today 14:31", "Yesterday 17:05", "21 Oct 09:40" (local time). */
export function whenWords(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / DAY_MS);
  if (days === 0) return `Today ${hm}`;
  if (days === 1) return `Yesterday ${hm}`;
  return `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })} ${hm}`;
}

/** One list item as the screen's Run. */
export function toRun(
  item: BenchRunListItem,
  traceViewer: BenchRunsResponse["traceViewer"],
  now: Date = new Date()
): Run {
  const verdict = benchRunVerdict(item);
  const applied = item.content?.draft ? (item.content.keys ?? []) : [];
  const traceId = traceViewer ? traceIdForRecord(item.roundId) : null;
  const file = item.result?.file ?? null;
  return {
    id: item.roundId,
    runId: item.runId,
    workspaceId: item.workspaceId,
    workspace: item.workspaceName ?? "bench workspace",
    ask: item.ask,
    when: whenWords(item.startedAt, now),
    cost: costWords(item.usd),
    duration: durationWords(item.ms),
    usd: item.usd,
    outcome: verdict.words,
    tone: verdict.tone,
    failed: verdict.failed,
    running: item.outcome === "running",
    file: file
      ? { kind: file.kind, id: file.id, format: file.format, status: file.status, made: file.made }
      : null,
    filed: item.result?.filed ?? 0,
    keys: item.keysRead
      ? item.keysRead.map((key) => ({
          key,
          name: keyLabel(key),
          ...(applied.includes(key) ? { draft: true } : {}),
        }))
      : null,
    content: item.content
      ? {
          mode: item.content.draft ? "draft" : item.content.askedDraft ? "ignored" : "live",
          drafts: applied,
        }
      : null,
    traceUrl: traceViewer && traceId ? `${traceViewer.urlBase}${traceId}` : null,
  };
}

/** A turn known only by its box (no record here): what Check a run can say of it. */
export function boxRun(chatId: string, t: BenchBoxTurn, now: Date = new Date()): Run {
  const failed = t.ended === "failed";
  return {
    id: t.roundId,
    runId: chatId,
    workspaceId: t.workspaceId,
    workspace: "an analyst's workspace",
    ask: t.ask,
    when: whenWords(t.startedAt, now),
    cost: "cost not recorded here",
    duration: durationWords(t.ms),
    usd: 0,
    outcome: failed ? "Failed" : t.ended === "stopped" ? "Stopped" : "Answered",
    tone: failed ? "bad" : "ok",
    failed,
    running: false,
    file: null,
    filed: 0,
    keys: null,
    content: null,
    traceUrl: null,
  };
}

type ListState = {
  status: RunsScreenData["status"];
  error: string | null;
  runs: Run[];
  traceOn: boolean;
  traceViewer: BenchRunsResponse["traceViewer"];
};

export function useRunsData(store: ContentStore): RunsScreenData {
  const [list, setList] = useState<ListState>({
    status: "loading",
    error: null,
    runs: [],
    traceOn: true,
    traceViewer: null,
  });

  const reload = useCallback(async () => {
    try {
      const res = await findBenchRuns({
        bench: true,
        since: new Date(Date.now() - RUNS_WINDOW_DAYS * DAY_MS),
        limit: RUNS_LIMIT,
      });
      const now = new Date();
      setList({
        status: "ready",
        error: null,
        runs: res.runs.map((r) => toRun(r, res.traceViewer, now)),
        traceOn: res.traceOn,
        traceViewer: res.traceViewer ?? null,
      });
    } catch (err) {
      setList((l) => ({
        ...l,
        status: "error",
        error: errorLine(err, "Could not read the bench runs."),
      }));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const traceViewer = list.traceViewer;
  // A run by its id, in any workspace and at any age: a turn's roundId, or a chat's id (the app's "Watch on bench"
  // link passes the chat it is in), which opens that chat's newest recorded turn.
  const fetchRun = useCallback(
    async (id: string): Promise<Run | null> => {
      if (!UUID_RE.test(id)) return null;
      const res = await findBenchRuns({ round: id, limit: 1 });
      const viewer = res.traceViewer ?? traceViewer;
      const item = res.runs[0];
      if (item) return toRun(item, viewer);
      const chat = await getBenchChat(id).catch((err: unknown) => {
        // 404: no chat of that id is recorded here (or, on live, it is outside a bench workspace).
        if ((err as { status?: number } | null)?.status === 404) return null;
        throw err;
      });
      const turn = chat?.turns.at(-1);
      if (turn) return toRun(turn, viewer);
      // H6: a chat with no record here (on live, an analyst's own chat) can still be opened by its turn boxes.
      const boxed = (await getBoxTurns(id).catch(() => null))?.turns.at(-1);
      return boxed ? boxRun(id, boxed) : null;
    },
    [traceViewer]
  );

  const drafts = store.drafts;
  const myDrafts = useMemo(() => drafts.map((d) => d.label), [drafts]);
  const draftKeys = useMemo(() => new Set(drafts.map((d) => d.key)), [drafts]);

  return {
    status: list.status,
    error: list.error,
    runs: list.runs,
    traceOn: list.traceOn,
    myDrafts,
    draftKeys,
    reload,
    fetchRun,
  };
}

/**
 * Edit & publish's "Recent runs this key shaped": the bench runs of the last 7 days whose record says they read `key`
 * (GET …/runs?bench=1&key=&since=), newest first. Each row's `runId` is the run's id on Check a run (its roundId).
 * Read once per key; a failed read shows no section.
 */
export function useRecentRunsForKey(
  key: string | null,
  limit = 5
): { runId: string; ask: string; meta: string; traceUrl: string | null }[] {
  const [rows, setRows] = useState<{ key: string; runs: Run[] } | null>(null);
  useEffect(() => {
    if (!key) return;
    let alive = true;
    findBenchRuns({
      bench: true,
      key,
      since: new Date(Date.now() - RUNS_WINDOW_DAYS * DAY_MS),
      limit,
    })
      .then((res) => {
        const now = new Date();
        if (alive) setRows({ key, runs: res.runs.map((r) => toRun(r, res.traceViewer, now)) });
      })
      .catch(() => alive && setRows({ key, runs: [] }));
    return () => {
      alive = false;
    };
  }, [key, limit]);
  if (!key || rows?.key !== key) return [];
  return rows.runs.map((r) => ({
    runId: r.id,
    ask: `"${r.ask}"`,
    meta: [r.workspace, r.when, r.outcome, r.cost].join(" · "),
    traceUrl: r.traceUrl,
  }));
}
