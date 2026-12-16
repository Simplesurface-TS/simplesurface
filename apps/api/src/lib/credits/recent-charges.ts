/**
 * Billing's Recent charges (money M3): each ledger row as the analyst reads it. Every charge shows somewhere: a chat
 * turn, a filing, a file or workflow job on its own line, and the background ones (suggested next questions, canvas
 * summaries) here. The amount is the row's own: a charge reads what it cost (`metadata.customerCostUsd`, so a 3¢
 * answer the ledger carried below a whole credit still reads 3¢), anything else its credits at the credit's value.
 */
import { askKind } from "./asks.js";
import type { RecentCharge, RecentChargeKind } from "@simplesurface/shared";

export interface LedgerRowForRecent {
  kind: string;
  credits: number;
  action: string | null;
  description: string | null;
  metadata: unknown;
  createdAt: Date;
  spentByUserId: string | null;
  spentByName: string | null;
}

const finite = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};

/** A charge written before asks were named: what it was, from the ledger row's own action. */
function kindOfAction(action: string | null, description: string | null): RecentChargeKind {
  if (action === "make_file") return "file";
  if (action === "workflow") return "workflow";
  if (action === "block_summarize") return "summaries";
  if (action === "moe_chat") {
    if (description === "Suggestions") return "suggestions";
    if (description?.startsWith("Moe filing")) return "filing";
    return "answer";
  }
  return "other";
}

const usd6 = (v: number): number => Math.round(v * 1_000_000) / 1_000_000;

/** The ledger's action on both rows of the one-balance move (lib/backfill/solo-company-pools.ts). */
const POOL_MOVE = "solo_pool_merge";

const sideOf = (row: LedgerRowForRecent): unknown =>
  (row.metadata as { side?: unknown } | null)?.side;

/** The row that brought the old company balance into this one (the move's "to" half). */
function isPoolMove(row: LedgerRowForRecent): boolean {
  return row.kind === "adjustment" && row.action === POOL_MOVE && sideOf(row) === "to";
}

/**
 * A half of the move that is not money the analyst gained or spent: the old pool's "from" row (shown only where the
 * pool's own history is), and the "carry" row, where the two carried fractions made a whole credit and the ledger took
 * it (the moved row's amount already counts that fraction as spent).
 */
function isMoveBookkeeping(row: LedgerRowForRecent): boolean {
  return row.action === POOL_MOVE && row.kind === "adjustment" && sideOf(row) !== "to";
}

/** The one ask a debit row settled, or null (none named, as before asks were named, or several in one settlement). */
function soleAskOf(row: LedgerRowForRecent): string | null {
  if (row.kind !== "debit") return null;
  const asks = (row.metadata as { asks?: unknown } | null)?.asks;
  return Array.isArray(asks) && asks.length === 1 && typeof asks[0] === "string" ? asks[0] : null;
}

export function recentChargeOf(
  row: LedgerRowForRecent,
  o: { creditValueUsd: number; callerId: string }
): RecentCharge {
  const meta = (row.metadata ?? {}) as { asks?: unknown; customerCostUsd?: unknown };
  const byCredits = usd6(row.credits * o.creditValueUsd);
  let what: RecentChargeKind;
  let usd: number;
  if (row.kind === "debit") {
    const ask = Array.isArray(meta.asks) && typeof meta.asks[0] === "string" ? meta.asks[0] : null;
    what = askKind(ask) ?? kindOfAction(row.action, row.description);
    const cost = finite(meta.customerCostUsd);
    usd = cost !== null ? -usd6(cost) : byCredits;
  } else if (isPoolMove(row)) {
    // A solo analyst's old company balance moved into theirs (one balance, 11 Nov): the whole credits moved, less the
    // part of a credit the old balance's ledger was carrying (already spent), which moved with them. 30 credits with
    // 0.832 carried is $2.92, the amount the balance really rose by, never "+$3.00".
    what = "moved";
    const carried = finite(
      (row.metadata as { pendingCreditFractionMoved?: unknown } | null)?.pendingCreditFractionMoved
    );
    usd = usd6((row.credits - (carried ?? 0)) * o.creditValueUsd);
  } else {
    what = row.kind === "topup" ? "topup" : row.kind === "grant" ? "start" : "adjust";
    usd = byCredits;
  }
  return {
    at: row.createdAt.toISOString(),
    what,
    usd,
    // A file's or a workflow's own name (the ledger row's description); nothing internal for any other row.
    title: what === "file" || what === "workflow" ? (row.description ?? null) : null,
    // A colleague charged to this balance (K6, a workspace that pays for its people): named on the row.
    by: row.spentByUserId && row.spentByUserId !== o.callerId ? (row.spentByName ?? null) : null,
  };
}

/**
 * Billing's Recent list, one row per ask (newest first). A question settles in several ledger rows (the answer, the
 * voice's re-flow, the correction round, each filing Moe made in its turn, the suggestions made just after it) that all
 * carry its ask, so they read as one row at their summed cost. A row with no ask, or one settled together with other
 * asks, stands alone as before. A filing from the button, a file or workflow job, and suggestions or canvas summaries
 * made apart from a question are asks of their own, so they stay their own rows.
 */
export function recentChargesOf(
  rows: LedgerRowForRecent[],
  o: {
    creditValueUsd: number;
    callerId: string;
    /**
     * True when `rows` may stop partway through the history (the read hit its row limit): the oldest ask could then be
     * missing some of its rows, so it is left out rather than shown at part of its cost.
     */
    truncated?: boolean;
  },
  limit = 20
): RecentCharge[] {
  const out: RecentCharge[] = [];
  const byAsk = new Map<string, RecentCharge>();
  for (const row of rows) {
    if (isMoveBookkeeping(row)) continue;
    const charge = recentChargeOf(row, o);
    const ask = soleAskOf(row);
    const same = ask ? byAsk.get(ask) : undefined;
    if (same) {
      same.usd = usd6(same.usd + charge.usd);
      continue;
    }
    if (ask) byAsk.set(ask, charge);
    out.push(charge);
  }
  if (o.truncated && out.length > 0) out.pop();
  return out.slice(0, limit);
}
