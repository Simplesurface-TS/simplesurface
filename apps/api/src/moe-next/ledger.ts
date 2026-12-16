/**
 * The turn's ledger (H1): every action Moe's tools took this turn, with its outcome (shared moe/ledger.ts). The chat
 * shell makes one per turn and hands it to each run of the turn (the first, a fallback, the correction), so they share
 * it; run.ts appends to it at one place, the tool round, stamping the run's pass. In memory only: H2 stores it.
 */
import type { LedgerDraft, LedgerEntry, LedgerPass } from "@simplesurface/shared";

/** What the analyst's page said of a pending canvas action, once it reported (H4). */
export type LedgerSettle = Pick<LedgerEntry, "outcome" | "landed"> & Pick<LedgerEntry, "reason">;

export type TurnLedger = {
  /** Every entry, in the order the calls were issued. */
  readonly entries: readonly LedgerEntry[];
  /** Adds a tool's entry, numbered and stamped with the run's pass. */
  append(draft: LedgerDraft, pass: LedgerPass): LedgerEntry;
  /**
   * H4: a pending entry, once the page reported it (done or skipped). Only a pending entry changes: a report never
   * turns a refused or failed action into a done one. Returns the entry as it now reads, or null when nothing changed.
   */
  settle(seq: number, to: LedgerSettle): LedgerEntry | null;
};

/** `onChange` (H5): called after every append and settle, so the chat's receipt can follow the ledger live. */
export function newTurnLedger(opts: { onChange?: () => void } = {}): TurnLedger {
  const entries: LedgerEntry[] = [];
  return {
    entries,
    append(draft, pass) {
      const entry: LedgerEntry = { ...draft, seq: entries.length + 1, pass };
      entries.push(entry);
      opts.onChange?.();
      return entry;
    },
    settle(seq, to) {
      const at = entries.findIndex((e) => e.seq === seq);
      const e = entries[at];
      if (!e || e.outcome !== "pending" || to.outcome === "pending") return null;
      const next: LedgerEntry = {
        ...e,
        outcome: to.outcome,
        landed: to.landed,
        ...(to.reason ? { reason: to.reason } : {}),
      };
      entries[at] = next;
      opts.onChange?.();
      return next;
    },
  };
}
