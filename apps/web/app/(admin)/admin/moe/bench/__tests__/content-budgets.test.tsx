// @vitest-environment jsdom

/**
 * Budgets as content (21 Oct): turn.budget's two slots open a grid editor (research limits per tier × depth, and the
 * money numbers with the turn boundary they give), changed cells are drafted together and re-tested, and an eval shows
 * its money effect, draft against live, per turn and in total.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  MOE_CONTENT_KEYS,
  MOE_NODES,
  type ContentKeyRow,
  type EvalResponse,
} from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

import { BudgetTable, MoneyTable, isBudgetGrid, isMoneyGroup } from "@/lib/moe-bench/budget-editor";
import { costWords, signedUsd, turnCostWords } from "@/lib/moe-bench/content-api";
import { TESTS_COPY, evalCost } from "../tests-evals-panel";

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

/** Today's defaults, as the API registers them. */
const DEFAULTS: Record<string, number> = {
  "setting:budget.report_ceiling_cents": 400,
  "setting:budget.casual.report_allowance_cents": 100,
  "setting:budget.serious.report_allowance_cents": 400,
  "setting:budget.casual.turns_per_report": 8,
  "setting:budget.serious.turns_per_report": 12,
  "setting:budget.turn_boundary_pct": 200,
};
const defaultOf = (k: string): number => DEFAULTS[k] ?? (k.endsWith(".rounds") ? 10 : 5);

function rowOf(key: string, extra: Partial<ContentKeyRow> = {}): ContentKeyRow {
  const meta = MOE_CONTENT_KEYS.find((m) => m.key === key)!;
  return {
    ...meta,
    slots: [],
    default: defaultOf(key),
    live: null,
    liveHash: "h",
    liveVersion: 3,
    defaultDrift: false,
    ...extra,
  } as ContentKeyRow;
}

function fakeStore(over: Record<string, Partial<ContentKeyRow>> = {}) {
  const rows = new Map(
    MOE_CONTENT_KEYS.filter((m) => m.key.startsWith("setting:budget.")).map((m) => [
      m.key,
      rowOf(m.key, over[m.key]),
    ])
  );
  return {
    rowOf: (k: string) => rows.get(k) ?? null,
    save: vi.fn(async () => ({}) as never),
    discard: vi.fn(async () => {}),
    refresh: vi.fn(async () => {}),
  };
}

const slotKeys = (id: string): string[] => {
  const s = MOE_NODES.find((n) => n.id === "turn.budget")!.slots.find((x) => x.id === id)!;
  return [s.content!.key, ...(s.content!.keys ?? []).filter((k) => k !== s.content!.key)];
};

describe("turn.budget's slots", () => {
  it("are content: the budgets grid (32 keys: two tiers, four depths, four limits) and the money group (6 keys)", () => {
    const node = MOE_NODES.find((n) => n.id === "turn.budget")!;
    expect(node.slots.find((s) => s.id === "config:budgets")?.fence).toBe("content");
    expect(node.slots.find((s) => s.id === "config:money")?.fence).toBe("content");
    expect(slotKeys("config:budgets")).toHaveLength(32);
    expect(isBudgetGrid(slotKeys("config:budgets"))).toBe(true);
    expect(isMoneyGroup(slotKeys("config:money"))).toBe(true);
    expect(isMoneyGroup(slotKeys("config:budgets"))).toBe(false);
    expect(isBudgetGrid(["setting:jobs.stale_ms", "setting:voice.max_replies"])).toBe(false);
  });
});

