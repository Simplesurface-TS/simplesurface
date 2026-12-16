// @vitest-environment jsdom

/**
 * `expectArray` — the shared response-shape guard (CPO ruling on #725,
 * 2026-07-18). Pins: a well-formed array field passes through unchanged; a
 * missing or non-array field degrades to `[]` and reports exactly once,
 * with the correct endpoint/field/rawKeys.
 */

import { describe, expect, it, beforeEach, vi } from "vitest";

const reportMalformedResponseMock = vi.hoisted(() => vi.fn());
vi.mock("../malformed-response-anomaly", () => ({
  reportMalformedResponse: reportMalformedResponseMock,
}));

import { expectArray } from "../expect-array";

beforeEach(() => {
  reportMalformedResponseMock.mockReset();
});

describe("expectArray", () => {
  it("passes a well-formed array through unchanged, no anomaly reported", () => {
    const models = [{ id: "m1" }];
    const result = expectArray({ models }, "models", { endpoint: "/api/models" });

    expect(result).toBe(models);
    expect(reportMalformedResponseMock).not.toHaveBeenCalled();
  });

  it("degrades to [] and reports when the field is missing", () => {
    const result = expectArray({}, "models", { endpoint: "/api/models" });

    expect(result).toEqual([]);
    expect(reportMalformedResponseMock).toHaveBeenCalledTimes(1);
    expect(reportMalformedResponseMock).toHaveBeenCalledWith({
      endpoint: "/api/models",
      field: "models",
      rawKeys: [],
    });
  });

  it("degrades to [] and reports when the field is not an array", () => {
    const result = expectArray({ models: "not-an-array" }, "models", { endpoint: "/api/models" });

    expect(result).toEqual([]);
    expect(reportMalformedResponseMock).toHaveBeenCalledTimes(1);
    expect(reportMalformedResponseMock).toHaveBeenCalledWith({
      endpoint: "/api/models",
      field: "models",
      rawKeys: ["models"],
    });
  });

  it("degrades to [] when the response itself is null/undefined", () => {
    expect(expectArray(null, "models", { endpoint: "/api/models" })).toEqual([]);
    expect(expectArray(undefined, "models", { endpoint: "/api/models" })).toEqual([]);
    expect(reportMalformedResponseMock).toHaveBeenCalledTimes(2);
    expect(reportMalformedResponseMock).toHaveBeenNthCalledWith(1, {
      endpoint: "/api/models",
      field: "models",
      rawKeys: [],
    });
  });

  it("labels the anomaly with the caller's own endpoint and field, not a shared default", () => {
    expectArray({ agents: null }, "agents", { endpoint: "/api/agents" });

    expect(reportMalformedResponseMock).toHaveBeenCalledWith({
      endpoint: "/api/agents",
      field: "agents",
      rawKeys: ["agents"],
    });
  });
});
