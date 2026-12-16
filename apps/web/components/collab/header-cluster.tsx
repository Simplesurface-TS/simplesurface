"use client";

/**
 * Collaboration V1 (K1), reshaped by top bar B (4 Nov 2026): the right zone's "who is here" cluster, before Search.
 *
 *   Team (two or more members): [Shared ⋅ n] [faces ⋅ n] [Share]
 *   Solo (one member):          [Share]
 *
 * Share is the one door for everyone: it opens the People dialog (add someone by email). Solo shows no count and no
 * team wording. The faces (19 Nov: they took over the separate Team button) open the Team thread as a panel over
 * whatever is open, and carry a badge counting the lines others wrote since I last read it (the poller lives with the
 * panel, components/collab/team.tsx); the button's name is "Team". The Shared list button shows for a team whatever
 * the canvas state (its click opens the canvas first, where the list lives), so nothing to its right moves when the
 * canvas opens or closes.
 *
 * No jumping: while People is still loading and the list says there are others, the faces' slot is already its size
 * (grey circles). On a failed refresh the last known faces stay, with a quiet dot that tries again.
 *
 * The Can view pill sits with the workspace name in the left zone (`CollabViewPill`).
 *
 * Phone (under 640px): Shared and Share are icons only, the faces give way to one Team icon, and the Shared and Team
 * counts sit as badges on the icon's corner, so the bar fits a 375px screen.
 */

import { MessagesSquare, Share, UserPlus } from "lucide-react";
import { cn } from "@simplesurface/ui";
import { useCollabStore } from "@/lib/collab/store";
import { newCount, useSharedStore } from "@/lib/collab/shared";
import { useMyCollab, usePeopleStore, useWorkspacePeople } from "@/lib/collab/people";
import { useCanvasLiveStore } from "@/lib/collab/live";
import { useCommandsStore } from "@/lib/commands-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { HEADER_COPY } from "@/lib/home/home-copy";
import type { Collab } from "@/lib/collab/use-collab";
import { useTeamUnread } from "@/lib/collab/team";
import { CollabAvatar, CollabPill } from "./parts";
import { PeopleDialog } from "./people-dialog";
import { TeamCount, useOpenTeam } from "./team";

/** Under 640px a count is a badge on the button's corner, not a pill beside the icon. */
const PHONE_BADGE =
  "max-sm:absolute max-sm:-right-1.5 max-sm:-top-1.5 max-sm:min-w-3.5 max-sm:px-1 max-sm:text-[9.5px] max-sm:leading-[14px]";

const chip =
  "relative flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-paper-parchment bg-paper-white px-2.5 text-[12px] font-medium text-ink-black transition-colors duration-fast hover:bg-paper-sand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30";

/** The most faces the bar shows; more members read as "+n". Keeps the slot one size. */
const MAX_FACES = 3;

