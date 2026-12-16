/**
 * #18 — Exa Contents source-snapshot cost recording + single-flight.
 *
 * `readPageSnapshot` already computed a real `costUsd` per scrape but the
 * snapshot backfill route never recorded it — permanently unmetered
 * Exa Contents spend. Two analysts opening the same unsnapshotted source
 * concurrently also both triggered a real (paid) scrape.
 *
 * Hyperlinks sprint (2026-07) revision — this route fires on ANY
 * reader-open of an unsnapshotted source (WebUrlSourceRenderer's mount
 * effect calls it whenever `body_text` is null), and prose links in chat
 * now route through the same in-app reader citation chips already used.
 * That turns "open a source to read it" into exposure that used to be
 * bounded (citation clicks only) into something much larger (every link
 * in a message). Joshua ruled out billing the analyst just for reading —
 * so this now RECORDS the real spend via `recordUsageEvent` with
 * `billable: false` baked in at write time (cost stays observable to
 * finance/admin tooling; nothing is ever debited from the workspace's
 * credits, and no later reconciliation pass can retroactively charge it
 * either, since `billable` is false permanently on the row).
 *
 * These specs drive `getOrStartSnapshotWork` directly — mirrors this
 * file's own stated testing philosophy (workspace-sources.test.ts:
 * "route handler's auth + RLS + 404 paths are integration-tested...
 * defers route-level Fastify-inject testing to integration") by
 * testing the business logic at the function level, with `readPageSnapshot`
 * and `recordUsageEvent` mocked — same mock-based approach as
 * sidekick-metering.test.ts (#17's sibling standalone-metering site).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { WorkspaceSourceRow } from "../../../db/schema.js";

const readPageSnapshotMock = vi.fn();
vi.mock("../../../lib/search-providers/exa.js", () => ({
  readPageSnapshot: (...a: unknown[]) => readPageSnapshotMock(...a),
}));

const recordMock = vi.fn(async () => ({
  id: "event-1",
  billable: false,
  freeReason: "source_reader_open",
  settledLedgerId: null,
}));
vi.mock("../../../lib/credits/metered-usage.js", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    recordUsageEvent: (...a: unknown[]) => recordMock(...(a as [])),
  };
});

const { getOrStartSnapshotWork, _resetSnapshotInFlightForTests, _snapshotInFlightSizeForTests } =
  await import("../workspace-sources.js");

const FIXED_DATE = new Date("2026-07-16T00:00:00.000Z");

function makeRow(overrides: Partial<WorkspaceSourceRow> = {}): WorkspaceSourceRow {
  return {
    id: "source-1",
    workspaceId: "ws-1",
    type: "web_url",
    reference: { url: "https://example.com/article" },
    title: "Example Article",
    contentHash: null,
    retrievedAt: FIXED_DATE,
    createdAt: FIXED_DATE,
    savedAt: null,
    bodyText: "# Example Article\n\nBody text.",
    bodyTextFetchedAt: FIXED_DATE,
    publishedAt: null,
    qualityTier: "standard",
    ...overrides,
  } as WorkspaceSourceRow;
}

/** Minimal drizzle-shaped stub covering exactly what scrapeAndPersistSnapshot touches. */
function makeStubFastify(
  opts: { updateReturns?: WorkspaceSourceRow[]; capturedSets?: Record<string, unknown>[] } = {}
): FastifyInstance {
  const updateReturns = opts.updateReturns ?? [makeRow()];
  const stubTx = {
    execute: () => Promise.resolve(undefined),
    update: () => {
      const chain: Record<string, unknown> = {};
      chain.set = (values: Record<string, unknown>) => {
        opts.capturedSets?.push(values);
        return chain;
      };
      chain.where = () => chain;
      chain.returning = () => Promise.resolve(updateReturns);
      return chain;
    },
    select: () => {
      const chain: Record<string, unknown> = {};
      chain.from = () => chain;
      chain.where = () => chain;
      chain.limit = () => Promise.resolve(updateReturns);
      return chain;
    },
  };
  const stubDb = {
    transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(stubTx),
  };
  return {
    db: stubDb,
    log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    ensureUserBillingAccount: vi.fn(async () => undefined),
  } as unknown as FastifyInstance;
}

const baseArgs = {
  workspaceId: "ws-1",
  sourceId: "source-1",
  userId: "user-1",
  orgId: null as string | null,
  url: "https://example.com/article",
  hasContentHash: false,
};

