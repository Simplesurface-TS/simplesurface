"use client";

/**
 * The new-run box at the top of Check a run (founder decision, 28 Oct 2026): type an ask, pick the bench workspace,
 * Draft or Live, Run. It replaces the old Bench's dock. The turn is sent exactly as the dock sends it: `bench: true`,
 * and on Draft the workspace is marked to run on your drafts (lib/moe-bench-dock.ts `setContentMode`), so runMoe says
 * `content: "draft"` and names the workspace. Only the workspace the box runs in is marked (R12).
 *
 * The workspace is one of your bench workspaces (named "bench …", the prefix kept on rename: R4), or a fresh one made
 * on the first run. It is remembered in this browser under its own key, apart from the old dock's. A run can also go
 * on in the chat of the run you have open ("Continue its chat"), for follow-ups such as "make 8 slides".
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Workspace } from "@simplesurface/shared";

import { setContentMode } from "@/lib/moe-bench-dock";
import { runMoe } from "@/lib/moe-run";
import {
  BENCH_PREFIX,
  cancelBenchRun,
  createBenchWorkspace,
  errorLine,
  freshBenchName,
  listBenchWorkspaces,
  renameBenchWorkspace,
  withBenchPrefix,
} from "@/lib/moe-bench/bench-api";

import { useWorkspaceCounts } from "@/lib/moe-bench/workspace-counts";
import { btnClass, caps } from "./bench-next-ui";

const STORE_KEY = "moe-bench-next-run";
const FRESH = "__fresh__";

const NEW_RUN_COPY = {
  ask: "Ask Moe",
  placeholder: "Type an ask, as an analyst would",
  run: "Run",
  running: "Running…",
  stop: "Stop",
  workspace: "Bench workspace",
  fresh: "Fresh bench workspace",
  rename: "Rename this bench workspace",
  draft: "Draft",
  live: "Live",
  onDrafts: (n: number) =>
    n === 0
      ? "You have no drafts: it runs as live does."
      : `Runs on your ${n} ${n === 1 ? "draft" : "drafts"}. Nobody else sees it.`,
  onLive: "Runs on live content, as analysts get it.",
  continueChat: "Continue the open run's chat",
  spends: "Runs spend real money.",
  counts: (files: number, chats: number) =>
    `${files} ${files === 1 ? "file" : "files"} · ${chats} ${chats === 1 ? "chat" : "chats"}`,
} as const;

type Saved = { id: string; name: string } | null;

function readSaved(): Saved {
  try {
    const v = JSON.parse(window.localStorage.getItem(STORE_KEY) ?? "null") as Partial<
      NonNullable<Saved>
    > | null;
    return v && typeof v.id === "string" && typeof v.name === "string"
      ? { id: v.id, name: v.name }
      : null;
  } catch {
    return null;
  }
}

function writeSaved(v: Saved): void {
  try {
    if (v) window.localStorage.setItem(STORE_KEY, JSON.stringify(v));
    else window.localStorage.removeItem(STORE_KEY);
  } catch {
    // Blocked storage: the box still runs, it just forgets the workspace.
  }
}

/** A run the box started: its turn's round (the run's id on this screen), chat and workspace. */
export type StartedRun = {
  id: string;
  runId: string;
  workspaceId: string;
  workspace: string;
  ask: string;
  draft: boolean;
};

