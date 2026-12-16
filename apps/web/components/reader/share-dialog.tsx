"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, Loader2, X } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@simplesurface/ui";
import {
  apiCreateShare,
  apiListShares,
  apiReactivateShare,
  apiRevokeShare,
  type ShareResponse,
} from "@/lib/api";

export interface ShareDialogProps {
  documentId: string;
  onClose: () => void;
}

/**
 * Owner-side share dialog for the `/preview/[documentId]` reader (PR C).
 *
 * List / create / revoke — nothing else. `POST /documents/:id/share` is
 * a publishing action (it mints a live, publicly-readable URL), so it
 * must only ever fire from an explicit click, never as a side effect of
 * opening this dialog. On mount we only GET the existing links.
 *
 * Only `sha256(token)` is ever stored server-side (see
 * `routes/documents/shares.ts`), so a freshly-created token is returned
 * exactly once and can never be re-displayed — that's a deliberate
 * security property, not a gap to work around. The UI's job is to warn
 * the user clearly, not to add a plaintext-token column.
 *
 * UI hygiene — the shell is the shared Radix Dialog (packages/ui
 * `modal.tsx`), same as NewFolderDialog / ConfirmDeleteDialog. That
 * replaces a hand-rolled backdrop div which had no Escape handler, no
 * focus trap and no focus return, and which needed inline
 * jsx-a11y suppressions to pass lint. Behaviour is unchanged: the
 * parent still mounts this component only while it should be open, so
 * `open` is hard-coded and onOpenChange(false) forwards to onClose.
 *
 * Reader-polish brief §2.6 — expired links stay in this list (only
 * `revoked` is filtered out below; `expired` is a separate, reversible
 * state) and get a Reactivate action alongside Revoke. Reactivating
 * clears `expiredAt` only — the token hash never changes, so the
 * recipient's existing url works again without a re-send.
 *
 * S4 UI hygiene (2026-09-20) — two fixes:
 *   1. The one-time token box is keyed to the share it belongs to, so
 *      revoking that share tears the box down. It used to keep showing
 *      a dead url above "No links yet."
 *   2. Revoke's guard is an in-app Dialog, not `window.confirm` — house
 *      rule: we use our own dialogs.
 */
