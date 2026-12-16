"use client";

/**
 * ReconciliationCard — Sprint 16 §3.12 (per prompt §6.4).
 *
 * Pinned to a parent artifact (canvas block) when two or more facts
 * for the same (entity, predicate) coexist as active. The analyst
 * picks one of:
 *
 *   [Use option A]  — accept fact A's claim verbatim, supersede the rest
 *   [Use option B]  — same with fact B
 *   [Average]       — frontend computes the mean; record as a new fact
 *   [Override]      — analyst-typed value with rationale; record as new fact
 *
 * On resolve: posts to /workspaces/:wsid/facts/:factId/reconcile.
 * Server records a new fact with `supersedes_fact_id = factId` and
 * `created_by = 'user:<email>'`. Card collapses to a
 * ReconciliationBadge; clicking the badge re-opens the card.
 *
 * ## Out-of-scope: canvas zundo collision (per diagnostic §2.7)
 *
 * **A reconciliation IS NOT undoable via Cmd+Z.** zundo handles
 * canvas-block-level state only — block creation, deletion,
 * position, content edits within blocks. Fact-store mutations
 * (the supersession chain) live OUTSIDE the canvas state graph;
 * undoing a Cmd+Z keypress would un-create a block but leave the
 * fact-supersession edge in place, producing a state where the
 * card "comes back" but the underlying fact has already been
 * superseded.
 *
 * The analyst path to amend a reconciliation is: re-open the
 * reconciliation card (click its badge) and resolve again. That
 * creates ANOTHER supersession edge — the chain captures the
 * amendment cleanly + the audit trail shows both decisions.
 *
 * If a future analyst needs a "rollback" UX, the supersession-chain
 * reader (Sprint 17 audit-trail UI) gives them the prior fact's
 * value to re-enter via Override. We don't add an "undo
 * reconciliation" button on the card — it would suggest reversibility
 * the bi-temporal model intentionally doesn't offer.
 */

import { useMemo, useState } from "react";

import { ReconciliationBadge } from "./ReconciliationBadge";
import {
  useReconciliation,
  type ReconcileBody,
  type ReconcileResponse,
} from "./hooks/useReconciliation";

export interface ReconciliationOption {
  /** UUID of the workspace_facts row this option represents. */
  factId: string;
  /** Human-readable label for the action button (e.g. "Use $14B (Reuters)"). */
  label: string;
  /** Display value for the side-by-side comparison row. */
  displayValue: string;
  /** Confidence tier the option carries. */
  confidence: "high" | "med" | "low" | "unknown";
  /** Title of the source backing this option (for the side-by-side card). */
  sourceTitle: string;
  /** UUID of the workspace_sources row backing the claim. */
  sourceId: string;
  /**
   * Raw claim payload — sent verbatim to the server when this option is
   * selected. Shape varies by predicate.
   */
  claim: unknown;
}

interface ReconciliationCardProps {
  workspaceId: string;
  /**
   * The "anchor" fact — the URL-path fact for the POST. Typically
   * the first option in `options`. The new fact records
   * `supersedes_fact_id = anchorFactId`.
   */
  anchorFactId: string;
  /**
   * Two or more conflicting options. The card refuses to render with
   * fewer than 2 (no disagreement → no card needed); the parent surface
   * decides when to mount.
   */
  options: ReconciliationOption[];
  /**
   * Optional handler for the [Average] action — the parent supplies
   * a function that computes a frontend-side mean (the predicate
   * shape is parent-side knowledge; the card stays generic). Omit to
   * hide the [Average] button (e.g. for qualitative predicates).
   */
  onComputeAverage?: (options: ReconciliationOption[]) => {
    claim: unknown;
    confidence: "high" | "med" | "low" | "unknown";
  };
  /**
   * Called after the server records the new fact. Parent typically
   * refreshes the artifact card showing the resolved value.
   */
  onResolved?: (newFact: ReconcileResponse) => void;
}

