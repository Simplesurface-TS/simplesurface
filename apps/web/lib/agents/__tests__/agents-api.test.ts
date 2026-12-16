// @vitest-environment jsdom

/**
 * `listAgents` — malformed `/api/agents` response guard (CPO ruling on
 * #725, 2026-07-18). `res.agents` used to flow straight into state with no
 * validation — a malformed response left it `undefined`, crashing
 * `moe-ribbon.tsx`'s `agents.find(...)` agent switcher. Retrofitted onto
 * the shared `expectArray` guard, same shape as `useVisibleModels`.
 */

import { describe, expect, it, beforeEach, vi } from "vitest";

const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

const reportMalformedResponseMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/malformed-response-anomaly", () => ({
  reportMalformedResponse: reportMalformedResponseMock,
}));

import { listAgents } from "../agents-api";

beforeEach(() => {
  apiFetchMock.mockReset();
  reportMalformedResponseMock.mockReset();
});

describe("listAgents", () => {
  it("returns the agents array on a well-formed response, no anomaly reported", async () => {
    const agents = [{ id: "a1", name: "Agent 1" }];
    apiFetchMock.mockResolvedValueOnce({ agents });

    const result = await listAgents();

    expect(result).toEqual(agents);
    expect(reportMalformedResponseMock).not.toHaveBeenCalled();
  });

  it("degrades to [] (not undefined) and reports an anomaly when `agents` is missing", async () => {
    apiFetchMock.mockResolvedValueOnce({});

    const result = await listAgents();

    expect(result).toEqual([]);
    expect(reportMalformedResponseMock).toHaveBeenCalledWith({
      endpoint: "/api/agents",
      field: "agents",
      rawKeys: [],
    });
  });

  it("degrades to [] when `agents` is not an array", async () => {
    apiFetchMock.mockResolvedValueOnce({ agents: "not-an-array" });

    const result = await listAgents();

    expect(result).toEqual([]);
    expect(reportMalformedResponseMock).toHaveBeenCalledWith({
      endpoint: "/api/agents",
      field: "agents",
      rawKeys: ["agents"],
    });
  });
});