export function CollabHeaderCluster({
  collab,
  canvasVisible,
  onOpenCanvas,
}: {
  collab: Collab;
  canvasVisible: boolean;
  onOpenCanvas: () => void;
}) {
  const { t } = collab;
  const s = useCollabStore();
  // Faces and the Shared button only once a second person is in (real people); Share always.
  const team = useMyCollab(true).team;
  // K4 — the Shared list is real: its "new" count is shared blocks of others I haven't seen in it.
  const shared = useSharedStore();
  const fresh = newCount(shared);
  const wsId = useWorkspaceStore((w) => w.activeWorkspace?.id ?? null);
  const listed = useCommandsStore((c) => c.workspaces.find((w) => w.id === wsId));
  const entry = useWorkspacePeople(wsId, true);
  const real = entry?.data;
  const load = usePeopleStore((p) => p.load);
  // K5 — who is here: the members, with the live canvas's presence (and me: I am looking at it).
  const liveHere = useCanvasLiveStore((l) => l.here);
  const members = real?.people.filter((p) => p.kind === "member") ?? [];
  const present = new Set([...liveHere, ...(real ? [real.me] : [])]);
  const here = [...members].sort((a, b) => Number(present.has(b.id)) - Number(present.has(a.id)));
  const shown = here.slice(0, MAX_FACES);
  const more = here.length - shown.length;
  // Still loading People, and the list says others are in: hold the faces' place.
  const listedCount = listed?.people?.count ?? 1;
  const pending = !real && listedCount >= 2 ? Math.min(listedCount, MAX_FACES) : 0;
  const unread = useTeamUnread(wsId);
  const openTeam = useOpenTeam();
  const teamOpen = s.teamPanelFor !== null && s.teamPanelFor === wsId;

  return (
    <div data-testid="collab-header" className="flex shrink-0 items-center gap-1.5">
      {team ? (
        <button
          type="button"
          data-testid="collab-shared-button"
          aria-pressed={shared.open}
          aria-label={fresh ? t("shared_new", { count: fresh }) : t("shared_button")}
          title={fresh ? t("shared_new", { count: fresh }) : t("shared_button")}
          onClick={() => {
            // The Shared list lives on the canvas: open it first.
            if (!canvasVisible) onOpenCanvas();
            shared.setOpen(!shared.open);
          }}
          className={cn(
            chip,
            "px-2",
            shared.open && "border-ink-dark bg-ink-dark text-paper-white hover:bg-ink-dark"
          )}
        >
          <Share size={14} aria-hidden />
          {fresh ? (
            <span
              data-testid="collab-shared-count"
              className={cn(
                PHONE_BADGE,
                "min-w-4 rounded-full bg-accent-amber-muted px-1.5 text-center text-[10.5px] font-bold leading-4 text-on-accent"
              )}
            >
              {fresh}
            </span>
          ) : null}
        </button>
      ) : null}
      {team ? (
        // Team (19 Nov): the faces are the one door to the Team panel, with its unread count as a badge on their
        // corner. Each face keeps its own hover (name, here or not). Under 640px one icon stands in for the faces.
        <span className="relative inline-flex shrink-0">
          <button
            type="button"
            data-testid="collab-team-button"
            aria-pressed={teamOpen}
            aria-label={t("team")}
            title={unread ? t("team_new", { count: unread }) : t("team")}
            onClick={() => openTeam(true)}
            className={cn(
              "relative flex h-8 cursor-pointer items-center rounded-md px-1 transition-colors duration-fast hover:bg-paper-sand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30",
              "max-sm:border max-sm:border-paper-parchment max-sm:bg-paper-white max-sm:px-2",
              teamOpen && "bg-paper-sand max-sm:bg-paper-sand"
            )}
          >
            <MessagesSquare
              size={14}
              aria-hidden
              className={cn("text-ink-black", (real || pending) && "sm:hidden")}
            />
            {real ? (
              <span data-testid="collab-presence" className="hidden items-center sm:flex">
                {shown.map((p, i) => {
                  const on = present.has(p.id);
                  const label = p.id === real.me ? t("you", { name: p.name }) : p.name;
                  return (
                    <span
                      key={p.id}
                      title={on ? t("here_now", { name: label }) : t("not_here", { name: label })}
                      className={i ? "-ml-1.5" : ""}
                    >
                      <CollabAvatar id={p.id} name={p.name} online={on} dim={!on} />
                    </span>
                  );
                })}
                {more > 0 ? (
                  <span className="ml-1 text-[11px] font-medium text-ink-medium">+{more}</span>
                ) : null}
              </span>
            ) : pending ? (
              // Still loading People, and the list says others are in: the faces' place is already its size.
              <span
                data-testid="collab-presence-pending"
                aria-hidden
                className="hidden items-center sm:flex"
              >
                {Array.from({ length: pending }, (_, i) => (
                  <span
                    key={i}
                    className={cn(
                      "h-6 w-6 rounded-full border-2 border-paper-white bg-paper-sand",
                      i && "-ml-1.5"
                    )}
                  />
                ))}
              </span>
            ) : null}
            <TeamCount
              count={unread}
              className={cn("pointer-events-none absolute -right-1.5 -top-1.5", PHONE_BADGE)}
            />
          </button>
          {real && entry?.stale ? (
            <button
              type="button"
              data-testid="collab-presence-stale"
              aria-label={HEADER_COPY.whoRefreshFailed}
              title={HEADER_COPY.whoRefreshFailed}
              onClick={() => wsId && void load(wsId)}
              className="absolute bottom-0.5 right-0 h-2.5 w-2.5 cursor-pointer rounded-full border-2 border-paper-white bg-semantic-warning focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30 max-sm:hidden"
            />
          ) : null}
        </span>
      ) : null}
      <button
        type="button"
        data-testid="collab-people-button"
        onClick={() => s.setPeopleOpen(true)}
        aria-label={t("share")}
        title={t("share")}
        className={cn(chip, "max-sm:px-2")}
      >
        <UserPlus size={14} aria-hidden />
        <span className="max-md:hidden">{t("share")}</span>
      </button>
      <PeopleDialog collab={collab} />
    </div>
  );
}

/** The Can view pill: with the workspace's name, where "where am I" is read. Nothing for anyone who can edit. */
export function CollabViewPill({ collab }: { collab: Collab }) {
  const wsId = useWorkspaceStore((w) => w.activeWorkspace?.id ?? null);
  const listed = useCommandsStore((c) => c.workspaces.find((w) => w.id === wsId));
  const real = useWorkspacePeople(wsId, true)?.data;
  const myRole = real?.people.find((p) => p.kind === "member" && p.id === real.me)?.role;
  const viewing = myRole ? myRole === "view" : listed?.role === "viewer";
  if (!viewing) return null;
  return (
    <span className="ml-1 shrink-0 max-md:hidden">
      <CollabPill tone="view" testId="collab-view-pill">
        {collab.t("role_view")}
      </CollabPill>
    </span>
  );
}