export function NewRunBox(props: {
  /** How many drafts you have (the store's). */
  drafts: number;
  /** The run you have open, when its chat can be continued. */
  openRun: { runId: string; workspaceId: string; workspace: string } | null;
  /** The turn has its round: the screen shows it at the top and opens it. */
  onStarted: (run: StartedRun) => void;
  /** The turn ended, however it ended: the screen reads the list again. */
  onEnded: (run: StartedRun | null) => void;
}) {
  const [ws, setWs] = useState<Saved>(null);
  const [list, setList] = useState<Workspace[] | null>(null);
  const [ask, setAsk] = useState("");
  const [mode, setMode] = useState<"draft" | "live">("draft");
  const [cont, setCont] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const stopRef = useRef<{ stop: () => void; ws: string; runId: string | null } | null>(null);
  const marked = useRef(new Set<string>());

  useEffect(() => setWs(readSaved()), []);

  const loadList = useCallback(() => {
    listBenchWorkspaces()
      .then(setList)
      .catch((err: unknown) => setError(errorLine(err, "Could not list the bench workspaces.")));
  }, []);
  useEffect(() => {
    loadList();
  }, [loadList]);

  // Leaving the page forgets the marks this box set (the open run's own mark is the screen's).
  useEffect(() => {
    const set = marked.current;
    return () => {
      for (const id of set) setContentMode(id, null);
      stopRef.current?.stop();
    };
  }, []);

  const pick = (v: Saved) => {
    setWs(v);
    writeSaved(v);
  };

  const counts = useWorkspaceCounts(ws?.id ?? null, running);
  const continuing = cont && props.openRun !== null;
  const target = continuing
    ? { id: props.openRun!.workspaceId, name: props.openRun!.workspace }
    : ws;

  const run = async () => {
    const prompt = ask.trim();
    if (!prompt || running) return;
    setRunning(true);
    setError(null);
    let started: StartedRun | null = null;
    try {
      let where = target;
      if (!where) {
        const name = freshBenchName();
        const made = await createBenchWorkspace(name);
        where = { id: made.id, name };
        pick(where);
        loadList();
      }
      // With no drafts there is nothing to run on: it goes as live, so its record says live.
      const draft = mode === "draft" && props.drafts > 0;
      // The marker runMoe reads when it builds the request: drafts only for this workspace, only on Draft.
      setContentMode(where.id, draft ? "draft" : null);
      if (draft) marked.current.add(where.id);
      const wsId = where.id;
      const wsName = where.name;
      await new Promise<void>((resolve) => {
        let chat: string | null = continuing ? props.openRun!.runId : null;
        let ended = false;
        const end = (err?: string) => {
          if (ended) return;
          ended = true;
          stopRef.current = null;
          if (err) setError(err);
          resolve();
        };
        const stop = runMoe({
          workspaceId: wsId,
          prompt,
          ...(chat ? { sessionId: chat } : {}),
          // A bench turn says so: the live service writes the turn record only for such a request.
          bench: true,
          onRunStarted: (id) => {
            chat = id;
            if (stopRef.current) stopRef.current.runId = id;
          },
          onFrame: (frame) => {
            if (started || typeof frame.roundId !== "string" || !frame.roundId || !chat) return;
            started = {
              id: frame.roundId,
              runId: chat,
              workspaceId: wsId,
              workspace: wsName,
              ask: prompt,
              draft,
            };
            setAsk("");
            props.onStarted(started);
          },
          onRunCompleted: () => end(),
          onError: (message) => end(message),
          onInterrupted: () => end("The connection dropped before the run finished."),
          onRunEnded: () => end("The stream was lost before the run finished."),
          onNotStarted: () => end("It was stopped before it started."),
        });
        stopRef.current = { stop, ws: wsId, runId: chat };
      });
    } catch (err) {
      setError(errorLine(err, "Could not start the run."));
    } finally {
      setRunning(false);
      props.onEnded(started);
    }
  };

  const stopRun = async () => {
    const cur = stopRef.current;
    if (!cur) return;
    cur.stop();
    if (cur.runId) await cancelBenchRun(cur.ws, cur.runId).catch(() => undefined);
  };

  const saveRename = async () => {
    if (!ws || renaming === null) return;
    const name = withBenchPrefix(renaming);
    if (!name) return;
    try {
      await renameBenchWorkspace(ws.id, name);
      pick({ id: ws.id, name });
      setRenaming(null);
      loadList();
    } catch (err) {
      setError(errorLine(err, "Could not rename the bench workspace."));
    }
  };

  const seg = (on: boolean) =>
    `rounded-sm border-0 px-[9px] py-0.5 text-[12px] ${
      on
        ? "bg-[var(--bn-field)] font-semibold text-ink-black shadow-elevation-1"
        : "bg-transparent text-ink-dark"
    }`;
  const field =
    "w-full rounded-md border border-paper-parchment bg-[var(--bn-field)] px-2 py-1.5 text-[13px] text-ink-black";

  return (
    <form
      aria-label="New run"
      className="border-b border-paper-sand px-[14px] pb-3 pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        void run();
      }}
    >
      <label htmlFor="bn-new-ask" className={caps}>
        {NEW_RUN_COPY.ask}
      </label>
      <textarea
        id="bn-new-ask"
        rows={2}
        value={ask}
        placeholder={NEW_RUN_COPY.placeholder}
        onChange={(e) => setAsk(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void run();
          }
        }}
        className={`${field} mt-1 resize-y`}
      />
      {props.openRun ? (
        <label className="mt-1.5 flex items-center gap-1.5 text-[12px] text-ink-dark">
          <input
            type="checkbox"
            checked={cont}
            disabled={running}
            onChange={(e) => setCont(e.target.checked)}
          />
          {NEW_RUN_COPY.continueChat}
        </label>
      ) : null}
      {continuing ? (
        <div className="mt-1.5 truncate text-[12px] text-ink-medium">
          {props.openRun!.workspace}
        </div>
      ) : renaming !== null ? (
        <div className="mt-1.5 flex items-center gap-1.5 text-[12px]">
          <span className="text-ink-medium">{BENCH_PREFIX}</span>
          <input
            aria-label={NEW_RUN_COPY.rename}
            value={renaming}
            onChange={(e) => setRenaming(e.target.value)}
            className={`${field} min-w-0 flex-1 py-0.5`}
          />
          <button
            type="button"
            className={btnClass({ sm: true })}
            disabled={!withBenchPrefix(renaming)}
            onClick={() => void saveRename()}
          >
            Save
          </button>
          <button
            type="button"
            className={btnClass({ sm: true })}
            onClick={() => setRenaming(null)}
          >
            Cancel
          </button>
        </div>
      ) : (
        <div className="mt-1.5 flex items-center gap-1.5">
          <select
            aria-label={NEW_RUN_COPY.workspace}
            value={ws?.id ?? FRESH}
            disabled={running}
            onChange={(e) => {
              const id = e.target.value;
              if (id === FRESH) return pick(null);
              const w = list?.find((x) => x.id === id);
              if (w) pick({ id: w.id, name: w.name });
            }}
            className={`${field} min-w-0 flex-1 py-1 text-[12px]`}
          >
            <option value={FRESH}>{NEW_RUN_COPY.fresh}</option>
            {ws && !list?.some((w) => w.id === ws.id) ? (
              <option value={ws.id}>{ws.name}</option>
            ) : null}
            {(list ?? []).map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          {ws ? (
            <button
              type="button"
              aria-label={NEW_RUN_COPY.rename}
              title={NEW_RUN_COPY.rename}
              disabled={running}
              className={btnClass({ sm: true })}
              onClick={() => setRenaming(ws.name.replace(/^bench\s*/i, ""))}
            >
              ✎
            </button>
          ) : null}
        </div>
      )}
      {!continuing && ws && counts ? (
        <div className="mt-1 text-[12px] text-ink-medium">
          {NEW_RUN_COPY.counts(counts.files, counts.chats)}
        </div>
      ) : null}
      <div className="mt-2 flex items-center gap-2">
        <div
          role="group"
          aria-label="Content"
          className="inline-flex gap-0.5 rounded-md bg-paper-sand p-0.5"
        >
          {(["draft", "live"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              disabled={running}
              className={seg(mode === m)}
              onClick={() => setMode(m)}
            >
              {m === "draft" ? NEW_RUN_COPY.draft : NEW_RUN_COPY.live}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        {running ? (
          <button type="button" className={btnClass({ sm: true })} onClick={() => void stopRun()}>
            {NEW_RUN_COPY.stop}
          </button>
        ) : null}
        <button
          type="submit"
          className={btnClass({ primary: true, sm: true })}
          disabled={running || !ask.trim()}
        >
          {running ? NEW_RUN_COPY.running : NEW_RUN_COPY.run}
        </button>
      </div>
      <div className="mt-1.5 text-[12px] text-ink-medium">
        {mode === "draft" ? NEW_RUN_COPY.onDrafts(props.drafts) : NEW_RUN_COPY.onLive}{" "}
        {NEW_RUN_COPY.spends}
      </div>
      {error ? (
        <p role="alert" className="m-0 mt-1.5 text-[12px] text-[var(--bn-bad-ink)]">
          {error}
        </p>
      ) : null}
    </form>
  );
}
