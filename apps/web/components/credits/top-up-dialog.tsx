"use client";

/**
 * TopUpButton + TopUpDialog — adding funds to the balance (RazorPay). On screen every amount is US dollars (decision
 * 7 Oct; money M3: no ₹ anywhere on our pages): what a pack adds, and its price for a dollar payer. A rupee payer's
 * order is still priced in rupees on the server; they see what each pack adds, no price figure, and one line
 * (`inr_checkout`, copy:money.LINES): the rupee amount shows only in Razorpay's own checkout.
 * The words on screen are "Add funds": pay as you go has no plans, no trial and no "credits" to buy.
 *
 * Pay as you go: a sidebar affordance that opens a small modal listing the
 * published top-up packs (no plans on screen; existing subscriptions are
 * managed from Settings → Billing). There is no currency switch (Joshua,
 * 23 Oct): the server says which currency this payer pays in (GET
 * /payments/topup/packs `currency`), INR only when their billing is Indian, or
 * after a USD payment declined on an Indian-issued card (the server reads the
 * decline from RazorPay: POST /payments/topup/declined), when the order
 * switches to rupees with one line saying why. Buying a pack:
 *   1. POST /payments/topup/order   → RazorPay order + publishable key
 *   2. open RazorPay Standard Checkout (hosted modal)
 *   3. POST /payments/topup/confirm → verify signature + settle credits
 *
 * The key secret never touches this code; the publishable key id comes
 * from the order response. On success we toast + broadcast a
 * `credits:refresh` event so the sidebar CreditChip re-reads the
 * balance. Modal dismiss is silent; payment failure toasts.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { CreditCard, Loader2, X } from "lucide-react";
import { Button, toast } from "@simplesurface/ui";
import {
  checkDeclinedPayment,
  confirmTopup,
  createTopupOrder,
  fetchTopupPacks,
  type Currency,
  type TopupPackId,
  type TopupPacksResponse,
  type TopupScope,
} from "@/lib/payments-api";
import { ORG_TOPUP_TITLE } from "@/lib/org-billing-copy";
import {
  CheckoutDismissedError,
  CheckoutFailedError,
  openRazorpayCheckout,
} from "@/lib/razorpay-checkout";
import { broadcastCreditsRefresh, CREDITS_REFRESH_EVENT } from "@/lib/credits-events";
import { formatBalanceUsd, formatDollars } from "@/lib/money-format";
import { NO_REFUND_LINE, NoRefundNote } from "./no-refund-note";
import { MONEY_LINES_DEFAULT, type MoneyLines } from "@simplesurface/shared";

// Re-exported for any existing importer that referenced it here; the
// canonical definition now lives in `@/lib/credits-events` so non-
// component modules (e.g. lib/moe-run.ts) can import it without dragging
// this dialog's React/Razorpay imports along.
export { CREDITS_REFRESH_EVENT };

/** The no-refund line (shared with the Studio unlock); re-exported for existing importers. */
export const TOPUP_NO_REFUND_LINE = NO_REFUND_LINE;

const PACK_ORDER: TopupPackId[] = ["small", "medium", "large"];

/** A dollar pack's price from its minor units: 1500 → "$15", 1250 → "$12.50". Rupee prices are never shown here. */
function formatPrice(minor: number): string {
  const major = minor / 100;
  return `$${major.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(major) ? 0 : 2, maximumFractionDigits: 2 })}`;
}

/** The balance a confirmed payment reports, in dollars ("—" when it did not say). */
function balanceText(balanceUsd: number | null | undefined): string {
  return typeof balanceUsd === "number" ? formatDollars(balanceUsd) : "—";
}

/** Said once a USD payment was declined on an Indian card: the packs below are now in rupees. */
export const INR_AFTER_DECLINE_LINE = "Your card can't pay in dollars. Pay in rupees instead.";

/** "your balance" or "your company's balance": whose balance the dialog adds to. */
function balanceNoun(scope: TopupScope): string {
  return scope === "org" ? "your company's balance" : "your balance";
}

/** The API's refusals for a company top-up, in words (never the raw key). */
function orderErrorText(msg: string, scope: TopupScope): string {
  if (scope === "org") {
    // TODO(copy): Joshua's wording.
    if (msg === "admin_required") return "Only your company's admin can add funds to its balance.";
    if (msg === "no_organization" || msg === "no_credit_account")
      return "Your company's balance can't take funds here. Please contact support.";
  }
  if (msg === "inr_not_offered" || msg === "razorpay_payment_fetch_failed")
    return "the rupee price couldn't be checked for this card. Please try again.";
  return msg;
}

