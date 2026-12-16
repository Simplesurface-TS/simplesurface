/**
 * The bench marker on the requests after a turn. While the bench page is up (or has docked a workspace), a filing,
 * an offer made, started, stopped or declined, and the job poll say `bench: true` (the poll as `?bench=1`); anywhere
 * else they are sent exactly as before.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  API_URL: "http://api",
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  getActiveClerkToken: async () => "t",
}));

import {
  apiCreateFileOffer,
  apiDeclineFileOffer,
  apiGetFileJob,
  apiStartFileJob,
  apiStopFileJob,
} from "@/lib/api-files";
import { apiFileThread } from "@/lib/api-filing";
import {
  benchMarker,
  markBenchPage,
  setBenchDockWorkspace,
  setContentMode,
} from "@/lib/moe-bench-dock";

type Call = [string, { method?: string; body?: string } | undefined];
const calls = () => apiFetchImpl.mock.calls as Call[];
const bodyOf = (i: number) => {
  const raw = calls()[i]![1]?.body;
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
};

async function sendAll() {
  await apiFileThread({ threadId: "t" } as never);
  await apiCreateFileOffer({ threadId: "t" } as never);
  await apiStartFileJob({ offerId: "o" } as never);
  await apiStopFileJob("j");
  await apiDeclineFileOffer("o");
  await apiGetFileJob("j");
}

beforeEach(() => {
  apiFetchImpl.mockReset();
  apiFetchImpl.mockResolvedValue({});
});
afterEach(() => {
  setBenchDockWorkspace(null);
  setContentMode("ws-dock", null);
  setContentMode("ws-draft", null);
  setContentMode("ws-live", null);
});

describe("the bench marker", () => {
  it("is on every request after a turn while the bench page is up", async () => {
    const undo = markBenchPage();
    try {
      await sendAll();
    } finally {
      undo();
    }
    for (const i of [0, 1, 2, 3, 4])
      expect(bodyOf(i), calls()[i]![0]).toMatchObject({ bench: true });
    expect(calls()[5]![0]).toBe("/moe/files/jobs/j?bench=1");
  });

  it("is on while a workspace is docked", async () => {
    setBenchDockWorkspace("ws-dock");
    await apiFileThread({ threadId: "t" } as never);
    expect(bodyOf(0)).toMatchObject({ bench: true });
  });

  it("is never sent from the app: the requests are as before", async () => {
    await sendAll();
    for (const i of [0, 1, 2]) expect(bodyOf(i)).not.toHaveProperty("bench");
    // Stop and decline send no body at all, and the poll no query.
    expect(calls()[3]![1]).toEqual({ method: "POST" });
    expect(calls()[4]![1]).toEqual({ method: "POST" });
    expect(calls()[5]![0]).toBe("/moe/files/jobs/j");
  });
});

describe("draft content on the marker", () => {
  it("says content: draft only for a workspace that runs on drafts", () => {
    const undo = markBenchPage();
    try {
      setContentMode("ws-draft", "draft");
      setContentMode("ws-live", "live");
      // A draft request names its workspace: the server applies drafts only in a bench workspace.
      expect(benchMarker("ws-draft")).toEqual({
        bench: true,
        content: "draft",
        workspaceId: "ws-draft",
      });
      // The live arm of an eval never gets the drafts, though the draft arm runs beside it.
      expect(benchMarker("ws-live")).toEqual({ bench: true });
      expect(benchMarker("ws-other")).toEqual({ bench: true });
    } finally {
      undo();
    }
  });

  it("is {} off the bench, whatever a workspace was set to", () => {
    setContentMode("ws-draft", "draft");
    expect(benchMarker("ws-draft")).toEqual({});
    expect(benchMarker()).toEqual({});
  });

  it("the requests after a turn follow the docked workspace's toggle", async () => {
    setBenchDockWorkspace("ws-dock");
    setContentMode("ws-dock", "draft");
    await apiFileThread({ threadId: "t" } as never);
    expect(bodyOf(0)).toMatchObject({ bench: true, content: "draft", workspaceId: "ws-dock" });
    setContentMode("ws-dock", "live");
    await apiFileThread({ threadId: "t" } as never);
    expect(bodyOf(1)).toEqual({ threadId: "t", bench: true });
  });
});