export function ShareDialog({ documentId, onClose }: ShareDialogProps) {
  const [shares, setShares] = useState<ShareResponse[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [reactivatingId, setReactivatingId] = useState<string | null>(null);
  /** The one-time token box. Carries the share's `id` alongside the url so
   *  the box can be torn down with the share it belongs to — showing a dead
   *  url above "No links yet." was the bug this id fixes. */
  const [justCreated, setJustCreated] = useState<{
    id: string;
    url: string;
    /** True once a list response has actually contained this share. Until
     *  then a list without it means "the read hasn't caught up", not "it's
     *  gone" — and this token can never be shown again, so we keep it. */
    seen: boolean;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  /** Share awaiting an in-app revoke confirm (null = no confirm open). */
  const [pendingRevokeId, setPendingRevokeId] = useState<string | null>(null);

  /** The share just made, from the create reply, until a list read has contained it. A list read that lags
   *  (or comes back without it) must not make the box say "No links yet." beside a link on screen. */
  const pendingShareRef = useRef<ShareResponse | null>(null);
  /** Counts list reads. Only the newest one's reply is used: an older read that answers late (the mount read,
   *  slower than the read after a create) would otherwise put back a list from before the change. */
  const loadSeqRef = useRef(0);

  const loadShares = () => {
    const seq = ++loadSeqRef.current;
    void apiListShares(documentId)
      .then((res) => {
        if (seq !== loadSeqRef.current) return;
        const live = res.shares.filter((s) => !s.revoked);
        const pending = pendingShareRef.current;
        if (pending && live.some((s) => s.id === pending.id)) pendingShareRef.current = null;
        setShares(pending && pendingShareRef.current ? [pending, ...live] : live);
        // The token box points at ONE share. Once that share has shown up
        // in a list and then disappears — revoked here or in another tab —
        // the url it shows is dead, so the box goes with it. Functional
        // update: this callback outlives the render that created the box.
        setJustCreated((cur) => {
          if (!cur) return cur;
          if (live.some((s) => s.id === cur.id)) return cur.seen ? cur : { ...cur, seen: true };
          return cur.seen ? null : cur;
        });
      })
      .catch((err) => {
        if (seq !== loadSeqRef.current) return;
        setLoadError(err instanceof Error ? err.message : "Couldn't load share links");
      });
  };

  useEffect(() => {
    loadShares();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId]);

  const handleCreate = async () => {
    setCreating(true);
    setCreateError(null);
    try {
      const { token, ...row } = await apiCreateShare(documentId);
      const share = { ...row, token };
      // List the new link at once, from the reply; the re-read below confirms it.
      pendingShareRef.current = row;
      setShares((cur) => [row, ...(cur ?? []).filter((s) => s.id !== row.id)]);
      setJustCreated({
        id: share.id,
        url: `${window.location.origin}/r/${share.token}`,
        seen: false,
      });
      setCopied(false);
      loadShares();
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      // POST /documents/:id/share's 409 (routes/documents/shares.ts's
      // checkShareable) means the document has no saved content yet.
      // We deliberately don't force-save here (see this brief's §1.4)
      // — autosave already runs, and an unawaited force-save could
      // publish content that never actually got written. Surfacing the
      // raw "document_has_no_content_yet" key isn't actionable for an
      // owner, so translate it.
      setCreateError(
        message === "document_has_no_content_yet"
          ? "Save this document before sharing it."
          : message || "Couldn't create share link"
      );
    } finally {
      setCreating(false);
    }
  };

  // Revoke is irreversible, so it asks first — via our own Dialog, not
  // window.confirm (house rule: we use our own dialogs). Radix nests the
  // confirm inside this dialog and manages focus for both layers.
  const handleRevoke = async (shareId: string) => {
    setPendingRevokeId(null);
    setRevokingId(shareId);
    try {
      await apiRevokeShare(documentId, shareId);
      if (pendingShareRef.current?.id === shareId) pendingShareRef.current = null;
      // The token box belongs to this share — clear it before the list
      // reload, so a slow/failed GET can't leave a dead url on screen.
      setJustCreated((cur) => (cur && cur.id === shareId ? null : cur));
      loadShares();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't revoke share link");
    } finally {
      setRevokingId(null);
    }
  };

  const handleReactivate = async (shareId: string) => {
    setReactivatingId(shareId);
    try {
      await apiReactivateShare(documentId, shareId);
      loadShares();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't reactivate share link");
    } finally {
      setReactivatingId(null);
    }
  };

  const handleCopy = async () => {
    if (!justCreated) return;
    await navigator.clipboard.writeText(justCreated.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        size="sm"
        aria-describedby={undefined}
        data-testid="share-dialog"
        className="max-w-[420px] p-4"
      >
        <div className="mb-3 flex items-center justify-between">
          <DialogTitle className="font-body text-[13px] font-medium text-ink-dark">
            Share this document
          </DialogTitle>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-ink-light transition-colors hover:text-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-amber/30"
          >
            <X size={16} />
          </button>
        </div>

        {justCreated && (
          <div className="mb-3 rounded-md border border-paper-parchment bg-paper-cream p-2">
            <p className="mb-1.5 text-[11px] font-medium text-semantic-error">
              Copy this now — you won&apos;t be able to see it again.
            </p>
            <div className="flex items-center gap-2">
              <span
                data-testid="share-dialog-url"
                className="min-w-0 flex-1 truncate text-[12px] text-ink-dark"
              >
                {justCreated.url}
              </span>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={handleCopy}
                data-testid="share-dialog-copy"
                className="flex-shrink-0 gap-1.5 px-3"
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
                <span>{copied ? "Copied" : "Copy link"}</span>
              </Button>
            </div>
          </div>
        )}

        {shares === null && !loadError && (
          <div className="flex items-center gap-2 py-4 text-[12px] text-ink-medium">
            <Loader2 size={14} className="animate-spin" />
            Loading…
          </div>
        )}

        {loadError && <p className="py-2 text-[12px] text-semantic-error">{loadError}</p>}

        {shares !== null && shares.length === 0 && (
          <p className="mb-2 text-[12px] text-ink-light">No links yet.</p>
        )}

        {shares !== null && shares.length > 0 && (
          <ul className="mb-3 flex flex-col gap-1.5" data-testid="share-dialog-list">
            {shares.map((share) => (
              <li
                key={share.id}
                data-testid="share-dialog-row"
                data-expired={share.expired ? "1" : "0"}
                className="flex items-center justify-between gap-2 rounded-md border border-paper-parchment bg-paper-cream px-2 py-1.5 text-[12px]"
              >
                <span className="text-ink-dark">
                  {new Date(share.createdAt).toLocaleDateString()}
                  <span className="ml-1.5 text-ink-light">
                    · {share.viewCount} view{share.viewCount === 1 ? "" : "s"}
                  </span>
                  {share.expired && (
                    <span
                      data-testid="share-dialog-expired-badge"
                      className="ml-1.5 text-semantic-error"
                    >
                      · Expired
                    </span>
                  )}
                </span>
                <div className="flex flex-shrink-0 items-center gap-2">
                  {share.expired && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      onClick={() => handleReactivate(share.id)}
                      disabled={reactivatingId === share.id}
                      data-testid="share-dialog-reactivate"
                    >
                      {reactivatingId === share.id ? "Reactivating…" : "Reactivate"}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="danger"
                    size="xs"
                    onClick={() => setPendingRevokeId(share.id)}
                    disabled={revokingId === share.id}
                    data-testid="share-dialog-revoke"
                  >
                    {revokingId === share.id ? "Revoking…" : "Revoke"}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {createError && <p className="mb-2 text-[12px] text-semantic-error">{createError}</p>}

        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={handleCreate}
          disabled={creating}
          data-testid="share-dialog-create"
          className="w-full"
        >
          {creating ? "Creating…" : "Create link"}
        </Button>
      </DialogContent>

      {/* Revoke confirm. Nested inside the share Dialog (Radix owns the
          focus stack for both layers, and returns focus to the Revoke
          button on cancel). Mounted only while a share is pending so
          there is never a stale target id behind it. Shape follows
          components/canvas/confirm-delete-dialog.tsx — that component's
          props are count-of-blocks specific, so the copy lives here. */}
      {pendingRevokeId !== null && (
        <Dialog
          open
          onOpenChange={(next) => {
            // Escape / overlay click / Cancel all mean "don't revoke".
            if (!next) setPendingRevokeId(null);
          }}
        >
          <DialogContent
            size="sm"
            className="max-w-[440px]"
            data-testid="share-dialog-revoke-confirm"
          >
            <DialogHeader>
              <DialogTitle>Revoke this link?</DialogTitle>
              <DialogDescription>
                Anyone using it will immediately lose access. This cannot be undone.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              {/* Radix auto-focuses the first focusable element — Cancel —
                  which is the safe default for a destructive confirm. */}
              <Button
                type="button"
                variant="ghost"
                size="md"
                onClick={() => setPendingRevokeId(null)}
                data-testid="share-dialog-revoke-cancel"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                size="md"
                onClick={() => void handleRevoke(pendingRevokeId)}
                data-testid="share-dialog-revoke-confirm-button"
              >
                Revoke
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Dialog>
  );
}
