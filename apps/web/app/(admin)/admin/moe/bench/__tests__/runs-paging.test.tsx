// @vitest-environment jsdom

/**
 * The Runs picker pages back: it loads one light page (limit=50); a full page offers "Show older", which reads the page
 * behind the oldest run shown (`before`), merges it in (the repeated boundary run once), and ends when a page comes
 * back short. A refresh keeps the older pages already read.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  apiGetSimpleDoc: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));
vi.mock("@/lib/moe-run", () => ({ runMoe: vi.fn() }));
vi.mock("@/components/workspace/moe-prompt-lazy", () => ({
  MoePrompt: () => <div data-testid="real-chat" />,
}));
vi.mock("@xyflow/react", async (importActual) =>
  (await import("../../bench-next/__tests__/xyflow-mock")).xyflowStandIn(await importActual())
);

import type { BenchRunListItem } from "@simplesurface/shared";

import MoeBenchPage from "../page";
import { mergeRuns, RUNS_PAGE } from "@/lib/moe-bench/bench-api";

const run = (n: number): BenchRunListItem => ({
  runId: "11111111-1111-4111-8111-111111111111",
  roundId: `round-${n}`,
  workspaceId: "ws-1",
  ask: `question ${n}`,
  // n = 0 is the newest; each is a minute older.
  startedAt: new Date(Date.UTC(2026, 10, 5, 12, 0, 0) - n * 60_000).toISOString(),
  ms: 1000,
  usd: 0.01,
  outcome: "ok",
  steps: 3,
  tier: "casual",
});
const page = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => run(from + i));

beforeEach(() => {
  apiFetchImpl.mockReset();
  window.localStorage.clear();
});
afterEach(() => cleanup());

const runsCalls = () =>
  apiFetchImpl.mock.calls
    .map((c) => c[0] as string)
    .filter((p) => p.startsWith("/admin/moe/bench/runs?"));

describe("mergeRuns", () => {
  it("keeps one row per turn, the newer read winning, newest first", () => {
    const stale: BenchRunListItem = { ...run(1), outcome: "running" };
    const merged = mergeRuns([run(0), run(1)], [stale, run(2)]);
    expect(merged.map((r) => r.roundId)).toEqual(["round-0", "round-1", "round-2"]);
    expect(merged[1]!.outcome).toBe("ok");
  });
});

describe("the Runs picker pages back", { timeout: 60_000 }, () => {
  it("offers Show older after a full page, reads behind the oldest run, and stops on a short page", async () => {
    apiFetchImpl.mockImplementation((path: string) => {
      if (path.startsWith("/admin/moe/bench/runs?")) {
        const before = new URL(path, "http://x").searchParams.get("before");
        if (!before) return Promise.resolve({ traceOn: true, runs: page(0, RUNS_PAGE) });
        // The page behind: the boundary run again, then 3 older ones - fewer than a page, so the record ends there.
        return Promise.resolve({ traceOn: true, runs: page(RUNS_PAGE - 1, 4) });
      }
      if (path === "/admin/moe/bench/sets") return Promise.resolve({ sets: [] });
      if (path.startsWith("/admin/moe/bench/batches")) return Promise.resolve({ batches: [] });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    render(<MoeBenchPage />);
    fireEvent.click(screen.getByText("Runs", { selector: '[role="tab"]' }));

    const picker = await screen.findByLabelText("Runs");
    await waitFor(() => expect(within(picker).getByText(/question 0 /)).toBeTruthy());
    expect(within(picker).queryByText(/question 51 /)).toBeNull();
    expect(runsCalls()).toEqual(["/admin/moe/bench/runs?limit=50"]);

    fireEvent.click(await screen.findByRole("button", { name: "Show older" }));
    await waitFor(() => expect(within(picker).getByText(/question 52 /)).toBeTruthy());

    const oldest = page(0, RUNS_PAGE)[RUNS_PAGE - 1]!.startedAt;
    expect(runsCalls()[1]).toBe(
      `/admin/moe/bench/runs?limit=50&before=${encodeURIComponent(oldest)}`
    );
    // 50 + 3 new: the boundary run is not listed twice.
    expect(within(picker).getAllByText(/question 49 /)).toHaveLength(1);
    expect(picker.querySelectorAll("option")).toHaveLength(1 + RUNS_PAGE + 3);
    // A short page was the end.
    expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
  });

  it("offers nothing older when the first page is short", async () => {
    apiFetchImpl.mockImplementation((path: string) =>
      path.startsWith("/admin/moe/bench/runs?")
        ? Promise.resolve({ traceOn: true, runs: page(0, 3) })
        : path === "/admin/moe/bench/sets"
          ? Promise.resolve({ sets: [] })
          : Promise.resolve({ batches: [] })
    );
    render(<MoeBenchPage />);
    fireEvent.click(screen.getByText("Runs", { selector: '[role="tab"]' }));
    const picker = await screen.findByLabelText("Runs");
    await waitFor(() => expect(within(picker).getByText(/question 0 /)).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
  });
});
