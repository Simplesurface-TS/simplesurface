"use client";

/**
 * The owner's invite link, in People under "Add someone by email" (API migration 0144). The role the link grants
 * (Can view unless the owner picks Can edit), "Copy invite link" (turns the link on the first time, then copies it),
 * and "Turn off link" while one is live. Turning it off and on makes a new link, so old ones stop working. Every line
 * is a copy:collab.LINES entry.
 */

import { useEffect, useState } from "react";
import { Button } from "@simplesurface/ui";
import type { InviteLink } from "@simplesurface/shared";
import { readInviteLink, turnOffInviteLink, turnOnInviteLink } from "@/lib/collab/invite-link";
import type { PeopleNotice } from "@/lib/collab/people";
import type { CollabT } from "@/lib/collab/use-collab";

const select =
  "h-8 rounded-md border border-paper-parchment bg-paper-white px-1 text-[12px] text-ink-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40";

type Role = InviteLink["role"];

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function InviteLinkBox({
  t,
  workspaceId,
  onNotice,
  onLive,
}: {
  t: CollabT;
  workspaceId: string;
  onNotice: (n: PeopleNotice | null) => void;
  /** Told whether a link is live (People's remove confirm says so). */
  onLive?: (live: boolean) => void;
}) {
  const [link, setLink] = useState<InviteLink | null>(null);
  const [role, setRole] = useState<Role>("view");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    onLive?.(!!link);
  }, [link, onLive]);

  useEffect(() => {
    return () => onLive?.(false);
  }, [onLive]);

  useEffect(() => {
    let gone = false;
    void readInviteLink(workspaceId).then((r) => {
      if (gone || !r.ok) return;
      setLink(r.link);
      if (r.link) setRole(r.link.role);
    });
    return () => {
      gone = true;
    };
  }, [workspaceId]);

  const roleName = (r: Role) => t(r === "edit" ? "role_edit" : "role_view");

  const turnOn = async (next: Role, copy: boolean) => {
    if (busy) return;
    setBusy(true);
    const r = await turnOnInviteLink(workspaceId, next);
    setBusy(false);
    if (!r.ok) return onNotice(r.notice);
    setLink(r.link);
    if (!copy || !r.link) return onNotice(null);
    // A browser that refuses the clipboard: the link stays in the box to copy by hand.
    const copied = await copyText(r.link.url);
    onNotice(
      copied ? { kind: "ok", line: "link_copied", vars: { role: roleName(r.link.role) } } : null
    );
  };

  const turnOff = async () => {
    if (busy) return;
    setBusy(true);
    const r = await turnOffInviteLink(workspaceId);
    setBusy(false);
    if (!r.ok) return onNotice(r.notice);
    setLink(null);
    onNotice({ kind: "ok", line: "link_off_done" });
  };

  return (
    <div className="mt-3 border-t border-paper-sand pt-3" data-testid="collab-invite-link">
      <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-medium">
        {t("link_label")}
      </span>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        {link ? (
          <input
            readOnly
            aria-label={t("link_label")}
            data-testid="collab-invite-link-url"
            value={link.url}
            onFocus={(e) => e.currentTarget.select()}
            className="h-8 min-w-0 flex-[1_1_200px] rounded-md border border-paper-parchment bg-paper-cream px-2.5 text-[12px] text-ink-dark"
          />
        ) : null}
        <select
          aria-label={`${t("link_label")}: ${t("role_head")}`}
          data-testid="collab-invite-link-role"
          className={select}
          value={role}
          disabled={busy}
          onChange={(e) => {
            const next = e.target.value as Role;
            setRole(next);
            // A live link takes the new role at once; an off one waits for Copy.
            if (link) void turnOn(next, false);
          }}
        >
          <option value="view">{t("role_view")}</option>
          <option value="edit">{t("role_edit")}</option>
        </select>
        <Button
          type="button"
          size="sm"
          data-testid="collab-invite-link-copy"
          disabled={busy}
          onClick={() => void turnOn(role, true)}
        >
          {t("link_copy")}
        </Button>
        {link ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="collab-invite-link-off"
            disabled={busy}
            onClick={() => void turnOff()}
          >
            {t("link_off")}
          </Button>
        ) : null}
      </div>
      {role === "edit" ? (
        <p className="mt-1.5 text-[12px] text-ink-dark" data-testid="collab-invite-link-pays">
          {t("link_pays")}
        </p>
      ) : null}
      <p className="mt-1.5 text-[12px] text-ink-medium">{t("link_help")}</p>
    </div>
  );
}
