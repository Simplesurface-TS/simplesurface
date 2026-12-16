"use client";

/**
 * Collaboration V1: the People dialog (mock-up v2, screen a), on the workspace's real people since K3. The list with
 * roles and pay switches, the add box with its refusal lines, remove and cancel-invite through ConfirmDialog, and
 * Leave for everyone but the owner. Only the owner changes anything; everyone else reads it. Every line on it is a
 * copy:collab.LINES entry, the server's refusals included.
 *
 * The invite link (0144) sits under the add box, the owner's only (invite-link-box.tsx).
 *
 * Collaboration S3: a full workspace (people and held places at the limit) shows the `full` line before Add is
 * pressed, and Add is off; Remove, Cancel and Leave keep their confirm open, both buttons busy, until the server has
 * answered.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@simplesurface/ui";
import { emailDomainKey, type CollabPerson } from "@simplesurface/shared";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { expectToLeave } from "@/lib/collab/membership";
import { useCollabStore } from "@/lib/collab/store";
import { usePeopleStore, useWorkspacePeople, type PeopleNotice } from "@/lib/collab/people";
import type { Collab } from "@/lib/collab/use-collab";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { InviteLinkBox } from "./invite-link-box";
import { MoesWork } from "./moes-work";
import { CollabAvatar, CollabPill, CollabSwitch } from "./parts";

const select =
  "h-[26px] rounded-md border border-paper-parchment bg-paper-white px-1 text-[12px] text-ink-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40";

type Confirming = { kind: "remove" | "cancel" | "leave"; person: CollabPerson } | null;

export function PeopleDialog({ collab }: { collab: Collab }) {
  const { t } = collab;
  const router = useRouter();
  const open = useCollabStore((s) => s.peopleOpen);
  const setOpen = useCollabStore((s) => s.setPeopleOpen);
  const workspace = useWorkspaceStore((s) => s.activeWorkspace);
  const wsId = workspace?.id ?? null;
  const entry = useWorkspacePeople(wsId, true);
  const store = usePeopleStore();
  const [notice, setNotice] = useState<PeopleNotice | null>(null);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [viewLineGone, setViewLineGone] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"edit" | "view">("edit");
  const [pays, setPays] = useState(true);
  const [busy, setBusy] = useState(false);
  /** S3 — the confirm's action is with the server: its buttons are busy until it answers. */
  const [removing, setRemoving] = useState(false);
  /** 0144 — the invite link is on (the box tells us): the remove confirm says they can join again with it. */
  const [linkLive, setLinkLive] = useState(false);

  const data = entry?.data;
  const people = data?.people ?? [];
  const me = people.find((p) => p.kind === "member" && p.id === data?.me);
  const own = me?.role === "owner";
  const owner = people.find((p) => p.role === "owner");
  const domains = new Set(people.map((p) => emailDomainKey(p.email))).size;
  const roleText = (r: string) =>
    t(r === "owner" ? "role_owner" : r === "edit" ? "role_edit" : "role_view");
  const label = (p: CollabPerson) => (p.id === data?.me ? t("you", { name: p.name }) : p.name);
  // The server counts people and held places against the limit (lib/collab/people.ts addPerson): so does Add.
  const full = !!data && people.length >= data.limits.people;

  const add = async () => {
    if (!wsId || busy || full) return;
    setBusy(true);
    const r = await store.add(wsId, email, role, pays);
    setBusy(false);
    setNotice(r);
    if (r.kind === "ok") setEmail("");
  };
  const change = async (p: CollabPerson, patch: { role?: "edit" | "view"; pays?: boolean }) => {
    if (!wsId) return;
    const bad = await store.change(wsId, p, patch);
    setNotice(
      bad ??
        (patch.role
          ? {
              kind: "ok",
              line: patch.role === "edit" ? "role_now_edit" : "role_now_view",
              vars: { name: p.name },
            }
          : null)
    );
  };
  const confirm = async () => {
    const c = confirming;
    if (!c || !wsId || removing) return;
    setRemoving(true);
    // A chosen leave: what follows (People answering 404, the sockets refused) is not a removal (S3).
    if (c.kind === "leave") expectToLeave(wsId);
    const bad = await store.remove(wsId, c.person);
    setRemoving(false);
    setConfirming(null);
    if (bad) {
      if (c.kind === "leave") expectToLeave(wsId, false);
      return setNotice(bad);
    }
    if (c.kind === "leave") {
      setOpen(false);
      router.push("/dashboard");
      return;
    }
    setNotice({
      kind: "ok",
      line: c.kind === "cancel" ? "cancelled" : "removed",
      vars: { name: c.person.name },
    });
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setNotice(null);
          else if (wsId) void store.load(wsId);
        }}
      >
        <DialogContent
          size="sm"
          data-testid="collab-people-dialog"
          className="top-1/2 max-h-[calc(100vh-2rem)] w-[calc(100vw-32px)] overflow-y-auto p-0"
        >
          <DialogHeader className="mb-0 flex-row flex-wrap items-center justify-between gap-2 border-b border-paper-sand px-4 py-3">
            <DialogTitle className="text-[15px] font-semibold">{t("people_title")}</DialogTitle>
            <DialogDescription
              className="text-[12px] text-ink-medium"
              data-testid="collab-people-counts"
            >
              {data
                ? `${t("people_count", { count: people.length, max: data.limits.people })} · ${t(
                    "domain_count",
                    { count: domains, max: data.limits.domains }
                  )}`
                : null}
            </DialogDescription>
          </DialogHeader>
          {me?.role === "view" && !viewLineGone ? (
            <div
              data-testid="collab-can-view-line"
              className="flex items-center gap-2 bg-semantic-info/15 px-3.5 py-2 text-[12.5px] font-semibold text-semantic-info"
            >
              <span className="min-w-0 flex-1">{t("can_view")}</span>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => setViewLineGone(true)}
                className="flex h-6 w-6 flex-none cursor-pointer items-center justify-center rounded-md text-ink-medium hover:bg-paper-sand"
              >
                ×
              </button>
            </div>
          ) : null}
          {entry?.status === "error" ? (
            <p role="alert" className="px-4 pt-3 text-[12.5px] text-semantic-error">
              {t("people_failed")}
            </p>
          ) : null}
          {own ? (
            <div className="flex justify-end gap-2.5 px-4 pr-[52px] pt-2 text-[11px] text-ink-medium max-sm:hidden">
              <span className="w-[96px] text-right">{t("role_head")}</span>
              <span className="w-[118px] text-right">{t("pays_head")}</span>
            </div>
          ) : null}
          <ul className="px-4 py-1" data-testid="collab-people-list">
            {people.map((p) => {
              const isOwner = p.role === "owner";
              const invited = p.kind === "invite";
              const isMe = p.id === data?.me && !invited;
              return (
                <li
                  key={`${p.kind}:${p.id}`}
                  data-testid="collab-person"
                  className={`flex flex-wrap items-center gap-2.5 border-t border-paper-sand py-2.5 first:border-t-0 ${invited ? "opacity-60" : ""}`}
                >
                  <CollabAvatar id={p.id} name={p.name} />
                  <div className="min-w-[140px] flex-1">
                    <span className="break-all text-[13px] font-semibold text-ink-black">
                      {label(p)}
                    </span>
                    {invited ? (
                      <span className="ml-1.5">
                        <CollabPill tone="invited">{t("invited")}</CollabPill>
                      </span>
                    ) : null}
                    {p.name !== p.email ? (
                      <span className="block truncate text-[12px] text-ink-medium">{p.email}</span>
                    ) : null}
                  </div>
                  {own && !isOwner ? (
                    <select
                      aria-label={`${t("role_head")}: ${p.name}`}
                      data-testid="collab-role-select"
                      className={select}
                      value={p.role}
                      onChange={(e) => void change(p, { role: e.target.value as "edit" | "view" })}
                    >
                      <option value="edit">{t("role_edit")}</option>
                      <option value="view">{t("role_view")}</option>
                    </select>
                  ) : (
                    <span className="min-w-16 text-right text-[12px] text-ink-dark">
                      {roleText(p.role)}
                    </span>
                  )}
                  {own ? (
                    <span className="flex w-[118px] items-center justify-end gap-1.5 text-[11.5px] text-ink-medium max-sm:w-auto">
                      {isOwner ? null : p.role === "view" ? (
                        t("no_moe")
                      ) : (
                        <>
                          <span>{p.pays ? t("pay_on") : t("pay_off")}</span>
                          <CollabSwitch
                            testId="collab-pay-switch"
                            checked={p.pays}
                            label={`${t("pays_head")}: ${p.name}`}
                            onChange={(on) => void change(p, { pays: on })}
                          />
                        </>
                      )}
                    </span>
                  ) : null}
                  {own ? (
                    isOwner ? (
                      <span className="w-[26px]" />
                    ) : (
                      <button
                        type="button"
                        data-testid="collab-remove-person"
                        aria-label={
                          invited
                            ? t("cancel_invite", { name: p.name })
                            : t("remove_person", { name: p.name })
                        }
                        onClick={() =>
                          setConfirming({ kind: invited ? "cancel" : "remove", person: p })
                        }
                        className="flex h-[26px] w-[26px] flex-none cursor-pointer items-center justify-center rounded-md text-ink-medium hover:bg-paper-sand hover:text-semantic-error"
                      >
                        <X size={14} />
                      </button>
                    )
                  ) : isMe && !isOwner ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="collab-leave"
                      onClick={() => setConfirming({ kind: "leave", person: p })}
                    >
                      {t("leave")}
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {own ? (
            <div
              className="border-t border-paper-sand bg-paper-white px-4 py-3"
              data-testid="collab-add-box"
            >
              <label
                htmlFor="collab-add-email"
                className="text-[11px] font-semibold uppercase tracking-[0.05em] text-ink-medium"
              >
                {t("add_label")}
              </label>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <input
                  id="collab-add-email"
                  data-testid="collab-add-email"
                  type="email"
                  autoComplete="off"
                  value={email}
                  placeholder={t("add_placeholder")}
                  onChange={(e) => setEmail(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void add();
                  }}
                  className="h-8 min-w-0 flex-[1_1_200px] rounded-md border border-paper-parchment bg-paper-white px-2.5 text-[13px] text-ink-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
                />
                <select
                  aria-label={t("role_head")}
                  className={`${select} h-8`}
                  value={role}
                  onChange={(e) => setRole(e.target.value as "edit" | "view")}
                >
                  <option value="edit">{t("role_edit")}</option>
                  <option value="view">{t("role_view")}</option>
                </select>
                <span className="flex items-center gap-1.5 text-[12px] text-ink-dark">
                  <CollabSwitch checked={pays} label={t("pays_head")} onChange={setPays} />
                  {t("pays_head")}
                </span>
                <Button
                  type="button"
                  size="sm"
                  data-testid="collab-add"
                  disabled={busy || full}
                  aria-describedby={full ? "collab-add-full" : undefined}
                  onClick={() => void add()}
                >
                  {t("add_button")}
                </Button>
              </div>
              {full ? (
                <p
                  id="collab-add-full"
                  data-testid="collab-add-full"
                  className="mt-1.5 text-[12px] text-semantic-error"
                >
                  {t("full", { max: data?.limits.people ?? 0 })}
                </p>
              ) : null}
              <p className="mt-1.5 text-[12px] text-ink-medium">{t("role_help")}</p>
              {/* 0144 — the invite link: the role it grants, copy, turn off. */}
              {wsId ? (
                <InviteLinkBox t={t} workspaceId={wsId} onNotice={setNotice} onLive={setLinkLive} />
              ) : null}
            </div>
          ) : owner ? (
            <p
              data-testid="collab-owner-adds"
              className="border-t border-paper-sand bg-paper-white px-4 py-3 text-[12.5px] text-ink-medium"
            >
              {t("owner_adds", { name: owner.name })}
            </p>
          ) : null}
          {notice ? (
            <p
              role="status"
              data-testid="collab-people-notice"
              className={`px-4 pb-3 text-[12.5px] ${notice.kind === "bad" ? "text-semantic-error" : "text-semantic-success"}`}
            >
              {t(notice.line, notice.vars)}
            </p>
          ) : null}
          {/* K6 — the owner's month of Moe per person, once a second person is in. */}
          {own && wsId && data && people.filter((p) => p.kind === "member").length > 1 ? (
            <MoesWork collab={collab} workspaceId={wsId} people={people} me={data.me} />
          ) : null}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={!!confirming}
        title={
          confirming?.kind === "leave"
            ? t("leave_title", { name: workspace?.name ?? "" })
            : confirming?.kind === "cancel"
              ? t("cancel_title", { name: confirming.person.name })
              : t("remove_title", { name: confirming?.person.name ?? "" })
        }
        description={
          confirming?.kind === "leave"
            ? t("leave_body")
            : confirming?.kind === "cancel"
              ? t("cancel_body")
              : linkLive && confirming?.kind === "remove"
                ? `${t("remove_body", { name: confirming.person.name })} ${t("remove_link_on")}`
                : t("remove_body", { name: confirming?.person.name ?? "" })
        }
        confirmLabel={
          confirming?.kind === "leave"
            ? t("leave_confirm")
            : confirming?.kind === "cancel"
              ? t("cancel_confirm")
              : t("remove_confirm")
        }
        testId="collab-remove-confirm"
        busy={removing}
        onCancel={() => {
          if (!removing) setConfirming(null);
        }}
        onConfirm={() => void confirm()}
      />
    </>
  );
}
