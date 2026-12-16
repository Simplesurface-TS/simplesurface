"use client";

/**
 * Sprint 8 — Moe sessions panel.
 *
 * Layout decision: lives INSIDE the Moe dock as a toggleable
 * "history view" instead of a separate right-rail or top-bar
 * surface. Two reasons:
 *   - The sources panel is already on the right, and adding a
 *     second always-visible rail eats canvas real estate fast.
 *   - Sessions are intrinsically a Moe concept — analysts look
 *     for "the Moe conversation about X" not "some panel full of
 *     things". Keeping the list inside the Moe dock means the
 *     "New conversation" button and the list sit next to the
 *     input they drive.
 *
 * Migration 0108 (fork lineage) — a fork is a "side thread" that
 * renders NESTED under its parent, collapsed by default. It never
 * gets a top-level row: two co-equal live threads with no way to
 * resolve which is "the real one" is the failure that makes
 * analysts abandon the feature. "Try a different angle" starts one;
 * "Make this the main thread" swaps which run is canonical (a
 * pointer flip, reversible).
 *
 * Props:
 *   - `workspaceId`: drives which session list we show.
 *   - `onSelectSession(runId)`: callback when a row is clicked (and
 *     after a fork, to open the new side thread).
 *   - `onNewConversation()`: callback for the "New conversation"
 *     button.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  Plus,
  Trash2,
  Loader2,
  AlertCircle,
  Coins,
  ChevronRight,
  ChevronDown,
  GitBranch,
  ArrowUpToLine,
} from "lucide-react";
import { historyListRuns, selectWorkspaceEntry, useSessionsStore } from "@/lib/sessions-store";
import type { SessionSummary } from "@/lib/sessions-api";
import { formatUsd } from "@/lib/money-format";
import { MAKE_MAIN_CHAT, sideChatTitle } from "@/lib/side-chat-words";
import { TeamRow, TeamThread, useCollabViewOnly, useTeamOpen } from "@/components/collab/team";

/** "Fork at the latest turn": a sequence number past any thread's end (the server clamps it). */
const LATEST_TURN = 2_147_483_647;
const SHOW_SESSION_MODEL_LABELS = process.env.NEXT_PUBLIC_SHOW_MODEL_LABELS === "true";

export interface SessionsPanelProps {
  workspaceId: string;
  onSelectSession: (runId: string) => void;
  /** Without it, no "New conversation" row (the Moe panel's chat tabs carry a "+" instead). */
  onNewConversation?: () => void;
  /** A chat was deleted here. */
  onDeleted?: (runId: string) => void;
}

