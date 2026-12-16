"use client";

/**
 * Collaboration V1: Team, pinned at the top of the chat list, and its thread (mock-up v2, screen c), on real data
 * since K6 (lib/collab/team.ts). Everyone writes there, Can view too; Moe never reads or answers in it. Lines to people
 * cost nothing. It re-reads on focus and on Refresh; there is no live channel.
 *
 * Team in the top bar (12 Nov): the same thread also opens as a panel over whatever is open (TeamPanelHost, mounted
 * once by the app's layout), from the top bar's faces (its one Team button, 19 Nov), and any line that says "in Team"
 * (TeamLinkedLine). The host also runs the tab's one unread poller; the faces' badge and the pinned row show its count.
 *
 * Also here: the pay hint under the Moe composer (the caller's real pay switch), and what Can view sees instead of
 * the composer (no Moe, no new conversation).
 */

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Pin, X } from "lucide-react";
import { Button, cn } from "@simplesurface/ui";
import { useCollabStore } from "@/lib/collab/store";
import { useMyCollab, useWorkspacePeople } from "@/lib/collab/people";
import { clockOf } from "@/lib/collab/shared";
import {
  useTeamStore,
  useTeamThread,
  useTeamUnread,
  useTeamUnreadPoll,
  type TeamNotice,
} from "@/lib/collab/team";
import { useCollab, useCollabEnabled, type Collab } from "@/lib/collab/use-collab";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { CanViewLine, CollabAvatar } from "./parts";

