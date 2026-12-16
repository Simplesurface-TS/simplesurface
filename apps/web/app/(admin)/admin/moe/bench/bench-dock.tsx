"use client";

/**
 * The docked Moe: the real chat (components/workspace/moe-prompt.tsx, through the same lazy wrapper the workspace
 * page uses), mounted once by the bench shell beside every tab. It runs in a bench workspace (named "bench …") so the
 * live service records its turns; lib/moe-bench-dock.ts marks that workspace so every run the chat starts says
 * `bench: true`. Nothing of the chat is forked or wrapped beyond that.
 *
 * Open it is 400 wide with the chat's product look (cream, gold): a header with "Moe", the chat picker ("Open a chat"),
 * "+ New chat" and a collapse control. Collapsing it to a 48 px rail hides it without unmounting it, so the chat keeps
 * its state and its stream; the rail's dot says whether a turn or a job is running. It starts open. Open or collapsed,
 * and the workspace, are remembered per viewer in local storage (a convenience: it can come back empty).
 *
 * "What made this?": a click in a part of the chat the bench knows (what-made-this.ts) also opens its node.
 *
 * Draft content (the content store): under the header, "Draft on · this chat uses your N draft changes" with a
 * Draft | Live toggle and "Compare draft and live", or "Live · vN". The toggle sets this workspace's marker
 * (lib/moe-bench-dock.ts `setContentMode`, owned by the shell), so the chat's requests say `content: "draft"`.
 *
 * The chat is mounted `docked` (it draws whatever the app's `moePanelOpen` flag says, with no Tab trap and no Esc) and
 * `bench` (its runs say so). The flag is kept off while the bench is up and put back as it was when the bench goes:
 * on, it would make each fresh mount reopen the workspace's latest thread, and "+ New chat" is a fresh mount.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { MoePrompt } from "@/components/workspace/moe-prompt-lazy";
import { setBenchDockWorkspace } from "@/lib/moe-bench-dock";
import { useSessionsStore } from "@/lib/sessions-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

import {
  createBenchWorkspace,
  errorLine,
  freshBenchName,
  renameBenchWorkspace,
} from "@/lib/moe-bench/bench-api";
import { useWorkspaceCounts } from "@/lib/moe-bench/workspace-counts";
import { WorkspaceControl } from "./bench-workspaces";
import { segClass } from "./bench-ui";
import { PART_HOVER_CSS, madeBy, type MadeBy } from "./what-made-this";

const STORE_KEY = "moe-bench-dock";

export const DOCK_COPY = {
  draftOn: (n: number) =>
    `Draft on · this chat uses your ${n} draft ${n === 1 ? "change" : "changes"}`,
  live: (v: number) => `Live · v${v}`,
  storeOff: "Content store off · every user gets the built-in defaults",
  refused:
    "The server ran this turn on live content, not your drafts. Drafts apply only for a platform admin, in a workspace named “bench …”.",
  draft: "Draft",
  liveWord: "Live",
  compare: "Compare draft and live",
} as const;

/** What the dock shows of the content store: the drafts count, live version, the toggle and Compare. */
export type DockContent = {
  drafts: number;
  liveVersion: number;
  /** False with MOE_CONTENT_STORE=0: live is the repo defaults, whatever version was published. */
  storeOn?: boolean;
  mode: "draft" | "live";
  /** The last turn was sent as a draft turn but the server ran it on live content. */
  refused?: boolean;
  onMode: (mode: "draft" | "live") => void;
  /** Starts the draft-against-live eval on this chat; absent while one runs or with no chat open. */
  onCompare?: (() => void) | null;
};

type Saved = { open: boolean; workspaceId: string | null; workspaceName: string | null };
const DEFAULT_SAVED: Saved = { open: true, workspaceId: null, workspaceName: null };

export function readDockSaved(): Saved {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (!raw) return DEFAULT_SAVED;
    const v = JSON.parse(raw) as Partial<Saved>;
    return {
      open: v.open !== false,
      workspaceId: typeof v.workspaceId === "string" ? v.workspaceId : null,
      workspaceName: typeof v.workspaceName === "string" ? v.workspaceName : null,
    };
  } catch {
    return DEFAULT_SAVED;
  }
}

function writeDockSaved(v: Saved): void {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(v));
  } catch {
    // Private window or blocked storage: the dock still works, it just forgets.
  }
}