describe("BudgetTable", () => {
  it("drafts every changed cell, then tests the whole set again", async () => {
    apiFetchImpl.mockResolvedValue({ passed: true, keys: [] });
    const store = fakeStore();
    render(<BudgetTable keys={slotKeys("config:budgets")} store={store} onClose={() => {}} />);
    const cell = screen.getByLabelText("Research rounds at most, deep depth, serious tier");
    expect((cell as HTMLInputElement).value).toBe("10");
    fireEvent.change(cell, { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Research minutes at most, quick depth, casual tier"), {
      target: { value: "3" },
    });
    const add = screen.getByTestId("budget-add");
    expect(add.textContent).toBe("Add 2 changes to drafts");
    fireEvent.click(add);
    await waitFor(() => expect(store.refresh).toHaveBeenCalled());
    expect(store.save).toHaveBeenCalledWith("setting:budget.serious.deep.rounds", { value: 20 });
    expect(store.save).toHaveBeenCalledWith("setting:budget.casual.quick.minutes", { value: 3 });
    expect(apiFetchImpl).toHaveBeenCalledWith("/admin/moe/bench/content/tests", {
      method: "POST",
    });
  });

  it("shows a draft's failing contract test by its label", () => {
    const store = fakeStore({
      "setting:budget.casual.standard.rounds": {
        draft: {
          value: 2,
          baseVersion: 3,
          baseHash: null,
          changedLive: false,
          tests: [
            {
              id: "budget_order",
              ok: false,
              why: "standard rounds (2) is below quick (10) on casual: a deeper depth is never smaller",
            },
          ],
          updatedAt: "2026-10-21T08:00:00.000Z",
        },
      },
    });
    render(<BudgetTable keys={slotKeys("config:budgets")} store={store} onClose={() => {}} />);
    expect(
      (
        screen.getByLabelText(
          "Research rounds at most, standard depth, casual tier"
        ) as HTMLInputElement
      ).value
    ).toBe("2");
    expect(screen.getByTestId("budget-failing").textContent).toContain(
      "a deeper depth is never smaller"
    );
  });
});

describe("MoneyTable", () => {
  it("shows money in dollars and the turn boundary each tier gets, as you type", () => {
    const store = fakeStore();
    render(<MoneyTable keys={slotKeys("config:money")} store={store} onClose={() => {}} />);
    const ceiling = screen.getByLabelText(
      "Simpledoc ceiling: what one simpledoc may cost us"
    ) as HTMLInputElement;
    expect(ceiling.value).toBe("4.00");
    const lines = () => screen.getByTestId("money-boundary").textContent ?? "";
    expect(lines()).toContain("casual turn boundary $0.25");
    expect(lines()).toContain("serious turn boundary $0.67");
    expect(lines()).not.toContain("over the ceiling");
    fireEvent.change(ceiling, { target: { value: "0.5" } });
    expect(lines()).toContain("serious turn boundary $0.67 · over the ceiling");
    fireEvent.click(screen.getByTestId("budget-add"));
    expect(store.save).toHaveBeenCalledWith("setting:budget.report_ceiling_cents", { value: 50 });
  });
});

describe("the eval's money effect", () => {
  it("reads per turn and in total, with its sign", () => {
    expect(signedUsd(0.004)).toBe("+$0.0040");
    expect(signedUsd(-0.012)).toBe("−$0.012");
    expect(signedUsd(0)).toBe("±$0");
    expect(turnCostWords(0.01, 0.014)).toBe("$0.010 → $0.014 (+$0.0040)");
    expect(turnCostWords(null, 0.02)).toBe("$0.020");
    expect(turnCostWords(0.02, null)).toBe("—");
    expect(
      costWords({
        against: "live",
        turns: [],
        paired: 2,
        draftUsd: 0.031,
        liveUsd: 0.02,
        deltaUsd: 0.011,
      })
    ).toBe("Cost live $0.020 → draft $0.031 over 2 turns (+$0.011, +55%)");
    expect(
      costWords({
        against: "recording",
        turns: [],
        paired: 0,
        draftUsd: 0,
        liveUsd: 0,
        deltaUsd: 0,
      })
    ).toBeNull();
  });

  it("an eval stored before the server kept a cost still shows one, worked out from its rows", () => {
    const ev = {
      mode: "both",
      plan: [
        {
          sourceRunId: "r",
          tier: "casual",
          messages: ["q"],
          gradeTurns: [0],
          recorded: { "0": { roundId: "x", reply: "" } },
        },
      ],
      results: [
        { arm: "live", item: 0, turn: 0, usd: 0.02, checks: [], passed: true },
        { arm: "draft", item: 0, turn: 0, usd: 0.01, checks: [], passed: true },
      ],
      summary: { live: { passed: 1, total: 1 }, draft: { passed: 1, total: 1 }, usd: 0.03 },
    } as unknown as EvalResponse;
    expect(evalCost(ev)).toMatchObject({ paired: 1, deltaUsd: -0.01 });
    expect(TESTS_COPY.summary(ev)).toContain(
      "Cost live $0.020 → draft $0.010 over 1 turn (−$0.010, −50%)"
    );
  });
});
