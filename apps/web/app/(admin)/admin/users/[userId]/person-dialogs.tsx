"use client";

/**
 * The person page's two dialogs that take input (A3, 28 Oct). Our own dialogs on the shared Radix shell, like
 * ConfirmDialog and PromptDialog: Escape, an overlay click and Cancel all mean "don't do it".
 *
 *   AddBalanceDialog — dollars (10¢ steps, as the balance is kept) and a required reason.
 *   EraseDialog      — the action stays off until the person's email is typed exactly.
 */

import { useEffect, useState, type ReactNode } from "react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@simplesurface/ui";

const FIELD =
  "mt-1 w-full rounded border border-paper-parchment bg-paper-cream px-3 py-2 text-sm text-ink-dark placeholder:text-ink-light focus:border-accent-amber focus:outline-none";
const LABEL = "text-[11px] font-semibold uppercase tracking-wide text-ink-light";

/** The dollars typed, or null unless it is over zero, at most $10,000 and a whole number of 10¢ steps. */
export function parseAmountUsd(text: string): number | null {
  const t = text.trim().replace(/^\$/, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const usd = Number(t);
  const tenths = usd * 10;
  if (!(usd > 0) || usd > 10_000 || Math.abs(tenths - Math.round(tenths)) > 1e-6) return null;
  return usd;
}

const MIN_REASON = 3;

function Shell({
  open,
  title,
  description,
  testId,
  onCancel,
  children,
}: {
  open: boolean;
  title: string;
  description: string;
  testId: string;
  onCancel: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent
        size="sm"
        className="max-w-[440px] top-1/2 max-h-[calc(100vh-4rem)] overflow-y-auto"
        data-testid={testId}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function AddBalanceDialog({
  open,
  email,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  open: boolean;
  email: string;
  busy: boolean;
  error: string | null;
  onSubmit: (amountUsd: number, reason: string) => void;
  onCancel: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (open) {
      setAmount("");
      setReason("");
    }
  }, [open]);

  const usd = parseAmountUsd(amount);
  const why = reason.trim();
  const ready = usd !== null && why.length >= MIN_REASON && !busy;

  return (
    <Shell
      open={open}
      title="Add to balance"
      description={`Adds dollars to ${email}'s balance. Refunds are done in the Razorpay dashboard, not here.`}
      testId="add-balance-dialog"
      onCancel={onCancel}
    >
      <label className="block">
        <span className={LABEL}>Amount in dollars</span>
        <input
          type="text"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="5.00"
          data-testid="add-balance-amount"
          className={FIELD}
        />
      </label>
      {amount.trim() && usd === null ? (
        <p className="text-xs text-red-700" data-testid="add-balance-amount-hint">
          Up to $10,000, in steps of 10¢.
        </p>
      ) : null}
      <label className="block">
        <span className={LABEL}>Reason (shows in the ledger)</span>
        <input
          type="text"
          value={reason}
          maxLength={300}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Chat failed on 28 Oct"
          data-testid="add-balance-reason"
          className={FIELD}
        />
      </label>
      {error ? (
        <p className="text-sm text-red-700" data-testid="add-balance-error">
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="ghost" size="md" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="primary"
          size="md"
          disabled={!ready}
          onClick={() => usd !== null && onSubmit(usd, why)}
          data-testid="add-balance-submit"
        >
          {busy ? "Adding…" : usd !== null ? `Add $${usd.toFixed(2)}` : "Add"}
        </Button>
      </DialogFooter>
    </Shell>
  );
}

export function EraseDialog({
  open,
  email,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  email: string;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState("");
  useEffect(() => {
    if (open) setTyped("");
  }, [open]);
  const matches = typed === email;

  return (
    <Shell
      open={open}
      title="Erase account"
      description="Deletes the workspaces only they use, with their reports, chats and files; a shared workspace passes to another member. Their sign-in is removed. Payments and the audit log are kept without their name. This can't be undone."
      testId="erase-dialog"
      onCancel={onCancel}
    >
      <label className="block">
        <span className={LABEL}>Type {email} to confirm</span>
        <input
          type="text"
          value={typed}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setTyped(e.target.value)}
          data-testid="erase-email"
          className={FIELD}
        />
      </label>
      {error ? (
        <p className="text-sm text-red-700" data-testid="erase-error">
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="ghost" size="md" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="danger"
          size="md"
          disabled={!matches || busy}
          onClick={onConfirm}
          data-testid="erase-submit"
        >
          {busy ? "Erasing…" : "Erase account"}
        </Button>
      </DialogFooter>
    </Shell>
  );
}