beforeEach(() => {
  readPageSnapshotMock.mockReset();
  recordMock.mockClear();
  _resetSnapshotInFlightForTests();
});

describe("getOrStartSnapshotWork (#18, revised for the Hyperlinks sprint)", () => {
  it("a successful scrape records the real Exa Contents spend as non-billable", async () => {
    readPageSnapshotMock.mockResolvedValue({
      source: { url: baseArgs.url, title: "Example", markdown: "# Example", retrievedAt: "now" },
      costUsd: 0.005,
    });
    const fastify = makeStubFastify();

    const result = await getOrStartSnapshotWork(fastify, baseArgs);

    expect(result.kind).toBe("ok");
    expect(readPageSnapshotMock).toHaveBeenCalledTimes(1);
    expect(recordMock).toHaveBeenCalledTimes(1);
    const call = recordMock.mock.calls[0] as unknown[];
    const recordArgs = call[1] as {
      provider: string;
      tool: string;
      operation: string;
      providerCostUsd: number;
      idempotencyKey: string;
      billable: boolean;
    };
    expect(recordArgs.provider).toBe("exa");
    expect(recordArgs.tool).toBe("source_snapshot");
    expect(recordArgs.operation).toBe("exa.contents");
    // The real spend is still recorded verbatim — cost stays observable —
    // it just never turns into a credit-ledger debit.
    expect(recordArgs.providerCostUsd).toBe(0.005);
    expect(recordArgs.billable).toBe(false);
    expect(recordArgs.idempotencyKey).toBe(
      `source_snapshot:${baseArgs.workspaceId}:${baseArgs.sourceId}`
    );
  });

  it("never touches the credit ledger / account-provisioning path for a reader-open", async () => {
    readPageSnapshotMock.mockResolvedValue({
      source: { url: baseArgs.url, title: "Example", markdown: "# Example", retrievedAt: "now" },
      costUsd: 0.005,
    });
    const fastify = makeStubFastify();

    await getOrStartSnapshotWork(fastify, baseArgs);

    // Recording a reader-open's cost must never provision a billing
    // account or debit credits — it's an observability-only write.
    expect(fastify.ensureUserBillingAccount as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });

  // Issue #30 — new snapshots are cleaned at storage (structural only:
  // dedupe/collapse/whitespace). The CPO's explicit test for the flagged
  // collision risk: the recorded event must have the exact same shape
  // either way, since it reads scraped.costUsd directly, never the markdown.
  it("stores cleaned bodyText and records identically regardless of the raw scrape's debris", async () => {
    const rawMarkdown =
      "Real content.\n\n" +
      "![icon](data:image/svg+xml,%3Csvg%3E%3C/svg%3E)\n" +
      "![icon](data:image/svg+xml,%3Csvg%3E%3C/svg%3E)\n" +
      "![icon](data:image/svg+xml,%3Csvg%3E%3C/svg%3E)\n\n" +
      "This is a duplicated paragraph that appears twice in the raw scrape.\n\n" +
      "More real content in between.\n\n" +
      "This is a duplicated paragraph that appears twice in the raw scrape.";
    readPageSnapshotMock.mockResolvedValue({
      source: { url: baseArgs.url, title: "Example", markdown: rawMarkdown, retrievedAt: "now" },
      costUsd: 0.005,
    });
    const capturedSets: Record<string, unknown>[] = [];
    const fastify = makeStubFastify({ capturedSets });

    const result = await getOrStartSnapshotWork(fastify, baseArgs);

    expect(result.kind).toBe("ok");
    const storedBodyText = capturedSets[0]?.bodyText as string;
    // The repeated image-omitted lines collapsed to one, and the duplicated
    // paragraph appears only once — but the real content survives verbatim.
    expect(storedBodyText).toContain("Real content.");
    expect(storedBodyText).toContain("More real content in between.");
    expect((storedBodyText.match(/\[image omitted: icon\]/g) ?? []).length).toBe(1);
    expect((storedBodyText.match(/This is a duplicated paragraph/g) ?? []).length).toBe(1);

    // Recording is untouched — same shape as the clean-input test above,
    // still reading scraped.costUsd directly, still non-billable.
    expect(recordMock).toHaveBeenCalledTimes(1);
    const recordArgs = (recordMock.mock.calls[0] as unknown[])[1] as {
      providerCostUsd: number;
      idempotencyKey: string;
      billable: boolean;
    };
    expect(recordArgs.providerCostUsd).toBe(0.005);
    expect(recordArgs.billable).toBe(false);
    expect(recordArgs.idempotencyKey).toBe(
      `source_snapshot:${baseArgs.workspaceId}:${baseArgs.sourceId}`
    );
  });

  it("two concurrent calls for the same source single-flight: one scrape, one recorded event", async () => {
    let resolveScrape!: (v: unknown) => void;
    readPageSnapshotMock.mockReturnValue(
      new Promise((resolve) => {
        resolveScrape = resolve;
      })
    );
    const fastify = makeStubFastify();

    const p1 = getOrStartSnapshotWork(fastify, baseArgs);
    const p2 = getOrStartSnapshotWork(fastify, baseArgs);
    expect(_snapshotInFlightSizeForTests()).toBe(1);

    resolveScrape({
      source: { url: baseArgs.url, title: "Example", markdown: "# Example", retrievedAt: "now" },
      costUsd: 0.005,
    });
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(readPageSnapshotMock).toHaveBeenCalledTimes(1);
    expect(recordMock).toHaveBeenCalledTimes(1);
    expect(r1.kind).toBe("ok");
    expect(r2.kind).toBe("ok");
    expect(r1).toEqual(r2);
    // Cleaned up after settling — next call starts a fresh scrape.
    expect(_snapshotInFlightSizeForTests()).toBe(0);
  });

  it("two calls for DIFFERENT sources are not single-flighted", async () => {
    readPageSnapshotMock.mockResolvedValue({
      source: { url: baseArgs.url, title: "Example", markdown: "# Example", retrievedAt: "now" },
      costUsd: 0.005,
    });
    const fastify = makeStubFastify();

    await Promise.all([
      getOrStartSnapshotWork(fastify, baseArgs),
      getOrStartSnapshotWork(fastify, { ...baseArgs, sourceId: "source-2" }),
    ]);

    expect(readPageSnapshotMock).toHaveBeenCalledTimes(2);
    expect(recordMock).toHaveBeenCalledTimes(2);
  });

  it("#19 — a transient recording failure recovers silently via one retry", async () => {
    readPageSnapshotMock.mockResolvedValue({
      source: { url: baseArgs.url, title: "Example", markdown: "# Example", retrievedAt: "now" },
      costUsd: 0.005,
    });
    // Only the FIRST call rejects; the retry falls through to the mock's
    // default (successful) implementation.
    recordMock.mockRejectedValueOnce(new Error("db hiccup"));
    const fastify = makeStubFastify();

    const result = await getOrStartSnapshotWork(fastify, baseArgs);

    expect(result.kind).toBe("ok");
    expect(recordMock).toHaveBeenCalledTimes(2);
    // The retry recovered the write — nothing to alert on.
    expect(fastify.log.warn as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    expect(fastify.log.error as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });

  it("#19 — a recording failure that survives the retry never blocks the snapshot (best-effort), and logs the unified alert event", async () => {
    readPageSnapshotMock.mockResolvedValue({
      source: { url: baseArgs.url, title: "Example", markdown: "# Example", retrievedAt: "now" },
      costUsd: 0.005,
    });
    recordMock.mockRejectedValue(new Error("db down"));
    const fastify = makeStubFastify();

    const result = await getOrStartSnapshotWork(fastify, baseArgs);

    expect(result.kind).toBe("ok");
    expect(recordMock).toHaveBeenCalledTimes(2);
    const errorCalls = (fastify.log.error as ReturnType<typeof vi.fn>).mock.calls as Array<
      [Record<string, unknown>, string?]
    >;
    const alertCall = errorCalls.find((call) => call[0].event === "moe.metering.write_failed");
    expect(alertCall).toBeDefined();
  });

  it("a scrape failure returns scrape_failed and never records (no spend, no row)", async () => {
    readPageSnapshotMock.mockRejectedValue(new Error("scrape_url_empty_body"));
    const fastify = makeStubFastify();

    const result = await getOrStartSnapshotWork(fastify, baseArgs);

    expect(result.kind).toBe("scrape_failed");
    expect(recordMock).not.toHaveBeenCalled();
  });

  it("a row deleted mid-flight (empty write + empty reselect) returns not_found without recording", async () => {
    readPageSnapshotMock.mockResolvedValue({
      source: { url: baseArgs.url, title: "Example", markdown: "# Example", retrievedAt: "now" },
      costUsd: 0.005,
    });
    const fastify = makeStubFastify({ updateReturns: [] });

    const result = await getOrStartSnapshotWork(fastify, baseArgs);

    expect(result.kind).toBe("not_found");
    expect(recordMock).not.toHaveBeenCalled();
  });
});
