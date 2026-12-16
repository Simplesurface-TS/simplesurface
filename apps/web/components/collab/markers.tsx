"use client";

/**
 * Collaboration V1: the small marks other surfaces carry. The people marker (an icon and the count) on the sidebar's
 * title row and on every shared workspace in the switcher and All workspaces, and the owner's by-line there
 * ("Priya's", when it isn't yours): real people since K3, from GET /workspaces (`people`, `role`). A workspace with one
 * person shows none of them.
 *
 * The lock marker on a checked-out document (K7): who holds it, from the workspace's live check-outs.
 */

import { Lock, Users } from "lucide-react";
import type { Workspace } from "@simplesurface/shared";
import { useCollabTeam } from "@/lib/collab/people";
import { leaseOf, useWorkspaceLeases } from "@/lib/collab/leases";
import { useCollab } from "@/lib/collab/use-collab";
import { useCommandsStore } from "@/lib/commands-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

function Marker({
  count,
  t,
}: {
  count: number;
  t: NonNullable<ReturnType<typeof useCollab>>["t"];
}) {
  return (
    <span
      data-testid="collab-people-marker"
      title={t("people_marker", { count })}
      aria-label={t("people_marker", { count })}
      className="inline-flex flex-none items-center gap-[3px] whitespace-nowrap rounded-full bg-paper-sand px-1.5 text-[11px] leading-[18px] text-ink-medium"
    >
      <Users size={11} aria-hidden />
      {count}
    </span>
  );
}

/** The open workspace's marker, on the sidebar's title row. */
export function PeopleMarker() {
  const collab = useCollab();
  const id = useWorkspaceStore((s) => s.activeWorkspace?.id);
  const count = useCommandsStore((s) => s.workspaces.find((w) => w.id === id)?.people?.count ?? 0);
  // Two or more members (people, not open invites): the count itself still includes the owner's open invites.
  const team = useCollabTeam();
  if (!collab || !team || count < 2) return null;
  return <Marker count={count} t={collab.t} />;
}

/** A workspace row's marks: the marker and, when someone else owns it, "Priya's". */
export function WorkspaceRowMarks({ workspace }: { workspace: Workspace }) {
  const collab = useCollab();
  const people = workspace.people;
  if (!collab || !people || people.count < 2) return null;
  const theirs = workspace.role !== undefined && workspace.role !== "owner";
  return (
    <span data-testid="collab-row-marks" className="inline-flex flex-none items-center gap-1.5">
      {theirs && people.ownerName ? (
        <span
          data-testid="collab-byline"
          className="whitespace-nowrap text-[11.5px] text-ink-medium"
        >
          {collab.t("byline", { name: people.ownerName.split(" ")[0] ?? people.ownerName })}
        </span>
      ) : null}
      <Marker count={people.count} t={collab.t} />
    </span>
  );
}

/** A document row's lock: "Priya" (or "You") while someone has it checked out. */
export function LockMarker({ documentId }: { documentId: string }) {
  const collab = useCollab();
  const team = useCollabTeam();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspace?.id ?? null);
  const data = useWorkspaceLeases(workspaceId, !!collab && team);
  const lease = leaseOf(data, documentId);
  if (!collab || !team || !lease) return null;
  const who = lease.holderId === data?.me ? collab.t("lock_you") : lease.holderName;
  return (
    <span
      data-testid="collab-lock-marker"
      title={collab.t("lock_title", { name: lease.holderName })}
      className="inline-flex flex-none items-center gap-[3px] whitespace-nowrap text-[11px] text-ink-medium"
    >
      <Lock size={11} aria-hidden />
      {who}
    </span>
  );
}
