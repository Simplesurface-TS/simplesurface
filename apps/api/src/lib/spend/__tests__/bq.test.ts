/**
 * Unit tests for the Spend BigQuery billing-export query (lib/spend/bq.ts).
 *
 * fetch + token are injected so the jobs.query mapping + the honest
 * "awaiting export" handling run offline (no real BigQuery).
 */

import { describe, expect, it } from "vitest";
import { queryBillingSpend } from "../bq.js";

function res(ok: boolean, data: unknown, status = 200): Response {
  return { ok, status, json: async () => data } as unknown as Response;
}

const cfg = {
  project: "p",
  dataset: "billing_export",
  table: "gcp_billing_export_v1_X",
  days: 30,
  timeoutMs: 2000,
};

describe("queryBillingSpend", () => {
  it("aggregates rows into total / byService / dailySeries (≥3 days → projection)", async () => {
    const fetchImpl = (async () =>
      res(true, {
        jobComplete: true,
        rows: [
          { f: [{ v: "2026-06-15" }, { v: "Cloud Run" }, { v: "1.50" }, { v: "USD" }] },
          { f: [{ v: "2026-06-15" }, { v: "Cloud SQL" }, { v: "2.00" }, { v: "USD" }] },
          { f: [{ v: "2026-06-14" }, { v: "Cloud Run" }, { v: "1.00" }, { v: "USD" }] },
          { f: [{ v: "2026-06-13" }, { v: "Cloud Run" }, { v: "0.50" }, { v: "USD" }] },
        ],
      })) as unknown as typeof fetch;
    const report = await queryBillingSpend(cfg, { fetchImpl, gcpToken: async () => "tok" });
    if (!report.available) throw new Error(`expected available, got ${report.reason}`);
    expect(report.currency).toBe("USD");
    expect(report.totalCost).toBe(5);
    expect(report.byService[0]).toEqual({ service: "Cloud Run", cost: 3 });
    expect(report.byService[1]).toEqual({ service: "Cloud SQL", cost: 2 });
    expect(report.dailySeries[0]).toEqual({ date: "2026-06-15", cost: 3.5 });
    // Projection uses distinct-dates-observed (3), NOT the 30d window, so the
    // first days post-enablement don't lowball: (5 / 3) * 30 = 50.
    expect(report.projectedMonthlyCost).toBe(50);
  });

  it("hides projection (null) when fewer than 3 distinct days of data are present", async () => {
    const fetchImpl = (async () =>
      res(true, {
        jobComplete: true,
        rows: [
          { f: [{ v: "2026-06-15" }, { v: "Cloud Run" }, { v: "1.50" }, { v: "USD" }] },
          { f: [{ v: "2026-06-14" }, { v: "Cloud Run" }, { v: "1.00" }, { v: "USD" }] },
        ],
      })) as unknown as typeof fetch;
    const report = await queryBillingSpend(cfg, { fetchImpl, gcpToken: async () => "tok" });
    if (!report.available) throw new Error(`expected available, got ${report.reason}`);
    expect(report.totalCost).toBe(2.5);
    expect(report.projectedMonthlyCost).toBeNull();
  });

  it("reports query_timeout when jobComplete:false (sync envelope didn't finish)", async () => {
    const fetchImpl = (async () => res(true, { jobComplete: false })) as unknown as typeof fetch;
    const report = await queryBillingSpend(cfg, { fetchImpl, gcpToken: async () => "tok" });
    expect(report.available).toBe(false);
    if (report.available) throw new Error("unreachable");
    expect(report.reason).toBe("query_timeout");
  });

  it("rejects malformed dataset/table identifiers (no fetch attempted)", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return res(true, {});
    }) as unknown as typeof fetch;
    const report = await queryBillingSpend(
      { ...cfg, dataset: "bad name with space" },
      { fetchImpl, gcpToken: async () => "tok" }
    );
    expect(report.available).toBe(false);
    if (report.available) throw new Error("unreachable");
    expect(report.reason).toBe("bad_bq_identifier");
    expect(called).toBe(false);
  });

  it("reports awaiting_export when the table is not found", async () => {
    const fetchImpl = (async () =>
      res(
        false,
        { error: { message: "Not found: Table p:billing_export.x was not found" } },
        404
      )) as unknown as typeof fetch;
    const report = await queryBillingSpend(cfg, { fetchImpl, gcpToken: async () => "tok" });
    expect(report.available).toBe(false);
    if (report.available) throw new Error("unreachable");
    expect(report.reason).toBe("awaiting_export");
  });

  it("reports awaiting_export when the table is empty", async () => {
    const fetchImpl = (async () =>
      res(true, { jobComplete: true, rows: [] })) as unknown as typeof fetch;
    const report = await queryBillingSpend(cfg, { fetchImpl, gcpToken: async () => "tok" });
    expect(report.available).toBe(false);
    if (report.available) throw new Error("unreachable");
    expect(report.reason).toBe("awaiting_export");
  });

  it("reports no_gcp_token when the token is unavailable (no fetch attempted)", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return res(true, {});
    }) as unknown as typeof fetch;
    const report = await queryBillingSpend(cfg, { fetchImpl, gcpToken: async () => null });
    expect(report.available).toBe(false);
    if (report.available) throw new Error("unreachable");
    expect(report.reason).toBe("no_gcp_token");
    expect(called).toBe(false);
  });
});
