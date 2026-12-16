/**
 * The no-refund line, shown before EVERY payment (launch blocker 3;
 * decision 7 Oct 2026: a balance is never refunded, and the rule is shown
 * before paying). Used by the Add funds dialog and the Studio unlock
 * (review M3). Matches §4 of the Terms (apps/web/lib/legal/terms.ts).
 */

/** Matches Terms §4: no refunds, except where the law requires one. */
export const NO_REFUND_LINE =
  "Payments are not refundable, including if you close your account, except where the law requires a refund.";

export function NoRefundNote({ testId, margin }: { testId: string; margin?: string }) {
  return (
    <p
      data-testid={testId}
      style={{
        margin: margin ?? "0 0 12px",
        fontSize: 12,
        color: "var(--color-ink-dark)",
        lineHeight: 1.5,
      }}
    >
      {NO_REFUND_LINE}{" "}
      <a
        href="/legal/terms"
        target="_blank"
        rel="noreferrer"
        style={{ color: "inherit", textDecoration: "underline" }}
      >
        Terms
      </a>
    </p>
  );
}
