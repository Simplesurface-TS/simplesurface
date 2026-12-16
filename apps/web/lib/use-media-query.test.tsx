// @vitest-environment jsdom

/** Review N-12 — the media-query hook subscribes once, not on every render. */

import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useMediaQuery } from "./use-media-query";

describe("useMediaQuery", () => {
  it("subscribes once across re-renders and reads the current match", () => {
    const add = vi.fn();
    const remove = vi.fn();
    window.matchMedia = ((query: string) => ({
      matches: query === "(max-width: 767px)",
      media: query,
      addEventListener: add,
      removeEventListener: remove,
    })) as unknown as typeof window.matchMedia;
    const { result, rerender } = renderHook(() => useMediaQuery("(max-width: 767px)"));
    rerender();
    rerender();
    expect(result.current).toBe(true);
    expect(add).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });
});