export function ReconciliationCard({
  workspaceId,
  anchorFactId,
  options,
  onComputeAverage,
  onResolved,
}: ReconciliationCardProps) {
  const [expanded, setExpanded] = useState(true);
  const [overrideClaim, setOverrideClaim] = useState("");
  const [overrideNote, setOverrideNote] = useState("");
  const { reconcile, loading, error, data } = useReconciliation(workspaceId, anchorFactId);

  const valueDelta = useMemo(() => describeDelta(options), [options]);

  // Card refuses to render the action surface for under-2 options
  if (options.length < 2) return null;

  // Submit handlers swallow rejections — the hook already sets
  // `error` state on failure, which the card renders via the error
  // path. Letting the throw propagate would surface as an unhandled
  // rejection on the React event boundary (console noise + flake on
  // strict-mode unhandled-rejection guards in tests).
  const submitOption = async (opt: ReconciliationOption) => {
    const body: ReconcileBody = {
      claim: opt.claim,
      confidence: opt.confidence,
      sourceId: opt.sourceId,
    };
    try {
      const newFact = await reconcile(body);
      onResolved?.(newFact);
      setExpanded(false);
    } catch {
      // hook's error state already set; card stays expanded for retry
    }
  };

  const submitAverage = async () => {
    if (!onComputeAverage) return;
    const avg = onComputeAverage(options);
    try {
      const newFact = await reconcile({
        claim: avg.claim,
        confidence: avg.confidence,
        sourceId: null,
        note: "Average of conflicting options",
      });
      onResolved?.(newFact);
      setExpanded(false);
    } catch {
      // see comment on submitOption
    }
  };

  const submitOverride = async () => {
    if (!overrideClaim.trim()) return;
    let parsedClaim: unknown;
    try {
      // Parse as JSON first (lets analysts type structured claims).
      // Fall back to raw string if it's not JSON — the predicate's
      // Zod schema enforces shape server-side, so a wrong type returns
      // 400 with the validation issue text.
      parsedClaim = JSON.parse(overrideClaim);
    } catch {
      parsedClaim = overrideClaim;
    }
    const body: ReconcileBody = {
      claim: parsedClaim,
      confidence: "low",
      sourceId: null,
      note: overrideNote.trim() || undefined,
    };
    try {
      const newFact = await reconcile(body);
      onResolved?.(newFact);
      setExpanded(false);
    } catch {
      // see comment on submitOption
    }
  };

  if (!expanded && data) {
    return (
      <ReconciliationBadge
        optionCount={options.length}
        state="resolved"
        onClick={() => setExpanded(true)}
      />
    );
  }

  return (
    <div
      role="region"
      aria-label="Reconciliation card"
      data-testid="reconciliation-card"
      className="flex flex-col gap-3 p-3 rounded-md border border-accent-amber/40 bg-accent-amber/5"
    >
      <header className="flex items-center justify-between">
        <h3
          data-testid="reconciliation-card-header"
          className="text-sm font-semibold text-accent-amber-dark"
        >
          Disagreement detected
        </h3>
        {data && (
          <button
            type="button"
            onClick={() => setExpanded(false)}
            aria-label="Collapse to badge"
            data-testid="reconciliation-collapse"
            className="text-ink-light hover:text-ink-black px-2 py-0.5 text-xs"
          >
            Collapse
          </button>
        )}
      </header>

      <div data-testid="reconciliation-options" className="grid grid-cols-2 gap-2">
        {options.map((opt) => (
          <div
            key={opt.factId}
            data-testid="reconciliation-option"
            data-fact-id={opt.factId}
            className="flex flex-col gap-1 p-2 rounded border border-paper-parchment bg-paper-white"
          >
            <div className="text-sm font-mono">{opt.displayValue}</div>
            <div className="text-[10px] text-ink-light uppercase">{opt.confidence}</div>
            <div className="text-[11px] text-ink-medium truncate" title={opt.sourceTitle}>
              {opt.sourceTitle}
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => submitOption(opt)}
              data-testid="reconciliation-pick-option"
              data-fact-id={opt.factId}
              className="mt-1 text-xs px-2 py-1 rounded border border-paper-parchment hover:bg-paper-parchment/40 disabled:opacity-50 self-start"
            >
              {opt.label}
            </button>
          </div>
        ))}
      </div>

      {valueDelta && (
        <div data-testid="reconciliation-delta" className="text-[11px] text-ink-medium">
          Δ {valueDelta}
        </div>
      )}

      <div className="flex flex-wrap gap-2 items-end">
        {onComputeAverage && (
          <button
            type="button"
            disabled={loading}
            onClick={submitAverage}
            data-testid="reconciliation-average"
            className="text-xs px-2 py-1 rounded border border-paper-parchment hover:bg-paper-parchment/40 disabled:opacity-50"
          >
            Average
          </button>
        )}
        <div className="flex flex-col gap-1 flex-1 min-w-[180px]">
          <label className="text-[10px] uppercase text-ink-light" htmlFor="recon-override-claim">
            Override custom value
          </label>
          <input
            id="recon-override-claim"
            type="text"
            value={overrideClaim}
            onChange={(e) => setOverrideClaim(e.target.value)}
            placeholder="Enter value or JSON…"
            data-testid="reconciliation-override-claim"
            className="text-xs px-2 py-1 rounded border border-paper-parchment"
          />
          <input
            type="text"
            value={overrideNote}
            onChange={(e) => setOverrideNote(e.target.value)}
            placeholder="Why? (optional)"
            data-testid="reconciliation-override-note"
            className="text-xs px-2 py-1 rounded border border-paper-parchment"
          />
        </div>
        <button
          type="button"
          disabled={loading || !overrideClaim.trim()}
          onClick={submitOverride}
          data-testid="reconciliation-override-submit"
          className="text-xs px-2 py-1 rounded border border-accent-amber/40 hover:bg-accent-amber/10 disabled:opacity-50"
        >
          Use override
        </button>
      </div>

      {error && (
        <div data-testid="reconciliation-error" className="text-xs text-accent-red-dark">
          {error.message}
        </div>
      )}
    </div>
  );
}

/**
 * Best-effort delta description for the "Δ" status line. Tries to
 * pull a numeric `value` from each option's claim and produce a
 * percent-difference string. Returns null when the claim shape isn't
 * numeric — qualitative predicates (e.g. swot.*) skip the delta.
 */
function describeDelta(options: ReconciliationOption[]): string | null {
  const numbers = options
    .map((o) => extractNumeric(o.claim))
    .filter((n): n is number => typeof n === "number");
  if (numbers.length < 2) return null;
  const min = Math.min(...numbers);
  const max = Math.max(...numbers);
  if (min === 0) return null;
  const pct = Math.round(((max - min) / min) * 100);
  return `${pct}% spread between options`;
}

function extractNumeric(claim: unknown): number | null {
  if (typeof claim === "number") return claim;
  if (typeof claim !== "object" || claim === null) return null;
  const c = claim as Record<string, unknown>;
  if (typeof c.value === "number") return c.value;
  if (typeof c.amountUsd === "number") return c.amountUsd;
  if (
    typeof c.value === "object" &&
    c.value !== null &&
    typeof (c.value as Record<string, unknown>).amountUsd === "number"
  ) {
    return (c.value as Record<string, unknown>).amountUsd as number;
  }
  return null;
}
