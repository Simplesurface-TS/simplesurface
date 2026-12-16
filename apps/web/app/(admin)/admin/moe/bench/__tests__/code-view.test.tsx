// @vitest-environment jsdom

/**
 * The Code tab (NEEDS API 4): each code slot's source, read-only, from GET /admin/moe/bench/code; the slot's lines (or
 * a window from its anchor) first, the whole file on demand, with line numbers and the build it came from.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { MoeSlot } from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

import { ANCHOR_WINDOW, CodeSlots, slotRange } from "../code-view";

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

const file = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);
const slot = (extra: Partial<MoeSlot>): MoeSlot => ({
  id: "code:x",
  kind: "code",
  fence: "scaffold",
  label: "The thing",
  path: "apps/api/src/moe-next/x.ts",
  ...extra,
});

describe("slotRange", () => {
  it("takes the registry's lines, else a window from the anchor, else the top", () => {
    const lines = file(200);
    expect(slotRange({ lines: [10, 20] }, lines)).toEqual([10, 20]);
    expect(slotRange({ anchor: "line 100" }, lines)).toEqual([100, 100 + ANCHOR_WINDOW - 1]);
    expect(slotRange({ anchor: "line 190" }, lines)).toEqual([190, 200]);
    expect(slotRange({ anchor: "not there" }, lines)).toEqual([1, ANCHOR_WINDOW]);
  });
});

describe("CodeSlots", () => {
  it("shows the slot's lines with numbers and the build, then the whole file", async () => {
    apiFetchImpl.mockResolvedValue({
      path: "apps/api/src/moe-next/a.ts",
      commit: "abc1234",
      source: "bundle",
      total: 100,
      from: 1,
      to: 100,
      lines: file(100),
    });
    render(<CodeSlots slots={[slot({ path: "apps/api/src/moe-next/a.ts", lines: [3, 5] })]} />);
    const pre = await screen.findByTestId("code-view");
    expect(apiFetchImpl).toHaveBeenCalledWith(
      "/admin/moe/bench/code?path=apps%2Fapi%2Fsrc%2Fmoe-next%2Fa.ts",
      undefined
    );
    expect(pre.textContent).toBe("3line 34line 45line 5");
    expect(screen.getByText(/deployed build · commit abc1234 · lines 3–5 of 100/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Whole file" }));
    expect(screen.getByTestId("code-view").textContent).toContain("100line 100");
  });

  it("says when the build has no such file, and lists only code slots", async () => {
    apiFetchImpl.mockRejectedValue(Object.assign(new Error("HTTP 404"), { status: 404 }));
    render(
      <CodeSlots
        slots={[
          slot({ path: "apps/api/src/moe-next/b.ts" }),
          { ...slot({}), id: "prompt:p", kind: "prompt", fence: "content" },
        ]}
      />
    );
    await waitFor(() =>
      expect(screen.getByText("This file is not in the deployed build's code view.")).toBeTruthy()
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("a node with no code slot says so", () => {
    render(<CodeSlots slots={[]} />);
    expect(screen.getByText("No code slot on this node.")).toBeTruthy();
  });
});
