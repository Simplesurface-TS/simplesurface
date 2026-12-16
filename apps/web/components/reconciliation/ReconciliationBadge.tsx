"use client";

/**
 * ReconciliationBadge — Sprint 16 §3.12 (collapsed state).
 *
 * After an analyst resolves a disagreement, the full
 * ReconciliationCard collapses into this small badge so the canvas
 * surface stays readable. Clicking the badge re-opens the card
 * (parent toggles `expanded` state).
 *
 * Renders nothing when the parent says it's not relevant — the
 * badge only exists when a reconciliation has occurred OR is
 * pending. The card itself owns the "should I show" logic.
 */

interface ReconciliationBadgeProps {
  /**
   * Number of disagreement options the analyst is choosing among.
   * Always ≥ 2 by construction (no disagreement otherwise).
   */
  optionCount: number;
  /**
   * "resolved" — analyst already picked; show as muted with a
   * subtle indicator.
   * "pending" — disagreement detected but not yet acted on; show
   * with the amber attention color.
   */
  state: "resolved" | "pending";
  /** Click handler — typically toggles `expanded` on the parent card. */
  onClick: () => void;
}

const STATE_LABEL: Record<ReconciliationBadgeProps["state"], string> = {
  pending: "Disagreement detected — click to resolve",
  resolved: "Reconciliation recorded — click to view or amend",
};

const STATE_CLASS: Record<ReconciliationBadgeProps["state"], string> = {
  pending:
    "text-accent-amber-dark bg-accent-amber/15 border-accent-amber/30 hover:bg-accent-amber/30",
  resolved:
    "text-ink-medium bg-paper-parchment/40 border-paper-parchment hover:bg-paper-parchment/80",
};

export function ReconciliationBadge({ optionCount, state, onClick }: ReconciliationBadgeProps) {
  const label = STATE_LABEL[state];
  const dot = state === "pending" ? "●" : "○";

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      data-testid="reconciliation-badge"
      data-state={state}
      data-option-count={optionCount}
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-medium border cursor-pointer transition-colors ${STATE_CLASS[state]}`}
    >
      <span aria-hidden="true">{dot}</span>
      <span>
        {state === "pending" ? "Disagreement" : "Reconciled"} · {optionCount} sources
      </span>
    </button>
  );
}