/** An unread count: "99+" past 99. */
export function TeamCount({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span
      data-testid="collab-team-count"
      className={cn(
        "min-w-4 rounded-full bg-accent-amber-muted px-1.5 text-center text-[10.5px] font-bold leading-4 text-on-accent",
        className
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** The pinned Team row: renders nothing while the switch is off or the workspace has one person. */
export function TeamRow() {
  const collab = useCollab();
  const me = useMyCollab(!!collab);
  const entry = useTeamThread(me.workspaceId, !!collab && me.team);
  const unread = useTeamUnread(me.workspaceId);
  const setOpen = useCollabStore((s) => s.setTeamOpen);
  if (!collab || !me.team) return null;
  const { t } = collab;
  const last = entry?.lines.at(-1);
  return (
    <>
      <button
        type="button"
        data-testid="collab-team-row"
        onClick={() => setOpen(true)}
        className="flex w-full cursor-pointer items-start gap-2 border-b border-paper-parchment bg-transparent px-3.5 py-2.5 text-left hover:bg-paper-sand"
      >
        <Pin size={13} className="mt-0.5 flex-none text-ink-medium" aria-hidden />
        <span className="min-w-0 flex-1">
          <b className="block text-[12.5px] font-medium text-ink-black">{t("team")}</b>
          <span className="text-[11.5px] text-ink-medium">
            {last ? t("team_sub", { time: clockOf(last.createdAt) }) : t("team_empty")}
          </span>
        </span>
        <TeamCount count={unread} />
      </button>
      <div className="px-3.5 pb-0.5 pt-2 text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-medium">
        {t("your_chats")}
      </div>
    </>
  );
}

/** True while the Team thread replaces the chat list. */
export function useTeamOpen(): boolean {
  const collab = useCollab();
  const me = useMyCollab(!!collab);
  const open = useCollabStore((s) => s.teamOpen);
  return !!collab && me.team && open;
}

const iconButton =
  "flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-ink-medium hover:bg-paper-sand hover:text-ink-dark";

/** Opens the open workspace's Team panel (or closes it, when `toggle` and it is open). */
export function useOpenTeam(): (toggle?: boolean) => void {
  const wsId = useWorkspaceStore((s) => s.activeWorkspace?.id ?? null);
  const setFor = useCollabStore((s) => s.setTeamPanelFor);
  return (toggle = false) =>
    setFor(toggle && useCollabStore.getState().teamPanelFor === wsId ? null : wsId);
}

/**
 * Mounted once, by the app's layout, inside a workspace: the tab's unread poller (switch on, two or more people) and
 * the Team panel over whatever is open, while it is open for this workspace. A panel opened in another workspace
 * stays shut here. Esc or × closes it; at phone width it is a full-width sheet.
 */
export function TeamPanelHost() {
  const collab = useCollab();
  const me = useMyCollab(!!collab);
  const on = !!collab && me.team;
  useTeamUnreadPoll(me.workspaceId, on);
  const panelFor = useCollabStore((s) => s.teamPanelFor);
  const setFor = useCollabStore((s) => s.setTeamPanelFor);
  const open = on && !!me.workspaceId && panelFor === me.workspaceId;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    ref.current?.querySelector<HTMLElement>("[data-testid=collab-team-input]")?.focus();
    // Esc closes it from within the panel (or with nothing focused), never from a document or canvas beside it.
    const onKey = (e: KeyboardEvent) => {
      const at = document.activeElement;
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (at === document.body || (at && ref.current?.contains(at))) setFor(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setFor]);
  if (!open || !collab) return null;
  return (
    <aside
      ref={ref}
      role="dialog"
      aria-label={collab.t("team")}
      data-testid="collab-team-panel"
      className="absolute inset-y-0 right-0 z-40 flex w-[380px] max-w-full flex-col border-l border-paper-parchment bg-paper-white shadow-elevation-2 max-sm:fixed max-sm:inset-0 max-sm:w-full max-sm:border-l-0"
    >
      <TeamThread onClose={() => setFor(null)} />
    </aside>
  );
}

/**
 * A line that says "in Team" (e.g. "You can read it, or ask Priya in Team."): its word Team opens the Team panel. The
 * line is the Bench's, so the word is found, not placed; a line without it reads as plain text.
 */
export function TeamLinkedLine({ collab, text }: { collab: Collab; text: string }) {
  const openTeam = useOpenTeam();
  const word = collab.t("team");
  const at = word ? text.lastIndexOf(word) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <button
        type="button"
        data-testid="collab-team-link"
        onClick={() => openTeam()}
        className="cursor-pointer border-0 bg-transparent p-0 font-medium text-kind-explore hover:underline"
      >
        {word}
      </button>
      {text.slice(at + word.length)}
    </>
  );
}

/**
 * The thread. In the chat list (default) its first button goes back to the chats; in the panel (`onClose`) it is a ×
 * that closes the panel. Showing a line it hadn't marks Team read; a count above zero while it shows reads what's new.
 */
export function TeamThread({ onClose }: { onClose?: () => void } = {}) {
  const collab = useCollab();
  if (!collab) return null;
  return <Thread collab={collab} onClose={onClose} />;
}

function Thread({ collab, onClose }: { collab: Collab; onClose?: () => void }) {
  const { t } = collab;
  const me = useMyCollab(true);
  const wsId = me.workspaceId;
  const entry = useTeamThread(wsId, true);
  const people = useWorkspacePeople(wsId, true)?.data;
  const load = useTeamStore((s) => s.load);
  const post = useTeamStore((s) => s.post);
  const markRead = useTeamStore((s) => s.markRead);
  const unread = useTeamUnread(wsId);
  const setOpen = useCollabStore((s) => s.setTeamOpen);
  const lastId = entry?.lines.at(-1)?.id;
  useEffect(() => {
    if (wsId && lastId) void markRead(wsId);
  }, [wsId, lastId, markRead]);
  useEffect(() => {
    if (wsId && unread > 0) void load(wsId);
  }, [wsId, unread, load]);
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<TeamNotice | null>(null);
  const [sending, setSending] = useState(false);
  const here = new Set(people?.people.filter((p) => p.kind === "member").map((p) => p.id) ?? []);
  const nameOf = (id: string, name: string) =>
    id === people?.me ? t("you", { name }) : people && !here.has(id) ? t("gone", { name }) : name;

  const send = async () => {
    if (!wsId || sending || !text.trim()) return;
    setSending(true);
    const bad = await post(wsId, text);
    setSending(false);
    setNotice(bad);
    if (!bad) setText("");
  };

  return (
    <div data-testid="collab-team-thread" className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-paper-parchment px-3.5 py-2">
        {onClose ? null : (
          <button
            type="button"
            aria-label={t("back_to_chats")}
            title={t("back_to_chats")}
            onClick={() => setOpen(false)}
            className={iconButton}
          >
            <ArrowLeft size={14} />
          </button>
        )}
        <h2 className="m-0 flex-1 font-display text-[14px] font-semibold text-ink-black">
          {t("team")}
        </h2>
        <span className="text-[12px] text-ink-medium">
          {entry?.readAt ? (
            <>{t("team_updated", { time: clockOf(new Date(entry.readAt).toISOString()) })} · </>
          ) : null}
          <button
            type="button"
            data-testid="collab-team-refresh"
            onClick={() => wsId && void load(wsId)}
            className="cursor-pointer border-0 bg-transparent p-0 font-medium text-kind-explore hover:underline"
          >
            {t("refresh")}
          </button>
        </span>
        {onClose ? (
          <button
            type="button"
            data-testid="collab-team-close"
            aria-label={t("team_close")}
            title={t("team_close")}
            onClick={onClose}
            className={iconButton}
          >
            <X size={14} />
          </button>
        ) : null}
      </div>
      <CanViewLine t={t} viewing={me.role === "view"} />
      <div
        className="flex min-h-[160px] flex-1 flex-col gap-3 overflow-y-auto px-3.5 py-3"
        aria-live="polite"
      >
        {entry && entry.status !== "loading" && entry.lines.length === 0 ? (
          <p className="text-[12.5px] text-ink-medium" data-testid="collab-team-empty">
            {entry.status === "error" ? t("team_failed") : t("team_empty")}
          </p>
        ) : null}
        {entry?.lines.map((m) => (
          <div key={m.id} className="flex items-start gap-2" data-testid="collab-team-line">
            <CollabAvatar id={m.authorId} name={m.authorName} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-1.5 text-[12px] text-ink-medium">
                <b className="font-semibold text-ink-black">{nameOf(m.authorId, m.authorName)}</b>
                <span>{clockOf(m.createdAt)}</span>
              </div>
              <div className="mt-0.5 whitespace-pre-wrap break-words text-[13px] leading-[1.55] text-ink-black">
                {m.text}
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="border-t border-paper-parchment bg-paper-white px-3 py-2.5">
        <textarea
          data-testid="collab-team-input"
          aria-label={t("team_placeholder")}
          placeholder={t("team_placeholder")}
          value={text}
          maxLength={entry?.maxChars}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          className="min-h-[58px] w-full resize-y rounded-lg border border-paper-parchment bg-paper-white px-2.5 py-2 text-[13px] leading-normal text-ink-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
        />
        {notice ? (
          <p
            role="status"
            data-testid="collab-team-notice"
            className="mt-1 text-[12px] text-semantic-error"
          >
            {t(notice.line, notice.vars)}
          </p>
        ) : null}
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <span className="text-[12px] text-ink-medium">{t("team_free")}</span>
          <Button
            type="button"
            size="xs"
            data-testid="collab-team-send"
            disabled={sending || !text.trim()}
            onClick={() => void send()}
          >
            {t("send")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Under the Moe composer: who pays for the next ask, from the caller's real pay switch ("The workspace pays." / "Your
 * balance pays."). A workspace of one, and Can view (no Moe), show nothing.
 */
export function PayHint() {
  const collab = useCollab();
  const me = useMyCollab(!!collab);
  if (!collab || !me.team || !me.role || me.role === "view") return null;
  return (
    <p
      data-testid="collab-pay-hint"
      className="mt-1 px-2 text-center text-[11.5px] text-ink-medium"
    >
      {me.wsPays ? collab.t("ws_pays") : collab.t("you_pay")}
    </p>
  );
}

/**
 * Can view has no Moe: true while the caller can only view the open workspace (the switch on). The chat list hides
 * "New conversation" and the composer gives way to the Can view line. The server refuses a viewer's run anyway (K2).
 */
export function useCollabViewOnly(): boolean {
  const on = useCollabEnabled();
  const me = useMyCollab(on);
  return on && me.role === "view";
}

/** In place of the Moe composer, for Can view: the one line. */
export function CanViewComposer() {
  const collab = useCollab();
  if (!collab) return null;
  return (
    <div
      data-testid="collab-can-view-composer"
      className="flex-shrink-0 border-t border-paper-parchment bg-semantic-info/15 px-3.5 py-2.5 text-[12.5px] font-semibold text-semantic-info"
    >
      {collab.t("can_view")}
    </div>
  );
}
