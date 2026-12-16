/**
 * Money (M1): the words around every amount, as a content key. The defaults are shared
 * (packages/shared/src/moe/quickwins/money.ts), so the web's fallback is the same constant the API serves.
 *
 * - copy:money.LINES: "not charged", a charge that didn't save, "this chat", Billing's lines and Recent labels, with
 *   the Bench's edits merged in. The amounts themselves are code (the ledger's figures, packages/shared/src/money.ts).
 */
import { MONEY_LINES_DEFAULT, type MoneyLines } from "@simplesurface/shared";
import { defineTable } from "./store.js";

/** The money lines (copy:money.LINES): the defaults, with any published or drafted entry over them. */
export const moneyLines: () => MoneyLines = defineTable("copy:money.LINES", {
  ...MONEY_LINES_DEFAULT,
});
