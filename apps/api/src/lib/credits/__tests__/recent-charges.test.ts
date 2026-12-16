import { describe, expect, it } from "vitest";
import { recentChargeOf, recentChargesOf, type LedgerRowForRecent } from "../recent-charges.js";

const at = new Date("2026-11-06T10:00:00Z");
const me = "user-me";
const o = { creditValueUsd: 0.1, callerId: me };
const row = (over: Partial<LedgerRowForRecent>): LedgerRowForRecent => ({
  kind: "debit",
  credits: 0,
  action: "moe_chat",
  description: "Moe metered usage",
  metadata: {},
  createdAt: at,
  spentByUserId: me,
  spentByName: "Me",
  ...over,
});

describe("recentChargeOf: a ledger row as Billing's Recent list reads it", () => {
  it("a charge reads its own cost, even when the ledger debited no whole credit", () => {
    expect(
      recentChargeOf(
        row({ credits: 0, metadata: { customerCostUsd: 0.03, asks: ["run-1:turn-3"] } }),
        o
      )
    ).toEqual({ at: at.toISOString(), what: "answer", usd: -0.03, title: null, by: null });
  });

  it("names the kind of work from the ask it settled", () => {
    const kind = (ask: string, extra: Partial<LedgerRowForRecent> = {}) =>
      recentChargeOf(row({ metadata: { customerCostUsd: 0.1, asks: [ask] }, ...extra }), o).what;
    expect(kind("t-1:filing:f-1")).toBe("filing");
    expect(kind("suggest:workspace:u:ws:basis", { description: "Suggestions" })).toBe(
      "suggestions"
    );
    expect(kind("canvas-summaries:b-1", { action: "block_summarize" })).toBe("summaries");
    expect(kind("workflow-job:j-1", { action: "workflow" })).toBe("workflow");
  });

  it("a file or workflow row carries its own name; no other row shows its description", () => {
    const file = recentChargeOf(
      row({
        action: "make_file",
        description: "Market map — slides",
        metadata: { customerCostUsd: 0.19, asks: ["file-job:j-1"] },
      }),
      o
    );
    expect(file).toMatchObject({ what: "file", title: "Market map — slides", usd: -0.19 });
    expect(recentChargeOf(row({ metadata: { customerCostUsd: 0.1 } }), o).title).toBeNull();
  });

  it("a charge from before asks were named reads by its action; one with no cost recorded, by its credits", () => {
    expect(recentChargeOf(row({ description: "Suggestions", credits: -1 }), o)).toMatchObject({
      what: "suggestions",
      usd: -0.1,
    });
    expect(recentChargeOf(row({ description: "Moe filing" }), o).what).toBe("filing");
    expect(recentChargeOf(row({ action: "make_file" }), o).what).toBe("file");
    expect(recentChargeOf(row({ action: "something_new" }), o).what).toBe("other");
  });

  it("funds added, the starting balance and a change by hand, in dollars with their sign", () => {
    expect(recentChargeOf(row({ kind: "topup", credits: 100, action: null }), o)).toMatchObject({
      what: "topup",
      usd: 10,
    });
    expect(
      recentChargeOf(row({ kind: "grant", credits: 20, action: "provision" }), o)
    ).toMatchObject({ what: "start", usd: 2 });
    expect(recentChargeOf(row({ kind: "adjustment", credits: -5, action: null }), o)).toMatchObject(
      { what: "adjust", usd: -0.5 }
    );
  });

  it("a colleague charged to this balance is named; the caller's own rows are not", () => {
    expect(recentChargeOf(row({ spentByUserId: "user-gina", spentByName: "Gina" }), o).by).toBe(
      "Gina"
    );
    expect(recentChargeOf(row({}), o).by).toBeNull();
  });
});

