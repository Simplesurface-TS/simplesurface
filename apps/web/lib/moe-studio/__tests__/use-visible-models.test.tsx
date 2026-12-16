// @vitest-environment jsdom

/**
 * `useVisibleModels` — malformed `/api/models` response guard.
 *
 * `apiFetch<ListModelsResponse>`'s generic is a compile-time assertion
 * only; the hook must not trust it blindly. Retrofitted (CPO ruling on
 * #725, 2026-07-18) onto the shared `expectArray` guard — this file pins
 * that the hook WIRES `expectArray` correctly (right field, right
 * endpoint, uses its return value); `expectArray`'s own degrade-and-report
 * behavior is unit-tested directly in `expect-array.test.ts`.
 */

import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const expectArrayMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/expect-array", () => ({
  expectArray: (...args: unknown[]) => expectArrayMock(...args),
}));

const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

import { useVisibleModels } from "../use-visible-models";

beforeEach(() => {
  apiFetchMock.mockReset();
  expectArrayMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useVisibleModels", () => {
  it("populates models from expectArray's return value", async () => {
    const models = [{ id: "m1", displayName: "M1", provider: "p", isDefault: true }];
    const res = { models };
    apiFetchMock.mockResolvedValueOnce(res);
    expectArrayMock.mockReturnValueOnce(models);
    const { result } = renderHook(() => useVisibleModels());

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.models).toEqual(models);
    expect(expectArrayMock).toHaveBeenCalledWith(res, "models", { endpoint: "/api/models" });
  });

  it("degrades to [] when expectArray reports a malformed response", async () => {
    apiFetchMock.mockResolvedValueOnce({});
    expectArrayMock.mockReturnValueOnce([]);
    const { result } = renderHook(() => useVisibleModels());

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.models).toEqual([]);
    expect(expectArrayMock).toHaveBeenCalledWith({}, "models", { endpoint: "/api/models" });
  });
});
