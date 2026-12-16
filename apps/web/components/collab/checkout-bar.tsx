"use client";

/**
 * Collaboration V1 (K7): check-out, above a simpledoc's status bar and above every stored file with check-out: a Word,
 * Excel or PowerPoint file, a simpleslides deck (mock-up v2, screen d; the kind by lib/collab/checkout-kind.ts), on real
 * data. One bar for every kind; an editor with unsaved work registers it to be saved before check-in
 * (onBeforeCheckIn). Who holds it and since when, Check out / Check in, the owner's Release, and the Can view
 * line. Only while the switch is on and a second person is in: a workspace of one shows nothing and edits as before.
 *
 * The editors follow the lease on the server: the simpledoc's socket is read-only unless you hold it (the server closes
 * it on every change, and the editor reopens under its new rights); an Office file opens for editing only for the
 * holder, so `onMineChange` reopens it when that changes.
 */

import { useEffect, useRef, useState } from "react";
import { Lock } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@simplesurface/ui";
import { cn } from "@simplesurface/ui";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { apiListSimpleDocVersions } from "@/lib/api";
import { useMyCollab } from "@/lib/collab/people";
import { runBeforeCheckIn } from "@/lib/collab/checkout-kind";
import { clockOf, leaseOf, useLeaseStore, useWorkspaceLeases } from "@/lib/collab/leases";
import { useCollab, useCollabEnabled, type Collab } from "@/lib/collab/use-collab";
import { CanViewLine } from "./parts";
import { TeamLinkedLine } from "./team";

export function CollabCheckoutBar({
  documentId,
  docTitle,
  kind = "simpledoc",
  onMineChange,
}: {
  documentId: string;
  docTitle?: string;
  kind?: "simpledoc" | "file";
  /** Whether I hold it changed (my action, or the lease ended): an Office editor reopens in the matching mode. */
  onMineChange?: () => void;
}) {
  const collab = useCollab();
  const on = useCollabEnabled();
  // Only once a second person is in (real people), like every collaboration element but People.
  const mine = useMyCollab(on);
  if (!collab || !mine.team || !mine.workspaceId) return null;
  return (
    <Bar
      collab={collab}
      workspaceId={mine.workspaceId}
      role={mine.role}
      documentId={documentId}
      docTitle={docTitle || (kind === "simpledoc" ? "simpledoc" : "this file")}
      kind={kind}
      onMineChange={onMineChange}
    />
  );
}