describe("recentChargesOf: one row per ask", () => {
  const ask = (a: string, cost: number, extra: Partial<LedgerRowForRecent> = {}) =>
    row({ metadata: { customerCostUsd: cost, asks: [a] }, ...extra });

  it("the answer, the voice's re-flow and the correction round are one row at the ask's cost", () => {
    const rows = [
      ask("run-1:turn-1", 0.0069), // correction round, newest
      ask("run-1:turn-1", 0.0051), // chat voice
      ask("run-1:turn-1", 0.0449), // the answer
    ];
    const out = recentChargesOf(rows, o);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ what: "answer", usd: -0.0569 });
  });

  it("suggestions, a filing and a file job that are not part of a question stay their own rows", () => {
    const out = recentChargesOf(
      [
        ask("suggest:workspace:u:ws:basis", 0.0003, { description: "Suggestions" }),
        ask("t-1:filing:f-1", 0.0014, { description: "Moe filing" }),
        ask("file-job:j-1", 0.0709, { action: "make_file", description: "Deck" }),
        ask("run-1:turn-2", 0.1),
        ask("run-1:turn-2", 0.07),
      ],
      o
    );
    expect(out.map((c) => c.what)).toEqual(["suggestions", "filing", "file", "answer"]);
    expect(out[3]!.usd).toBeCloseTo(-0.17, 6);
  });

  it("a question that filed five times and got suggestions is one row at everything it cost (walk 11 Nov)", () => {
    const q = "06440af9:turn-4";
    const rows = [
      ask(q, 0.0027, { description: "Moe metered usage (chat voice)" }),
      ask(q, 0.0004, { description: "Suggestions" }),
      ask(q, 0.6634),
      ...[0.0227, 0.0143, 0.0154, 0.0334, 0.0496].map((c) =>
        ask(q, c, { description: "Moe filing" })
      ),
    ];
    const out = recentChargesOf(rows, o);
    expect(out).toHaveLength(1);
    expect(out[0]!.what).toBe("answer");
    expect(out[0]!.usd).toBeCloseTo(-0.8019, 6);
  });

  it("different asks stay apart; rows with no ask, or several asks in one settlement, stand alone", () => {
    const out = recentChargesOf(
      [
        ask("run-1:turn-2", 0.02),
        row({ metadata: { customerCostUsd: 0.03, asks: ["run-1:turn-1", "run-1:turn-2"] } }),
        row({ metadata: { customerCostUsd: 0.01 } }),
        row({ metadata: { customerCostUsd: 0.02 } }),
        ask("run-1:turn-1", 0.04),
      ],
      o
    );
    expect(out.map((c) => c.usd)).toEqual([-0.02, -0.03, -0.01, -0.02, -0.04]);
  });

  it("funds added are never grouped, and the list is cut to the limit after grouping", () => {
    const rows = [
      row({ kind: "topup", credits: 100, action: null }),
      row({ kind: "topup", credits: 100, action: null }),
      ...Array.from({ length: 5 }, () => ask("run-1:turn-9", 0.01)),
      ask("run-1:turn-8", 0.01),
    ];
    const out = recentChargesOf(rows, o, 3);
    expect(out.map((c) => c.what)).toEqual(["topup", "topup", "answer"]);
    expect(out[2]!.usd).toBeCloseTo(-0.05, 6);
  });
});

describe("the one-balance move (walk 11 Nov: '+$3.00' for a balance that rose $2.92)", () => {
  // The backfill's two rows (lib/backfill/solo-company-pools.ts), as staging wrote them for the founder's account.
  const shared = {
    source: "solo_pool_merge",
    credits: 30,
    transferId: "t-1",
    pendingCreditFractionMoved: "0.8320700000",
  };
  const to = row({
    kind: "adjustment",
    credits: 30,
    action: "solo_pool_merge",
    description: "Moved from your workspace's company balance: one balance",
    metadata: { ...shared, side: "to" },
    spentByUserId: null,
    spentByName: null,
  });

  it("reads the amount that really moved, under its own plain label", () => {
    expect(recentChargeOf(to, o)).toEqual({
      at: at.toISOString(),
      what: "moved",
      usd: 2.916793,
      title: null,
      by: null,
    });
  });

  it("the pool's 'moved out' half and a carried-credit row are bookkeeping, never a row of their own", () => {
    const from = row({
      kind: "adjustment",
      credits: -30,
      action: "solo_pool_merge",
      metadata: { ...shared, side: "from" },
    });
    const carry = row({
      kind: "adjustment",
      credits: -1,
      action: "solo_pool_merge",
      metadata: { source: "solo_pool_merge", side: "carry" },
    });
    const out = recentChargesOf([carry, to, from], o);
    expect(out.map((c) => [c.what, c.usd])).toEqual([["moved", 2.916793]]);
  });

  it("a change made by hand still reads 'adjust' at its credits", () => {
    expect(recentChargeOf(row({ kind: "adjustment", credits: 5, action: null }), o)).toMatchObject({
      what: "adjust",
      usd: 0.5,
    });
  });
});

describe("a read that stopped at its row limit", () => {
  const ask = (a: string, cost: number) => row({ metadata: { customerCostUsd: cost, asks: [a] } });

  it("leaves out the oldest ask, which may be missing rows, rather than show it at part of its cost", () => {
    const rows = [ask("run-1:turn-3", 0.1), ask("run-1:turn-2", 0.2), ask("run-1:turn-1", 0.05)];
    expect(recentChargesOf(rows, { ...o, truncated: true }).map((c) => c.usd)).toEqual([
      -0.1, -0.2,
    ]);
    expect(recentChargesOf(rows, o).map((c) => c.usd)).toEqual([-0.1, -0.2, -0.05]);
  });
});
