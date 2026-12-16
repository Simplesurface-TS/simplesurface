// @vitest-environment jsdom

/**
 * The content store's minors from the stage-3 walk: the publish dialog's plural, an eval that both arms fail the same
 * way never reads as a lone failure, and an editor whose draft is discarded elsewhere drops the discarded text.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import type { ContentKeyRow, EvalResponse, EvalResultRow } from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

import { useContentStore } from "@/lib/moe-bench/content-api";
import { ContentEditor } from "../content-editor";
import { PUBLISH_COPY, evalArms } from "../publish-dialog";
import { TESTS_COPY, checkTotals } from "../tests-evals-panel";

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

const ROLE = "prompt:agent.MOE_ROLE";

function row(extra: Partial<ContentKeyRow> = {}): ContentKeyRow {
  return {
    key: ROLE,
    kind: "prompt",
    label: "Moe's role",
    value: "text",
    slots: [{ nodeId: "skill.role", slotId: "prompt:moe-role" }],
    default: "You are Moe.",
    live: null,
    liveHash: "h",
    liveVersion: 41,
    defaultDrift: false,
    ...extra,
  } as ContentKeyRow;
}

const draft = (value: unknown) => ({
  value,
  baseVersion: 41,
  baseHash: null,
  changedLive: false,
  tests: [{ id: "not_empty", ok: false, why: "Empty text" }],
  updatedAt: "2026-10-20T10:00:00.000Z",
});

describe("publish dialog copy", () => {
  it("agrees with one change and with several", () => {
    expect(PUBLISH_COPY.body(1)).toBe("Publish 1 change to live. Every user's next turn uses it.");
    expect(PUBLISH_COPY.body(2)).toBe(
      "Publish 2 changes to live. Every user's next turn uses them."
    );
  });
});

describe("an eval both arms fail the same way", () => {
  const result = (arm: "draft" | "live", checks: [string, boolean][]) =>
    ({
      arm,
      item: 0,
      turn: 0,
      passed: checks.every(([, p]) => p),
      checks: checks.map(([id, passed]) => ({ id, passed })),
      reply: "",
      draftApplied: arm === "draft",
      contentVersion: 0,
    }) as unknown as EvalResultRow;
  const checks: [string, boolean][] = [
    ["a", true],
    ["b", true],
    ["c", true],
    ["d", true],
    ["e", true],
    ["point_first", false],
  ];
  const ev = {
    mode: "both",
    results: [result("live", checks), result("draft", checks)],
    summary: { live: { passed: 0, total: 1 }, draft: { passed: 0, total: 1 }, usd: 0.013 },
  } as unknown as EvalResponse;

  it("shows each arm's checks, and that they match", () => {
    expect(checkTotals(ev)).toEqual({
      live: { passed: 5, total: 6 },
      draft: { passed: 5, total: 6 },
    });
    expect(TESTS_COPY.summary(ev)).toBe(
      "live 5 of 6 checks → draft 5 of 6 checks · same on both · $0.013"
    );
  });

  it("leaves out rows that ran on the wrong content, and says when there are no checks", () => {
    const wrong = { ...result("draft", [["a", false]]), draftApplied: false } as EvalResultRow;
    expect(checkTotals({ ...ev, results: [...ev.results, wrong] }).draft).toEqual({
      passed: 5,
      total: 6,
    });
    const none = {
      mode: "vs_recording",
      results: [],
      summary: ev.summary,
    } as unknown as EvalResponse;
    expect(TESTS_COPY.summary(none)).toBe("draft no checks · $0.013");
    expect(evalArms({ live: null, draft: { passed: 0, total: 0 } }, "checks")).toBe("no checks");
  });

  it("names the unit of the stored turn counts and says when the arms match", () => {
    expect(PUBLISH_COPY.evals(ev.summary, false)).toBe(
      "Evals: live 0 of 1 → draft 0 of 1 turns pass every check · same on both"
    );
    expect(PUBLISH_COPY.evals(ev.summary, false, checkTotals(ev))).toBe(
      "Evals: live 5 of 6 → draft 5 of 6 checks · same on both"
    );
    expect(evalArms({ live: null, draft: { passed: 1, total: 2 } }, "checks")).toBe(
      "draft 1 of 2 checks"
    );
  });
});

describe("a draft discarded elsewhere", () => {
  it("closes the open editor of that key (Discard in the tray)", async () => {
    apiFetchImpl.mockImplementation(async (path: string) =>
      path.endsWith("/keys") ? { liveVersion: 41, storeOn: true, keys: [row()] } : {}
    );
    const { result } = renderHook(() => useContentStore(true));
    await act(async () => {});
    act(() => result.current.openEditor(ROLE));
    expect(result.current.editor?.key).toBe(ROLE);
    await act(async () => {
      await result.current.discard("prompt:other");
    });
    expect(result.current.editor?.key).toBe(ROLE);
    await act(async () => {
      await result.current.discard(ROLE);
    });
    expect(result.current.editor).toBeNull();
    act(() => result.current.openEditor(ROLE));
    await act(async () => {
      await result.current.discardAll();
    });
    expect(result.current.editor).toBeNull();
  });

  it("puts an editor that stays open back on live, its old test lines gone", () => {
    const store = { save: vi.fn(), discard: vi.fn() };
    const { rerender } = render(<ContentEditor row={row({ draft: draft("") })} store={store} />);
    expect((screen.getByTestId("content-text") as HTMLTextAreaElement).value).toBe("");
    expect(screen.queryByTestId("content-tests")?.textContent ?? "").toContain("Empty text");
    rerender(<ContentEditor row={row()} store={store} />);
    expect((screen.getByTestId("content-text") as HTMLTextAreaElement).value).toBe("You are Moe.");
    expect(screen.queryByTestId("content-tests")?.textContent ?? "").not.toContain("Empty text");
  });
});
