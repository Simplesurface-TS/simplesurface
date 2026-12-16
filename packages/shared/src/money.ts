/**
 * Money on screen (money M1, 4 Nov 2026): the house format for every amount a piece of work ends with. One rule
 * everywhere: the chat's done line, the file card, the filing line, a workflow's ended line (and, later, "this chat",
 * History and Billing).
 *
 * The amount is the work's cost at our prices (cost plus the billing margin), the ledger's own figure. These helpers
 * only format it: the ledger keeps exact sub-cent amounts, and nothing here changes a charge. The words around the
 * amount are the Bench's (copy:money.LINES, defaults in moe/quickwins/money.ts).
 */
import { MONEY_LINES_DEFAULT, type MoneyLineId, type MoneyLines } from "./moe/quickwins/money.js";

/**
 * An amount in US dollars, as the analyst reads it: 0.13 → "13¢"; 4.82 → "$4.82". An amount that rounds to under a
 * cent reads "<1¢" (0.0014 → "<1¢"), never "1¢" (it would show more than was charged) and never "0¢"; zero and
 * anything not a number read "0¢".
 */
export function formatUsd(usd: number): string {
  const v = Number.isFinite(usd) && usd > 0 ? usd : 0;
  if (v < 1) {
    const cents = Math.round(v * 100);
    // Just under a dollar rounds up to it (0.996 → "$1.00", never "100¢").
    if (cents >= 100) return "$1.00";
    return v > 0 && cents === 0 ? "<1¢" : `${cents}¢`;
  }
  return `$${v.toFixed(2)}`;
}

const fillAmount = (text: string, amount: string): string =>
  text.replace(/\{\{amount\}\}/g, amount);

/**
 * What a piece of work cost, the house way: "13¢" when it was charged, "13¢ · not charged" on an account that is never
 * charged (the amount is still said: it is what the work would have cost).
 */
export function costText(
  usd: number,
  charged: boolean,
  lines: Pick<MoneyLines, "not_charged"> = MONEY_LINES_DEFAULT
): string {
  const amount = formatUsd(usd);
  return charged ? amount : `${amount} · ${lines.not_charged}`;
}

/** A charge that could not be written, with what the work cost: "The charge didn't save. It cost 5¢." */
export function unrecordedText(
  usd: number,
  lines: Pick<MoneyLines, "unrecorded"> = MONEY_LINES_DEFAULT
): string {
  return fillAmount(lines.unrecorded, formatUsd(usd));
}

/** What a chat cost so far, under it (money M2): "38¢ this chat". The amount is the chat's own charges, summed. */
export function thisChatText(
  usd: number,
  lines: Pick<MoneyLines, "this_chat"> = MONEY_LINES_DEFAULT
): string {
  return fillAmount(lines.this_chat, formatUsd(usd));
}

/** What a row on Billing's Recent charges is (money M3): it picks the row's words (copy:money.LINES r_*). */
export type RecentChargeKind =
  | "answer"
  | "filing"
  | "file"
  | "workflow"
  | "suggestions"
  | "summaries"
  | "topup"
  | "start"
  | "adjust"
  | "moved"
  | "other";

/**
 * One ledger row on Billing's Recent charges (GET /user/credits `recent`), as the API states it: when, what, and the
 * amount in US dollars (below zero for a charge, the row's exact cost; above for funds added). `title` names a file or
 * workflow; `by` names a colleague charged to this balance (a workspace that pays for its people).
 */
export interface RecentCharge {
  at: string;
  what: RecentChargeKind;
  usd: number;
  title: string | null;
  by: string | null;
}

const RECENT_LINE: Record<RecentChargeKind, MoneyLineId> = {
  answer: "r_answer",
  filing: "r_filing",
  file: "r_file",
  workflow: "r_workflow",
  suggestions: "r_suggestions",
  summaries: "r_summaries",
  topup: "r_topup",
  start: "r_start",
  adjust: "r_adjust",
  moved: "r_moved",
  other: "r_other",
};

/** A Recent row's words: "Answer", "File: Market map — slides", "Funds added". */
export function recentLabel(
  row: Pick<RecentCharge, "what" | "title">,
  lines: MoneyLines = MONEY_LINES_DEFAULT
): string {
  const text = lines[RECENT_LINE[row.what]] ?? lines.r_other;
  return text.replace(/\{\{title\}\}/g, row.title ?? "").trim();
}

/** A Recent row's amount: a charge as it cost ("3¢"), funds added with a plus ("+$10.00"). */
export function recentAmount(usd: number): string {
  return usd > 0 ? `+${formatUsd(usd)}` : formatUsd(-usd);
}