export function SessionsPanel({
  workspaceId,
  onSelectSession,
  onNewConversation,
  onDeleted,
}: SessionsPanelProps) {
  const currentRunId = useSessionsStore((s) =>
    s.currentRunWorkspaceId === workspaceId ? s.currentRunId : null
  );
  const entry = useSessionsStore((s) => selectWorkspaceEntry(s, workspaceId));
  const refreshSessions = useSessionsStore((s) => s.refreshSessions);
  const loadMoreSessions = useSessionsStore((s) => s.loadMoreSessions);
  const deleteSessionAction = useSessionsStore((s) => s.deleteSession);
  const forkSessionAction = useSessionsStore((s) => s.forkSession);
  const promoteMainThreadAction = useSessionsStore((s) => s.promoteMainThread);

  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const teamOpen = useTeamOpen();
  // K6 — Can view has no Moe: Team and their (empty) chat list, no "New conversation".
  const viewOnly = useCollabViewOnly();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [busyRunId, setBusyRunId] = useState<string | null>(null);

  // Load on mount / workspace change.
  useEffect(() => {
    if (!workspaceId) return;
    void refreshSessions(workspaceId);
  }, [workspaceId, refreshSessions]);

  const onDelete = useCallback(
    async (runId: string) => {
      if (confirmingDelete === runId) {
        try {
          await deleteSessionAction(workspaceId, runId);
          onDeleted?.(runId);
        } catch {
          /* error already on the store */
        }
        setConfirmingDelete(null);
        return;
      }
      setConfirmingDelete(runId);
    },
    [confirmingDelete, deleteSessionAction, workspaceId, onDeleted]
  );

  const onFork = useCallback(
    async (run: SessionSummary) => {
      if (busyRunId) return;
      setBusyRunId(run.id);
      try {
        // Fork at the latest turn: the server clamps a large N to the real max. (`message_count` counts only
        // questions and answers, so it is not a sequence number.)
        const newId = await forkSessionAction(workspaceId, run.id, {
          atSequenceNum: LATEST_TURN,
        });
        setExpanded((e) => ({ ...e, [run.id]: true }));
        onSelectSession(newId);
      } catch {
        /* error already on the store */
      } finally {
        setBusyRunId(null);
      }
    },
    [busyRunId, forkSessionAction, onSelectSession, workspaceId]
  );

  const onPromote = useCallback(
    async (runId: string) => {
      if (busyRunId) return;
      setBusyRunId(runId);
      try {
        await promoteMainThreadAction(workspaceId, runId);
      } catch {
        /* error already on the store */
      } finally {
        setBusyRunId(null);
      }
    },
    [busyRunId, promoteMainThreadAction, workspaceId]
  );

  const sideThreadsOf = (runId: string): SessionSummary[] =>
    entry.sideThreadsByParent?.[runId] ?? [];

  // Unsent New chats are never saved; hide zero-message rows so History does not
  // suggest an empty chat exists (optimistic/running open chat still shows).
  const listed = historyListRuns(entry.runs, currentRunId);

  /** Render a run row plus (if expanded) its nested side threads, recursively. */
  const renderRow = (run: SessionSummary, depth: number): ReactNode => {
    const children = sideThreadsOf(run.id);
    const isExpanded = expanded[run.id] ?? false;
    return (
      <div key={run.id}>
        <SessionRow
          run={run}
          depth={depth}
          isCurrent={run.id === currentRunId}
          isConfirmingDelete={confirmingDelete === run.id}
          isBusy={busyRunId === run.id}
          childCount={children.length}
          isExpanded={isExpanded}
          onToggleExpand={() => setExpanded((e) => ({ ...e, [run.id]: !isExpanded }))}
          onClick={() => onSelectSession(run.id)}
          onDeleteClick={() => onDelete(run.id)}
          onCancelDelete={() => setConfirmingDelete(null)}
          onFork={() => onFork(run)}
          onPromote={run.forked_from_run_id ? () => onPromote(run.id) : undefined}
        />
        {isExpanded && children.map((child) => renderRow(child, depth + 1))}
      </div>
    );
  };

  // K1 — collaboration: the Team thread replaces the list while it is open.
  if (teamOpen) {
    return (
      <div data-testid="sessions-panel" className="flex flex-col h-full">
        <TeamThread />
      </div>
    );
  }

  return (
    <div data-testid="sessions-panel" className="flex flex-col h-full">
      {/* Primary "New conversation" action — pinned to the top so
          starting fresh is the first thing a user sees. */}
      {viewOnly || !onNewConversation ? null : (
        <div className="px-3.5 py-2 border-b border-paper-parchment">
          <button
            type="button"
            onClick={onNewConversation}
            data-testid="new-conversation"
            className="w-full flex items-center justify-center gap-1.5 text-[12px] text-on-accent bg-accent-amber hover:bg-accent-amber-light rounded-md px-3 py-1.5 transition-colors duration-fast cursor-pointer"
          >
            <Plus size={12} />
            New conversation
          </button>
        </div>
      )}

      {/* Error banner (dismissal via refresh). Fetch + delete + fork all
          surface failures here. */}
      {entry.error && (
        <div
          role="alert"
          className="mx-3.5 my-2 px-2.5 py-1.5 bg-semantic-error/8 border border-semantic-error/25 rounded-md text-[11px] text-ink-dark flex items-start gap-1.5"
        >
          <AlertCircle size={12} className="text-semantic-error flex-shrink-0 mt-px" />
          <span className="flex-1 min-w-0 break-words">{entry.error}</span>
        </div>
      )}

      {/* List. */}
      <div className="flex-1 overflow-y-auto">
        {/* K1 — collaboration: Team, pinned on top (switch on, more than one person). */}
        <TeamRow />
        {entry.loading && entry.runs.length === 0 ? (
          <div className="flex items-center justify-center py-6 text-ink-light text-[12px]">
            <Loader2 size={12} className="animate-spin mr-1.5" />
            Loading…
          </div>
        ) : listed.length === 0 ? (
          <div className="px-3.5 py-6 text-center text-[12px] text-ink-light">
            {viewOnly
              ? "No conversations yet."
              : "No conversations yet. Start one from the input below."}
          </div>
        ) : (
          <div className="flex flex-col">{listed.map((run) => renderRow(run, 0))}</div>
        )}
      </div>

      {/* Load more — only appears when there might be more rows. */}
      {!entry.exhausted && entry.runs.length > 0 && (
        <div className="px-3.5 py-2 border-t border-paper-parchment">
          <button
            type="button"
            onClick={() => void loadMoreSessions(workspaceId)}
            disabled={entry.loading}
            data-testid="sessions-load-more"
            className="w-full text-[11px] text-ink-medium border border-paper-parchment rounded-md py-1.5 hover:border-accent-amber hover:text-accent-amber-dark transition-colors duration-fast disabled:opacity-50"
          >
            {entry.loading ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * One row in the sessions list. Extracted so the delete-confirm
 * two-state click UI stays close to its render and the parent
 * component doesn't accumulate callbacks per row.
 */
function SessionRow({
  run,
  depth,
  isCurrent,
  isConfirmingDelete,
  isBusy,
  childCount,
  isExpanded,
  onToggleExpand,
  onClick,
  onDeleteClick,
  onCancelDelete,
  onFork,
  onPromote,
}: {
  run: SessionSummary;
  depth: number;
  isCurrent: boolean;
  isConfirmingDelete: boolean;
  isBusy: boolean;
  childCount: number;
  isExpanded: boolean;
  onToggleExpand: () => void;
  onClick: () => void;
  onDeleteClick: () => void;
  onCancelDelete: () => void;
  onFork: () => void;
  onPromote?: () => void;
}) {
  const isSideThread = run.forked_from_run_id != null;
  return (
    // The whole row opens the chat (the title is its button, for the keyboard); only the chevron shows or hides its
    // side chats, and the icons on the right do their own thing.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      onClick={(e) => {
        if (!(e.target as Element).closest("button")) onClick();
      }}
      data-testid="session-row"
      data-run-id={run.id}
      className={`group flex items-start gap-1.5 px-3.5 py-2 border-b border-paper-parchment/60 hover:bg-paper-sand/40 cursor-pointer ${
        isCurrent ? "bg-accent-amber/8" : ""
      }`}
      style={{ paddingLeft: `${14 + depth * 16}px` }}
    >
      {childCount > 0 ? (
        <button
          type="button"
          onClick={onToggleExpand}
          aria-label={isExpanded ? "Hide side chats" : "Show side chats"}
          aria-expanded={isExpanded}
          data-testid="session-expand-toggle"
          className="mt-0.5 flex-shrink-0 text-ink-light hover:text-ink-dark cursor-pointer"
        >
          {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
      ) : (
        <span className="mt-0.5 w-3 flex-shrink-0" aria-hidden />
      )}

      <button type="button" onClick={onClick} className="flex-1 min-w-0 text-left cursor-pointer">
        <div className="flex items-center gap-1.5">
          {isSideThread && (
            <GitBranch size={11} className="flex-shrink-0 text-ink-light" aria-hidden />
          )}
          <span className="text-[12px] font-medium text-ink-dark truncate flex-1">
            {isSideThread ? sideChatTitle(run.title) : run.title || "New conversation"}
          </span>
          {run.from_template && (
            <span className="text-[9px] uppercase tracking-[0.08em] text-accent-amber-dark border border-accent-amber/35 bg-accent-amber/8 rounded-sm px-1 py-0.5 flex-shrink-0">
              From template
            </span>
          )}
          {run.has_plan && (
            <span className="text-[9px] uppercase tracking-[0.08em] text-semantic-info border border-semantic-info/35 bg-semantic-info/8 rounded-sm px-1 py-0.5 flex-shrink-0">
              Plan
            </span>
          )}
          <StatusBadge status={run.status} />
        </div>
        <div className="mt-0.5 flex items-center gap-2 text-[10px] text-ink-light">
          <span>{formatRelative(run.last_message_at)}</span>
          <span>·</span>
          <span>
            {run.message_count} {run.message_count === 1 ? "msg" : "msgs"}
          </span>
          {run.source_count > 0 && (
            <>
              <span>·</span>
              <span>
                {run.source_count} {run.source_count === 1 ? "source" : "sources"}
              </span>
            </>
          )}
          {run.spent_usd > 0 && (
            <>
              <span>·</span>
              <span className="inline-flex items-center gap-0.5">
                <Coins size={9} className="flex-shrink-0" aria-hidden />
                {formatUsd(run.spent_usd)}
              </span>
            </>
          )}
          {SHOW_SESSION_MODEL_LABELS && run.model_label && (
            <>
              <span>·</span>
              <span
                data-testid="session-model"
                className="truncate"
                title={`Model: ${run.model_label}`}
              >
                {run.model_label}
              </span>
            </>
          )}
        </div>
      </button>

      {isConfirmingDelete ? (
        <div className="flex items-center gap-1 flex-shrink-0">
          <button
            type="button"
            onClick={onDeleteClick}
            data-testid="session-delete-confirm"
            className="text-[10px] px-1.5 py-0.5 rounded bg-semantic-error text-white hover:bg-semantic-error/90 cursor-pointer"
          >
            Delete
          </button>
          <button
            type="button"
            onClick={onCancelDelete}
            className="text-[10px] px-1.5 py-0.5 rounded text-ink-medium hover:bg-paper-sand cursor-pointer"
          >
            Cancel
          </button>
        </div>
      ) : (
        // Fork / promote / delete used to be invisible at rest AND on keyboard focus, so "try a different
        // angle" could only be found by hovering. Visible-but-quiet at rest, full strength on hover or when
        // anything inside takes focus.
        <div className="flex items-center gap-1 flex-shrink-0 opacity-60 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100 transition-opacity duration-fast">
          {isBusy ? (
            <Loader2 size={12} className="animate-spin text-ink-light" />
          ) : (
            <>
              {onPromote && (
                <button
                  type="button"
                  onClick={onPromote}
                  data-testid="session-promote-main"
                  aria-label={MAKE_MAIN_CHAT}
                  title={MAKE_MAIN_CHAT}
                  className="flex h-6 w-6 items-center justify-center rounded text-ink-light hover:text-accent-amber-dark cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
                >
                  <ArrowUpToLine size={12} />
                </button>
              )}
              <button
                type="button"
                onClick={onFork}
                data-testid="session-fork"
                aria-label="Try a different angle"
                title="Try a different angle — branch this conversation"
                className="flex h-6 w-6 items-center justify-center rounded text-ink-light hover:text-accent-amber-dark cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
              >
                <GitBranch size={12} />
              </button>
              <button
                type="button"
                onClick={onDeleteClick}
                data-testid="session-delete"
                aria-label={`Delete conversation ${run.title}`}
                title="Delete this conversation"
                className="flex h-6 w-6 items-center justify-center rounded text-ink-light hover:text-semantic-error transition-colors duration-fast cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
              >
                <Trash2 size={12} />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: SessionSummary["status"] }) {
  if (status === "completed") return null;
  const colour =
    status === "running"
      ? "bg-accent-amber/15 text-accent-amber-dark"
      : status === "errored"
        ? "bg-semantic-error/15 text-semantic-error"
        : "bg-paper-sand text-ink-medium";
  // A chat the analyst stopped reads "Stopped" (the word on the turn itself), never the server's "aborted".
  const label = status === "aborted" ? "Stopped" : status;
  return <span className={`text-[9px] px-1 py-px rounded font-mono ${colour}`}>{label}</span>;
}

/**
 * "3h ago" style — good enough for a sessions list without
 * pulling a full i18n / date library. Updates are NOT live
 * (no setInterval) because the sessions list re-renders on
 * state changes often enough to stay reasonably fresh.
 */
export function formatRelative(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const sec = Math.round(ms / 1000);
  if (sec < 60) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day < 7) return `${day}d ago`;
  return new Date(iso).toLocaleDateString();
}
