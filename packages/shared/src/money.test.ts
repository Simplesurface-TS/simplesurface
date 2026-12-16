import { describe, expect, it } from "vitest";
import {
  costText,
  formatUsd,
  recentAmount,
  recentLabel,
  thisChatText,
  unrecordedText,
} from "./money.js";
import { MONEY_LINES_DEFAULT } from "./moe/quickwins/money.js";

describe("formatUsd", () => {
  it("reads cents under a dollar and dollars above", () => {
    expect(formatUsd(0.004)).toBe("<1¢");
    expect(formatUsd(0.006)).toBe("1¢");
    expect(formatUsd(0.13)).toBe("13¢");
    expect(formatUsd(4.82)).toBe("$4.82");
  });
  it("rounds just under a dollar up to $1.00, never 100¢", () => {
    expect(formatUsd(0.996)).toBe("$1.00");
    expect(formatUsd(0.994)).toBe("99¢");
  });
  it("reads an amount under half a cent as <1¢ (not 1¢, not 0¢); zero and junk read 0¢", () => {
    expect(formatUsd(0.0001)).toBe("<1¢");
    expect(formatUsd(0.0014)).toBe("<1¢"); // the filing
    expect(formatUsd(0.0003)).toBe("<1¢"); // suggestions
    expect(formatUsd(0.005)).toBe("1¢");
    expect(formatUsd(0)).toBe("0¢");
    expect(formatUsd(-1)).toBe("0¢");
    expect(formatUsd(Number.NaN)).toBe("0¢");
  });
});

describe("costText", () => {
  it("says the amount alone when charged", () => {
    expect(costText(0.004, true)).toBe("<1¢");
    expect(costText(0.13, true)).toBe("13¢");
    expect(costText(4.82, true)).toBe("$4.82");
  });
  it("says what it would have cost, and not charged, on an account never charged", () => {
    expect(costText(0.004, false)).toBe("<1¢ · not charged");
    expect(costText(0.13, false)).toBe("13¢ · not charged");
    expect(costText(4.82, false)).toBe("$4.82 · not charged");
  });
  it("takes the Bench's words", () => {
    expect(costText(0.13, false, { ...MONEY_LINES_DEFAULT, not_charged: "free" })).toBe(
      "13¢ · free"
    );
  });
});

describe("unrecordedText", () => {
  it("names the amount a charge that didn't save cost", () => {
    expect(unrecordedText(0.05)).toBe("The charge didn't save. It cost 5¢.");
  });
});

describe("thisChatText", () => {
  it("says what the chat cost, in the house format", () => {
    expect(thisChatText(0.12)).toBe("12¢ this chat");
    expect(thisChatText(1.5)).toBe("$1.50 this chat");
  });
});

describe("recentLabel and recentAmount (Billing's Recent charges)", () => {
  it("labels each row by its kind, naming a file or workflow", () => {
    expect(recentLabel({ what: "answer", title: null })).toBe("Answer");
    expect(recentLabel({ what: "file", title: "Market map — slides" })).toBe(
      "File: Market map — slides"
    );
    expect(recentLabel({ what: "workflow", title: "Deep dive" })).toBe("Deep dive");
    expect(recentLabel({ what: "suggestions", title: null })).toBe("Suggested next questions");
    expect(recentLabel({ what: "start", title: null })).toBe("Starting balance");
    expect(recentLabel({ what: "topup", title: null })).toBe("Funds added");
  });
  it("a charge reads what it cost; funds added read with a plus", () => {
    expect(recentAmount(-0.03)).toBe("3¢");
    expect(recentAmount(-1.2)).toBe("$1.20");
    expect(recentAmount(10)).toBe("+$10.00");
  });
});
