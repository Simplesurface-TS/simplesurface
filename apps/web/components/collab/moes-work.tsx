"use client";

/**
 * Collaboration V1 (K6): "Moe's work here", in the People dialog for the owner only. This month's Moe spend in this
 * workspace per person, paid from the workspace's funding (GET /workspaces/:id/people/spend), each person's name on
 * their charges. Can view has no Moe and says so.
 */

import { useEffect, useState } from "react";
import type { CollabPerson, WorkspaceSpendReply } from "@simplesurface/shared";
import { apiFetch } from "@/lib/api";
import type { Collab } from "@/lib/collab/use-collab";
import { CollabAvatar } from "./parts";

/** "October", for the month the reply counts from (UTC, as the server counts). */
const monthOf = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { month: "long", timeZone: "UTC" });

export function MoesWork({
  collab,
  workspaceId,
  people,
  me,
}: {
  collab: Collab;
  workspaceId: string;
  /** The workspace's people (members are listed; open invites are not). */
  people: CollabPerson[];
  me: string;
}) {
  const { t } = collab;
  const [spend, setSpend] = useState<WorkspaceSpendReply | null>(null);
  useEffect(() => {
    let live = true;
    apiFetch<WorkspaceSpendReply>(`/workspaces/${encodeURIComponent(workspaceId)}/people/spend`)
      .then((r) => {
        if (live && Array.isArray(r?.people)) setSpend(r);
      })
      .catch(() => {
        /* the section stays out: nothing to show */
      });
    return () => {
      live = false;
    };
  }, [workspaceId]);
  if (!spend) return null;
  const byId = new Map(spend.people.map((p) => [p.userId, p]));
  const members = people.filter((p) => p.kind === "member");
  const total = spend.people.reduce((a, x) => a + x.usd, 0);
  const label = (p: CollabPerson) => (p.id === me ? t("you", { name: p.name }) : p.name);
  return (
    <section data-testid="collab-moes-work" className="border-t border-paper-sand px-4 py-3">
      <h3 className="font-display text-[14px] font-semibold text-ink-black">
        {t("spend_title", { time: monthOf(spend.since) })}
      </h3>
      <div className="mt-1 font-display text-[20px] font-semibold leading-tight text-ink-black">
        ${total.toFixed(2)}
      </div>
      <p className="mb-2 mt-0.5 text-[12px] text-ink-medium">{t("spend_note")}</p>
      <table className="w-full border-collapse text-[12.5px]">
        <tbody>
          {members.map((p) => {
            const x = byId.get(p.id);
            return (
              <tr
                key={p.id}
                data-testid="collab-moes-work-row"
                className="border-t border-paper-sand first:border-t-0"
              >
                <td className="py-1.5">
                  <span className="inline-flex items-center gap-1.5">
                    <CollabAvatar id={p.id} name={p.name} size="sm" />
                    {label(p)}
                  </span>
                </td>
                {p.role === "view" ? (
                  <td className="py-1.5 text-ink-medium" colSpan={2}>
                    {t("spend_view")}
                  </td>
                ) : (
                  <>
                    <td className="py-1.5 text-ink-medium">
                      {t("spend_asks", { count: x?.asks ?? 0 })}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">${(x?.usd ?? 0).toFixed(2)}</td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