/** The dock's own state: open or a rail, and its bench workspace (made on first use, then remembered). */
export function useBenchDock() {
  const [saved, setSaved] = useState<Saved>(DEFAULT_SAVED);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => setSaved(readDockSaved()), []);

  // Written after a change the viewer made (never the default before the stored value is read).
  const dirty = useRef(false);
  useEffect(() => {
    if (!dirty.current) return;
    dirty.current = false;
    writeDockSaved(saved);
  }, [saved]);

  const update = useCallback((patch: Partial<Saved>) => {
    dirty.current = true;
    setSaved((s) => ({ ...s, ...patch }));
  }, []);

  // Docked: runs in this workspace say bench. Undocked when the page goes. A layout effect, so the docked id is in
  // place in the same commit that mounts the chat for it: a passive effect runs after the chat's own (children's
  // effects run first), so for one render the chat of a newly docked workspace saw the old id or none, and its first
  // requests (a resume, a post-turn request, a turn) went out without `bench: true` or with the old workspace's
  // Draft | Live mode. Seen as an intermittent bench-wire.test.tsx failure (review of PR #915).
  useLayoutEffect(() => {
    setBenchDockWorkspace(saved.workspaceId);
    return () => setBenchDockWorkspace(null);
  }, [saved.workspaceId]);

  const start = useCallback(async () => {
    setStarting(true);
    setError(null);
    try {
      const name = freshBenchName();
      const ws = await createBenchWorkspace(name);
      update({ workspaceId: ws.id, workspaceName: name, open: true });
    } catch (err) {
      setError(errorLine(err, "Could not create the bench workspace."));
    } finally {
      setStarting(false);
    }
  }, [update]);

  const setOpen = useCallback((open: boolean) => update({ open }), [update]);

  /** Switch the dock to another bench workspace (remembered per viewer). */
  const select = useCallback(
    (id: string, name: string) => update({ workspaceId: id, workspaceName: name }),
    [update]
  );

  /** Rename the current workspace; `name` already carries the "bench " prefix. */
  const rename = useCallback(
    async (name: string) => {
      if (!saved.workspaceId) return;
      await renameBenchWorkspace(saved.workspaceId, name);
      update({ workspaceName: name });
    },
    [saved.workspaceId, update]
  );

  return {
    open: saved.open,
    workspaceId: saved.workspaceId,
    workspaceName: saved.workspaceName,
    error,
    starting,
    setOpen,
    start,
    select,
    rename,
    /** A fresh bench workspace for the dock (the old one stays, unused). */
    restart: start,
  };
}

export type BenchDockState = ReturnType<typeof useBenchDock>;