export function TopUpDialog({
  onClose,
  scope = "user",
}: {
  onClose: () => void;
  /** Whose balance the funds go to (launch A-N5): the caller's own, or their company's (admins only). */
  scope?: TopupScope;
}) {
  const [packs, setPacks] = useState<TopupPacksResponse["packs"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyPack, setBusyPack] = useState<TopupPackId | null>(null);
  // The currency the server says this payer pays in (USD unless their billing is Indian); it prices the packs.
  const [currency, setCurrency] = useState<Currency>("USD");
  // A USD payment declined on an Indian card (the server checked it): the rupee order names it.
  const [declinedPaymentId, setDeclinedPaymentId] = useState<string | null>(null);
  const [lines, setLines] = useState<MoneyLines>(MONEY_LINES_DEFAULT);

  useEffect(() => {
    let cancelled = false;
    fetchTopupPacks()
      .then((res) => {
        if (cancelled) return;
        setPacks(res.packs);
        setCurrency(res.currency === "INR" ? "INR" : "USD");
        if (res.lines) setLines(res.lines);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Couldn't load packs");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Focus (local walk, 22 Oct): it moves into the dialog as it opens, Tab stays inside it, and on close (Escape,
  // Close, the backdrop or a finished payment) it goes back to whatever opened it.
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    return () => {
      if (opener && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !dialogRef.current) return;
      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (focusables.length === 0) {
        e.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      const inside = active instanceof Node && dialogRef.current.contains(active);
      if (e.shiftKey && (!inside || active === first || active === dialogRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || active === last)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onTab, true);
    return () => document.removeEventListener("keydown", onTab, true);
  }, []);

  useEffect(() => {
    // Escape closes this dialog and nothing behind it (the Moe panel must not also close or stop a run).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (busyPack === null) onClose();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose, busyPack]);

  const buy = useCallback(
    async (pack: TopupPackId) => {
      setBusyPack(pack);
      try {
        const order = declinedPaymentId
          ? await createTopupOrder(pack, scope, declinedPaymentId)
          : await createTopupOrder(pack, scope);
        const success = await openRazorpayCheckout({
          keyId: order.keyId,
          orderId: order.orderId,
          amountMinor: order.amountMinor,
          currency: order.currency,
          description: `Adds ${formatBalanceUsd(order.credits)} to ${balanceNoun(scope)}`,
          // A dollar order with no decline checked yet has to leave Checkout so this dialog can
          // offer rupees (a new order). Rupee payers and a later card stay in Checkout to retry.
          closeOnFailure: order.currency === "USD" && !declinedPaymentId,
        });
        const result = await confirmTopup(success);
        if (result.status === "granted") {
          toast(
            `${formatBalanceUsd(result.creditsAdded)} added. New balance: ${balanceText(result.balanceUsd)}.`
          );
        } else {
          // already_settled → the webhook beat us to it; the funds are in.
          toast(`Payment confirmed. Balance: ${balanceText(result.balanceUsd)}.`);
        }
        broadcastCreditsRefresh();
        onClose();
      } catch (err) {
        if (err instanceof CheckoutDismissedError) {
          // User closed the modal — no-op, stay on the dialog.
          return;
        }
        // A dollar payment declined: an Indian-issued card often can't pay in dollars. The server reads the decline
        // from RazorPay; when it was an Indian card, the packs switch to rupees instead of a dead end.
        if (
          err instanceof CheckoutFailedError &&
          err.paymentId &&
          currency === "USD" &&
          !declinedPaymentId
        ) {
          const failedId = err.paymentId;
          const offered = await checkDeclinedPayment(failedId).catch(() => ({ inr: false }));
          if (offered.inr) {
            setDeclinedPaymentId(failedId);
            setCurrency("INR");
            return;
          }
        }
        const msg = err instanceof Error ? err.message : "unknown";
        toast(`Couldn't add funds — ${orderErrorText(msg, scope)}`);
      } finally {
        setBusyPack(null);
      }
    },
    [onClose, scope, currency, declinedPaymentId]
  );

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events
    <div
      data-testid="topup-backdrop"
      onClick={() => {
        if (busyPack === null) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(20, 20, 20, 0.45)",
        zIndex: 9999,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events */}
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="topup-title"
        data-testid="topup-dialog"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 420,
          maxWidth: "92vw",
          background: "var(--color-paper-cream)",
          border: "1px solid var(--color-block-border)",
          borderRadius: 6,
          boxShadow: "var(--shadow-elevation-3, 0 8px 24px rgba(0,0,0,0.18))",
          padding: 20,
          fontFamily: '"Inter", sans-serif',
          color: "var(--color-ink-dark)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
          <CreditCard size={18} style={{ color: "var(--color-ink-medium)" }} />
          <h2 id="topup-title" style={{ margin: 0, fontSize: 15, fontWeight: 600, flex: 1 }}>
            {scope === "org" ? ORG_TOPUP_TITLE : "Add funds"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            disabled={busyPack !== null}
            style={{
              background: "transparent",
              border: "none",
              cursor: busyPack !== null ? "wait" : "pointer",
              color: "var(--color-ink-light)",
              padding: 2,
            }}
          >
            <X size={16} />
          </button>
        </div>
        <p
          style={{
            margin: "0 0 16px",
            fontSize: 12,
            color: "var(--color-ink-medium)",
            lineHeight: 1.5,
          }}
        >
          {scope === "org" ? "Your company's balance" : "Your balance"} never expires. Payments are
          charged securely via Razorpay; we never see your card details.
        </p>
        <NoRefundNote testId="topup-no-refund" margin="-8px 0 16px" />
        {declinedPaymentId && (
          <p
            data-testid="topup-inr-line"
            role="status"
            style={{ margin: "0 0 12px", fontSize: 12, fontWeight: 600, lineHeight: 1.5 }}
          >
            {INR_AFTER_DECLINE_LINE}
          </p>
        )}
        {currency === "INR" && (
          <p
            data-testid="topup-inr-checkout"
            style={{ margin: "0 0 12px", fontSize: 12, lineHeight: 1.5 }}
          >
            {lines.inr_checkout}
          </p>
        )}

        {error ? (
          <div style={{ fontSize: 12, color: "var(--color-semantic-error, #b04040)" }}>
            Couldn&apos;t load the amounts. Please try again.
          </div>
        ) : !packs ? (
          <div
            style={{
              fontFamily: "var(--font-italic)",
              fontStyle: "italic",
              fontSize: 12,
              color: "var(--color-ink-light)",
              padding: "8px 0",
            }}
          >
            Loading…
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {PACK_ORDER.map((id) => {
              const pack = packs[id];
              if (!pack) return null;
              const busy = busyPack === id;
              const disabled = busyPack !== null;
              return (
                <button
                  key={id}
                  type="button"
                  data-testid="topup-pack"
                  data-pack={id}
                  onClick={() => void buy(id)}
                  disabled={disabled}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    width: "100%",
                    padding: "12px 14px",
                    background: "var(--color-paper-white)",
                    border: "1px solid var(--color-block-border)",
                    borderRadius: 5,
                    cursor: disabled ? (busy ? "wait" : "not-allowed") : "pointer",
                    textAlign: "left",
                    opacity: disabled && !busy ? 0.6 : 1,
                  }}
                >
                  <div style={{ flex: 1 }}>
                    {/* Dollar amounts only: no pack names (they read like plans, which we never show). */}
                    <div style={{ fontSize: 13, fontWeight: 600 }}>
                      Adds {formatBalanceUsd(pack.credits)} to {balanceNoun(scope)}
                    </div>
                  </div>
                  <div
                    style={{
                      fontFamily: '"JetBrains Mono", monospace',
                      fontSize: 13,
                      fontWeight: 600,
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    {busy && <Loader2 size={12} style={{ animation: "spin 1s linear infinite" }} />}
                    {currency === "USD" ? formatPrice(pack.amountMinor.USD) : null}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function TopUpButton({
  collapsed = false,
  scope = "user",
}: {
  collapsed?: boolean;
  /** Whose balance the button adds to: an org admin's sidebar adds to the company's shared balance. */
  scope?: TopupScope;
}) {
  const [open, setOpen] = useState(false);
  const label =
    scope === "org" ? "Add funds to your company's balance" : "Add funds to your balance";
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="xs"
        onClick={() => setOpen(true)}
        data-testid="topup-open"
        title={label}
        aria-label={label}
        className={collapsed ? "w-6 px-0" : "flex-shrink-0 gap-1"}
      >
        <CreditCard size={12} />
        {!collapsed && <span>Add funds</span>}
      </Button>
      {open && <TopUpDialog scope={scope} onClose={() => setOpen(false)} />}
    </>
  );
}