function Bar({
  collab,
  workspaceId,
  role,
  documentId,
  docTitle,
  kind,
  onMineChange,
}: {
  collab: Collab;
  workspaceId: string;
  role: "owner" | "edit" | "view" | null;
  documentId: string;
  docTitle: string;
  kind: "simpledoc" | "file";
  onMineChange?: () => void;
}) {
  const { t } = collab;
  const data = useWorkspaceLeases(workspaceId, true);
  const store = useLeaseStore();
  const lease = leaseOf(data, documentId);
  const me = data?.me ?? null;
  const ce = role === "owner" || role === "edit";
  const owner = role === "owner";
  const [checkingIn, setCheckingIn] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [what, setWhat] = useState("");
  const line = useLeaseStore((s) => s.notes[documentId] ?? null);
  const setNote = useLeaseStore((s) => s.setNote);
  const setLine = (note: string | null) => setNote(documentId, note);
  const holder = lease?.holderName ?? "";
  const held = !!lease && lease.holderId === me;
  // Decks S4: Moe holds it for a change to slides; the editor shows Moe's line, and nobody checks in meanwhile.
  const moe = lease?.moe ?? null;

  // Whether I hold it, as it changes: an Office editor reopens; a lease of mine that ran out says so once.
  const was = useRef<{ held: boolean; expiresAt: string | null; acted: boolean } | null>(null);
  useEffect(() => {
    if (!data) return;
    const before = was.current;
    was.current = {
      held,
      expiresAt: held ? (lease?.expiresAt ?? null) : null,
      acted: !!before && before.held === held && before.acted,
    };
    if (!before || before.held === held) return;
    onMineChange?.();
    if (before.held && !held && !before.acted && before.expiresAt) {
      if (new Date(before.expiresAt).getTime() > Date.now()) return;
      if (kind !== "simpledoc") return;
      // The server saved what I had as a check-in version: name its number.
      void apiListSimpleDocVersions(documentId).then(
        (versions) => {
          const n = versions.find((v) => v.checkinN != null)?.checkinN;
          if (n != null) setNote(documentId, t("expired", { count: n, hours: data.lockHours }));
        },
        () => undefined
      );
    }
  }, [data, held, lease?.expiresAt, onMineChange, documentId, kind, t, setNote]);
  const markActed = () => {
    if (was.current) was.current.acted = true;
  };

  const refused = (r: { lease: { holderName: string; acquiredAt: string } | null }) =>
    setLine(
      r.lease
        ? t("holder", { name: r.lease.holderName, time: clockOf(r.lease.acquiredAt) })
        : t("people_failed")
    );

  // Moe's change: the editor above the file says so; no Check out, Check in or Release meanwhile.
  if (moe) return null;

  let body: React.ReactNode;
  if (!lease) {
    body = (
      <>
        <span className="min-w-[180px] flex-1">{line ?? t("no_one_editing")}</span>
        {ce ? (
          <Button
            type="button"
            size="xs"
            disabled={busy}
            data-testid="collab-check-out"
            onClick={async () => {
              setBusy(true);
              setLine(null);
              const r = await store.checkOut(workspaceId, documentId);
              setBusy(false);
              if (!r.ok) refused(r);
            }}
          >
            {t("check_out")}
          </Button>
        ) : null}
      </>
    );
  } else if (held) {
    body = (
      <>
        <span className="min-w-[180px] flex-1">
          <b className="font-semibold text-ink-black">
            {t("you_editing", { time: clockOf(lease.acquiredAt) })}
          </b>{" "}
          {t("releases_at", { time: clockOf(lease.expiresAt) })}
        </span>
        <Button
          type="button"
          size="xs"
          disabled={busy}
          data-testid="collab-check-in"
          onClick={() => setCheckingIn(true)}
        >
          {t("check_in")}
        </Button>
      </>
    );
  } else {
    const since = clockOf(lease.acquiredAt);
    body = (
      <>
        <Lock size={13} aria-hidden className="flex-none" />
        <span className="min-w-[180px] flex-1" data-testid="collab-holder-line">
          {ce ? (
            <>
              <b className="font-semibold text-ink-black">
                {t("holder", { name: holder, time: since })}
              </b>{" "}
              <TeamLinkedLine collab={collab} text={t("holder_ask", { name: holder })} />
            </>
          ) : (
            <b className="font-semibold text-ink-black">
              {t("editing_short", { name: holder, time: since })}
            </b>
          )}
        </span>
        {owner ? (
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={busy}
            data-testid="collab-release"
            onClick={() => setReleasing(true)}
          >
            {t("release")}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <div
      data-testid="collab-checkout"
      data-kind={kind}
      className="shrink-0 border-t border-paper-parchment"
    >
      <CanViewLine t={t} viewing={role === "view"} />
      <div
        className={cn(
          "flex flex-wrap items-center gap-2.5 px-4 py-2 text-[12.5px] text-ink-dark",
          lease ? "bg-accent-amber/15" : "bg-paper-white"
        )}
      >
        {body}
      </div>
      <Dialog open={checkingIn} onOpenChange={setCheckingIn}>
        <DialogContent
          size="sm"
          className="top-1/2 max-w-[420px]"
          data-testid="collab-checkin-dialog"
        >
          <DialogHeader className="mb-3">
            <DialogTitle className="text-[15px] font-semibold">
              {t("checkin_title", { name: docTitle })}
            </DialogTitle>
            <DialogDescription>{t("checkin_body")}</DialogDescription>
          </DialogHeader>
          <label htmlFor="collab-checkin-what" className="text-[12px] font-medium text-ink-medium">
            {t("checkin_what")}
          </label>
          <input
            id="collab-checkin-what"
            value={what}
            onChange={(e) => setWhat(e.target.value)}
            placeholder={t("checkin_placeholder")}
            className="mt-1.5 h-8 w-full rounded-md border border-paper-parchment bg-paper-white px-2.5 text-[13px] text-ink-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/40"
          />
          <DialogFooter className="mt-4">
            <Button type="button" variant="ghost" onClick={() => setCheckingIn(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={busy}
              data-testid="collab-checkin-confirm"
              onClick={async () => {
                setBusy(true);
                markActed();
                // Words still waiting on their pause are saved first: the check-in's version holds them.
                await runBeforeCheckIn(documentId);
                const r = await store.checkIn(workspaceId, documentId, what);
                setBusy(false);
                setWhat("");
                setCheckingIn(false);
                if (!r.ok) refused(r);
                else if (r.version != null) setLine(t("checked_in", { count: r.version }));
              }}
            >
              {t("check_in")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={releasing}
        title={t("release_title", { name: holder })}
        description={t("release_body", { name: holder })}
        confirmLabel={t("release")}
        destructive={false}
        testId="collab-release-confirm"
        onCancel={() => setReleasing(false)}
        onConfirm={async () => {
          setReleasing(false);
          setBusy(true);
          const name = holder;
          const r = await store.release(workspaceId, documentId);
          setBusy(false);
          if (!r.ok) setLine(t("people_failed"));
          else if (r.version != null) setLine(t("released", { name, count: r.version }));
        }}
      />
    </div>
  );
}