export function BenchDock({
  dock,
  chatTitle = null,
  busy = false,
  picker = null,
  onPart,
  content = null,
}: {
  dock: BenchDockState;
  /** The open chat's title (from its record), for the chat picker's button. */
  chatTitle?: string | null;
  /** A turn or a job is running: no new chat, and the rail's dot is amber. */
  busy?: boolean;
  /** "Open a chat", shown over the dock when the chat picker is open; `close` shuts it (a pick does). */
  picker?: ((close: () => void) => React.ReactNode) | null;
  /** A click landed in a part of the chat the bench knows ("What made this?"). */
  onPart?: (made: MadeBy) => void;
  /** The content store's line under the header; null when the store is not on this server. */
  content?: DockContent | null;
}) {
  const { open, setOpen } = dock;
  // The app's `moePanelOpen` flag stays off while the bench is up, and is put back as the bench found it when it goes
  // (the next workspace page must not open with Moe). A docked chat draws without the flag; turning the flag on is
  // what makes the chat reopen the workspace's latest thread when it mounts, which would undo "+ New chat".
  useEffect(() => {
    const before = useWorkspaceStore.getState().moePanelOpen;
    if (before) useWorkspaceStore.setState({ moePanelOpen: false });
    return () => useWorkspaceStore.setState({ moePanelOpen: before });
  }, []);

  // "+ New chat": the docked chat starts empty when it mounts, so a new chat is a fresh mount of it.
  const [chatKey, setChatKey] = useState(0);
  const newChat = useCallback(() => {
    useSessionsStore.getState().setCurrentRunId(null);
    setChatKey((k) => k + 1);
  }, []);
  const [pickerOpen, setPickerOpen] = useState(false);
  // Another workspace is another chat: the picker closes and the sessions store forgets the old thread.
  const counts = useWorkspaceCounts(dock.workspaceId, busy);
  const firstWorkspace = useRef(true);
  useEffect(() => {
    if (firstWorkspace.current) {
      firstWorkspace.current = false;
      return;
    }
    useSessionsStore.getState().setCurrentRunId(null);
    setPickerOpen(false);
  }, [dock.workspaceId]);

  const btn =
    "inline-flex h-7 items-center gap-1 rounded-md border border-[var(--chat-line)] bg-white px-2 text-xs text-[var(--chat-ink)] hover:bg-[var(--chat-cream)] disabled:cursor-not-allowed disabled:opacity-60";
  const dot = busy ? "var(--bench-active)" : "var(--chat-idle)";

  return (
    <aside
      aria-label="Moe chat"
      data-testid="bench-dock"
      data-open={open ? "true" : "false"}
      className={`box-border flex h-full flex-none flex-col overflow-clip rounded-xl border border-[var(--chat-line)] bg-[var(--chat-cream)] text-[var(--chat-ink)] ${
        open ? "w-[400px]" : "w-12"
      }`}
    >
      <style>{PART_HOVER_CSS}</style>
      {open ? null : (
        <div className="flex flex-col items-center gap-3 py-3">
          <button
            type="button"
            aria-label="Open the Moe chat"
            aria-expanded={false}
            onClick={() => setOpen(true)}
            className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-lg border border-[var(--chat-line)] bg-white text-[13px] font-bold text-[var(--chat-gold)]"
          >
            M
          </button>
          <span
            role="img"
            aria-label={busy ? "Chat running" : "Chat idle"}
            title={busy ? "Chat running" : "Chat idle"}
            className="h-2.5 w-2.5 rounded-full"
            style={{ background: dot }}
          />
          <span className="text-xs text-[var(--chat-ink-2)] [writing-mode:vertical-rl]">
            {busy ? "Running" : "Moe"}
          </span>
        </div>
      )}
      {/* Hidden, never unmounted, while collapsed: the chat keeps its thread and its stream. */}
      <div hidden={!open} className="relative flex min-h-0 flex-1 flex-col">
        <div className="border-b border-[var(--chat-line)] px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <span className="text-[15px] font-bold text-[var(--chat-gold)]">Moe</span>
            <button
              type="button"
              aria-expanded={pickerOpen}
              aria-label="Open a chat"
              onClick={() => setPickerOpen((v) => !v)}
              className={`${btn} min-w-0 max-w-[170px]`}
            >
              <span className="truncate">{chatTitle ?? "New chat"}</span>
              <svg
                aria-hidden="true"
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>
            <span className="flex-1" />
            <button
              type="button"
              disabled={busy || !dock.workspaceId}
              title={busy ? "A turn or a job is running" : undefined}
              onClick={newChat}
              className={btn}
            >
              + New chat
            </button>
            <button
              type="button"
              aria-label="Collapse to a rail"
              aria-expanded={true}
              onClick={() => setOpen(false)}
              className={`${btn} w-7 justify-center px-0`}
            >
              <svg
                aria-hidden="true"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              >
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M9 4v16" />
              </svg>
              <span className="sr-only">Collapse</span>
            </button>
          </div>
          {dock.workspaceId ? (
            <WorkspaceControl
              workspaceId={dock.workspaceId}
              workspaceName={dock.workspaceName}
              counts={counts}
              busy={busy}
              starting={dock.starting}
              onSelect={dock.select}
              onFresh={() => void dock.restart()}
              onRename={dock.rename}
            />
          ) : null}
          {content && dock.workspaceId ? (
            <div
              data-testid="dock-content"
              data-mode={content.drafts > 0 ? content.mode : "live"}
              className="mt-2 flex flex-wrap items-center gap-1.5 text-xs"
            >
              <span className="font-semibold">
                {content.drafts > 0 && content.mode === "draft"
                  ? DOCK_COPY.draftOn(content.drafts)
                  : content.storeOn === false
                    ? DOCK_COPY.storeOff
                    : DOCK_COPY.live(content.liveVersion)}
              </span>
              {content.drafts > 0 ? (
                <>
                  <div
                    role="group"
                    aria-label="Content"
                    className="flex gap-0.5 rounded-lg bg-[var(--bench-seg)] p-[3px]"
                  >
                    {(["draft", "live"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={content.mode === m}
                        onClick={() => content.onMode(m)}
                        className={`${segClass(content.mode === m)} h-6 px-2 text-xs`}
                      >
                        {m === "draft" ? DOCK_COPY.draft : DOCK_COPY.liveWord}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={!content.onCompare}
                    onClick={() => content.onCompare?.()}
                    className={btn}
                  >
                    {DOCK_COPY.compare}
                  </button>
                </>
              ) : null}
              {content.refused ? (
                <p
                  role="alert"
                  data-testid="dock-drafts-refused"
                  className="m-0 w-full text-xs text-[var(--bench-red-ink)]"
                >
                  {DOCK_COPY.refused}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
        {pickerOpen && picker ? (
          <div
            role="dialog"
            aria-label="Open a chat"
            className="absolute inset-x-3 top-[74px] z-20 max-h-[70%] overflow-auto rounded-[10px] border border-[var(--bench-tile-line)] bg-white p-3.5 shadow-[0_16px_40px_rgba(20,26,35,0.18)]"
          >
            {picker(() => setPickerOpen(false))}
          </div>
        ) : null}
        <div
          className="moe-dock-parts min-h-0 flex-1 overflow-clip"
          onClickCapture={(e) => {
            const made = onPart ? madeBy(e.target) : null;
            if (made) onPart!(made);
          }}
        >
          {dock.workspaceId ? (
            <MoePrompt
              key={`${dock.workspaceId}:${chatKey}`}
              workspaceId={dock.workspaceId}
              workspaceName={dock.workspaceName ?? "bench"}
              docked
              bench
            />
          ) : (
            <div className="flex flex-col gap-2.5 p-3.5 text-[13px] leading-5">
              <p className="m-0">
                The real chat, in a bench workspace of its own. Its turns are recorded and the map
                follows them as they run. Runs here spend real money.
              </p>
              <button
                type="button"
                data-testid="bench-dock-start"
                disabled={dock.starting}
                onClick={() => void dock.start()}
                className="h-8 self-start rounded-lg border border-[var(--chat-ink)] bg-[var(--chat-ink)] px-3 text-xs font-semibold text-white disabled:opacity-60"
              >
                Open the chat
              </button>
              {dock.error ? (
                <p role="alert" className="m-0 text-xs text-[var(--bench-red-ink)]">
                  {dock.error}
                </p>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
