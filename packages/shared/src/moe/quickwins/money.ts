/**
 * Money (money M1, 4 Nov 2026): every sentence the analyst reads about what a piece of work cost. Code decides the
 * amount (the ledger is the truth) and when a line shows; the Bench owns the words around it.
 *
 * The lines' defaults live here, not in the API (the collab.ts exception to "metadata only"): the web shows them too,
 * so the API's defineTable and the web's fallback read this one constant. Placeholders are {{amount}} (an amount in
 * the house format, packages/shared/src/money.ts formatUsd) and {{title}} (a file's or a workflow's title).
 *
 * The Recent-charges labels (r_*) are read by Billing (money M3); they are defined now so the table's shape is fixed
 * once.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const MONEY = "apps/api/src/moe-content/money.ts";
const NODE = "screen.cards";

/** Every money line, by entry. */
export const MONEY_LINES_DEFAULT = {
  // After the amount, on an account that is never charged (admins, the free domains): "13¢ · not charged".
  not_charged: "not charged",
  // A charge that could not be written: the amount is still said, never passed off as nothing.
  unrecorded: "The charge didn't save. It cost {{amount}}.",
  this_chat: "{{amount}} this chat",
  balance_not_charged: "Your own work with Moe is not charged.",
  inr_checkout: "You'll pay in rupees in Razorpay's checkout.",

  // Recent charges on Billing (M3)
  r_answer: "Answer",
  r_filing: "Added to simpledoc",
  r_file: "File: {{title}}",
  r_workflow: "{{title}}",
  r_suggestions: "Suggested next questions",
  r_summaries: "Canvas summaries",
  r_topup: "Funds added",
  // The balance an account starts with, and a change made by hand (a refund, a correction) (M3).
  r_start: "Starting balance",
  r_adjust: "Balance adjusted",
  // A solo analyst's old company balance moved into their own (one balance, 11 Nov): the amount that really moved.
  r_moved: "Moved from your old company balance",
  r_other: "Moe's work",
} as const;

export type MoneyLineId = keyof typeof MONEY_LINES_DEFAULT;
export type MoneyLines = Record<MoneyLineId, string>;

/** The placeholders each entry holds: the contract keeps them through an edit. */
const placeholdersOf = (text: string): string[] => [
  ...new Set([...text.matchAll(/\{\{([A-Za-z0-9_]+)\}\}/g)].map((m) => m[1]!)),
];

export const SLOTS: readonly QwSlot[] = [
  {
    node: NODE,
    id: "copy:money-lines",
    kind: "copy",
    label: "Money: the words around every amount",
    path: MONEY,
    anchor: "copy:money.LINES",
  },
];

export const KEYS: readonly QwKey[] = [
  {
    ...at(NODE, "copy:money-lines").copyTable(
      "money.LINES",
      "Money lines: not charged, a charge that didn't save, this chat, Billing",
      {
        entries: Object.fromEntries(
          Object.entries(MONEY_LINES_DEFAULT).map(([id, text]) => [id, placeholdersOf(text)])
        ),
      }
    ),
    group: "Chat",
    where:
      "Shows up beside every amount: the done line, the file card, the filing line, a workflow's ended line, and Billing.",
  },
];
