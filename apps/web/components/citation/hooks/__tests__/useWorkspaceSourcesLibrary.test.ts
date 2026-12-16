// @vitest-environment jsdom

/**
 * `useWorkspaceSourcesLibrary` — malformed `/workspaces/:id/sources?saved=true`
 * response guard (CPO ruling on #725, 2026-07-18). `res.rows` used to flow
 * straight into state with no validation. Retrofitted onto the shared
 * `expectArray` guard, same shape as `useAllWorkspaceSources`.
 */

import { describe, expect, it, beforeEach, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

const reportMalformedResponseMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/malformed-response-anomaly", () => ({
  reportMalformedResponse: reportMalformedResponseMock,
}));

vi.mock("@/lib/workspace-store", () => ({
  useWorkspaceStore: (selector: (s: { sourcesLibraryVersion: number }) => unknown) =>
    selector({ sourcesLibraryVersion: 0 }),
}));

import { useWorkspaceSourcesLibrary } from "../useWorkspaceSourcesLibrary";

beforeEach(() => {
  apiFetchMock.mockReset();
  reportMalformedResponseMock.mockReset();
});

describe("useWorkspaceSourcesLibrary", () => {
  it("populates rows on a well-formed response, no anomaly reported", async () => {
    const rows = [{ id: "s1" }];
    apiFetchMock.mockResolvedValueOnce({ rows });

    const { result } = renderHook(() => useWorkspaceSourcesLibrary("ws-1"));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.rows).toEqual(rows);
    expect(reportMalformedResponseMock).not.toHaveBeenCalled();
  });

  it("degrades to [] (not undefined) and reports an anomaly when `rows` is missing", async () => {
    apiFetchMock.mockResolvedValueOnce({});

    const { result } = renderHook(() => useWorkspaceSourcesLibrary("ws-1"));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.rows).toEqual([]);
    expect(reportMalformedResponseMock).toHaveBeenCalledWith({
      endpoint: "/workspaces/ws-1/sources?saved=true",
      field: "rows",
      rawKeys: [],
    });
  });
});
