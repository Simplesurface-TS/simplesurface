import { describe, expect, it, vi } from "vitest";

vi.mock("../../../db/with-rls.js", () => ({ withRLS: vi.fn() }));

import { withRLS } from "../../../db/with-rls.js";
import { chargeOfEndedLine, dropEndedLine, endedLineCharge } from "../persistence.js";

describe("endedLineCharge", () => {
  it("reads the charge on a done line that is only a run summary", () => {
    expect(endedLineCharge([{ type: "run_summary", summary: { priceUsd: 0.12 } }])).toBe(0.12);
    expect(endedLineCharge([{ type: "text", text: "hi" }])).toBe(0);
    expect(endedLineCharge(null)).toBe(0);
  });
});

function rlsOf(opts: { chargeUsd?: number; onDelete?: () => void }) {
  vi.mocked(withRLS).mockImplementation(async (_db, _ctx, fn) => {
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                segments: [{ type: "run_summary", summary: { priceUsd: opts.chargeUsd ?? 0.12 } }],
              },
            ],
          }),
        }),
      }),
      delete: () => ({
        where: async () => {
          opts.onDelete?.();
        },
      }),
    };
    return (fn as (tx: unknown) => Promise<number>)(tx);
  });
}

describe("chargeOfEndedLine", () => {
  it("reads the recorded charge without deleting the done line, so a cut-off retry still shows it", async () => {
    const deleted: string[] = [];
    rlsOf({ onDelete: () => deleted.push("line") });
    const charge = await chargeOfEndedLine(
      {} as never,
      { userId: "u", orgId: null },
      { runId: "r", messageId: "m" }
    );
    expect(charge).toBe(0.12);
    expect(deleted).toEqual([]);
  });
});

describe("dropEndedLine", () => {
  it("removes the failed attempt's done line and returns what it charged", async () => {
    const deleted: string[] = [];
    rlsOf({ onDelete: () => deleted.push("line") });
    const charge = await dropEndedLine(
      {} as never,
      { userId: "u", orgId: null },
      { runId: "r", messageId: "m" }
    );
    expect(charge).toBe(0.12);
    expect(deleted).toEqual(["line"]);
  });
});
