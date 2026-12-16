// @vitest-environment jsdom

/** The composer draft belongs to the workspace it was typed in: switching workspace swaps the text, never carries it. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { loadMoeDraft } from "../moe-draft";
import { useMoeDraft } from "../use-moe-draft";

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe("useMoeDraft", () => {
  it("restores this workspace's draft on mount", () => {
    window.localStorage.setItem("blitz:moe-draft:ws-a", "half a thought");
    const { result } = renderHook(({ ws }) => useMoeDraft(ws), { initialProps: { ws: "ws-a" } });
    expect(result.current[0]).toBe("half a thought");
  });

  it("does not carry text typed in one workspace into another", () => {
    const { result, rerender } = renderHook(({ ws }) => useMoeDraft(ws), {
      initialProps: { ws: "ws-a" },
    });
    act(() => result.current[1]("only for A"));
    expect(loadMoeDraft("ws-a")).toBe("only for A");

    rerender({ ws: "ws-b" });
    expect(result.current[0]).toBe("");
    expect(loadMoeDraft("ws-b")).toBe("");
    expect(loadMoeDraft("ws-a")).toBe("only for A");

    act(() => result.current[1]("only for B"));
    rerender({ ws: "ws-a" });
    expect(result.current[0]).toBe("only for A");
    expect(loadMoeDraft("ws-b")).toBe("only for B");
  });
});
