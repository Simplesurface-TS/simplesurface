// @vitest-environment jsdom

/**
 * The suggestion engine on the web side: GET /moe/suggestions and POST /moe/suggestions/refresh (built on
 * feat/suggest-engine; mocked here). "fixed", any failure (a 404 while the engine isn't deployed) or no usable
 * chip all mean the fixed PROMPT_SETS, rotating on refresh, exactly as Home always did.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const apiFetchImpl = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({
  apiFetch: (path: string, init?: RequestInit) => apiFetchImpl(path, init),
}));

import {
  FIRST_ANSWER_WAIT_MS,
  NO_NEW_IDEAS,
  NOTICE_MS,
  fetchSuggestions,
  forgetSuggestionRequests,
  forgetSuggestionState,
  topUpChips,
  parseSuggestions,
  readCachedChips,
  usePromptChips,
  writeCachedChips,
} from "./suggestions";
import { PROMPT_SETS } from "./home-copy";

const MODEL = [
  {
    kind: "explore",
    text: "Who makes heat pumps in Wales?",
    fill: "Who makes heat pumps in Wales, and how many?",
  },
  { kind: "slides", text: "Kerala tourism, 2026", fill: "Slides on Kerala tourism in 2026." },
  {
    kind: "spreadsheet",
    text: "Rice prices by state",
    fill: "A spreadsheet of rice prices by state, monthly.",
  },
] as const;
const MORE = [
  {
    kind: "compare",
    text: "Two ports, side by side",
    fill: "Compare Kochi and Chennai ports side by side.",
  },
  {
    kind: "sources",
    text: "Find port volume data",
    fill: "Find sources for port volumes since 2022.",
  },
  { kind: "document", text: "A port brief", fill: "A brief on Indian ports for a shipping line." },
] as const;
const notFound = () => Object.assign(new Error("HTTP 404"), { status: 404 });

beforeEach(() => {
  forgetSuggestionRequests();
  apiFetchImpl.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("parseSuggestions", () => {
  it("takes the engine's chips when it answered from the model", () => {
    expect(parseSuggestions({ chips: MODEL, source: "model" })).toEqual(MODEL);
  });
  it("means the fixed sets for 'fixed', whatever the reason", () => {
    for (const reason of ["first_visit", "no_balance", "disabled", "failed"]) {
      expect(parseSuggestions({ chips: MODEL, source: "fixed", reason })).toBeNull();
    }
  });
  it("drops chips it can't show, and falls back when none are left", () => {
    const mixed = [
      { kind: "poem", text: "x", fill: "y" },
      { kind: "explore", text: " ", fill: "y" },
      MODEL[0],
    ];
    expect(parseSuggestions({ chips: mixed, source: "model" })).toEqual([MODEL[0]]);
    expect(
      parseSuggestions({ chips: [{ kind: "poem", text: "x", fill: "y" }], source: "model" })
    ).toBeNull();
    expect(parseSuggestions(null)).toBeNull();
    expect(parseSuggestions({ source: "model" })).toBeNull();
  });
  it("keeps a chip's workspace (Home) and the continue kind", () => {
    const chip = {
      kind: "continue",
      text: "Continue research on Kerala tourism",
      fill: "Continue the Kerala tourism research.",
      workspaceId: "w1",
    };
    expect(parseSuggestions({ chips: [chip], source: "model" })).toEqual([chip]);
    expect(
      parseSuggestions({ chips: [{ ...chip, workspaceId: 7 }], source: "model" })![0]
    ).not.toHaveProperty("workspaceId");
  });
});

describe("the last set kept in this browser", () => {
  it("is read back per user and place; no scope, no copy", () => {
    writeCachedChips("u1", "home", null, [...MODEL]);
    expect(readCachedChips("u1", "home")).toEqual(MODEL);
    expect(readCachedChips("u2", "home")).toBeNull();
    expect(readCachedChips("u1", "workspace", "w1")).toBeNull();
    expect(readCachedChips(null, "home")).toBeNull();
    localStorage.clear();
  });
});

describe("fetchSuggestions", () => {
  it("asks for Home, and for a workspace by id", async () => {
    apiFetchImpl.mockResolvedValue({ chips: MODEL, source: "model" });
    await fetchSuggestions("home");
    await fetchSuggestions("workspace", "3f1c-uuid");
    expect(apiFetchImpl.mock.calls.map((c) => c[0])).toEqual([
      "/moe/suggestions?where=home",
      "/moe/suggestions?where=workspace&workspaceId=3f1c-uuid",
    ]);
  });
  it("a failed request (a 404 here) quietly means the fixed sets", async () => {
    apiFetchImpl.mockRejectedValue(notFound());
    await expect(fetchSuggestions("home")).resolves.toEqual({ chips: null, clear: false });
  });
});

describe("usePromptChips", () => {
  it("fixed: shows the first fixed set, and refresh rotates the sets without asking the engine", async () => {
    apiFetchImpl.mockRejectedValue(notFound());
    const { result } = renderHook(() => usePromptChips({ where: "home" }));
    expect(result.current.ready).toBe(false);
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.chips).toEqual(PROMPT_SETS[0]);
    act(() => result.current.refresh());
    expect(result.current.chips).toEqual(PROMPT_SETS[1]);
    expect(apiFetchImpl).toHaveBeenCalledTimes(1);
  });

  it("model: shows the engine's chips; refresh posts what was shown and shows the new ones", async () => {
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path === "/moe/suggestions/refresh") return { chips: MORE, source: "model" };
      return { chips: MODEL, source: "model", generatedAt: "2026-10-21T10:00:00Z" };
    });
    const { result } = renderHook(() => usePromptChips({ where: "workspace", workspaceId: "w1" }));
    await waitFor(() => expect(result.current.chips).toEqual(MODEL));
    act(() => result.current.refresh());
    expect(result.current.refreshing).toBe(true);
    await waitFor(() => expect(result.current.chips).toEqual(MORE));
    expect(result.current.refreshing).toBe(false);
    const [, init] = apiFetchImpl.mock.calls.find((c) => c[0] === "/moe/suggestions/refresh")!;
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      where: "workspace",
      workspaceId: "w1",
      shown: MODEL.map((c) => c.text),
    });
  });

  it("a refresh with nothing new keeps the engine's chips and says so quietly for a moment", async () => {
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path === "/moe/suggestions/refresh")
        return { chips: [], source: "fixed", reason: "failed" };
      return { chips: MODEL, source: "model" };
    });
    const { result } = renderHook(() => usePromptChips({ where: "home" }));
    await waitFor(() => expect(result.current.chips).toEqual(MODEL));
    vi.useFakeTimers();
    await act(async () => {
      result.current.refresh(["Who makes heat pumps in Wales?"]);
    });
    // Not the example sets: the chips the analyst was looking at stay.
    expect(result.current.chips).toEqual(MODEL);
    expect(result.current.notice).toBe(NO_NEW_IDEAS);
    const [, init] = apiFetchImpl.mock.calls.find((c) => c[0] === "/moe/suggestions/refresh")!;
    expect(JSON.parse(init.body)).toEqual({
      where: "home",
      shown: ["Who makes heat pumps in Wales?"],
    });
    act(() => {
      vi.advanceTimersByTime(NOTICE_MS);
    });
    expect(result.current.notice).toBeNull();
    expect(result.current.chips).toEqual(MODEL);
  });

  it("a refresh that fails also keeps the engine's chips", async () => {
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path === "/moe/suggestions/refresh") throw new Error("HTTP 500");
      return { chips: MODEL, source: "model" };
    });
    const { result } = renderHook(() => usePromptChips({ where: "home" }));
    await waitFor(() => expect(result.current.chips).toEqual(MODEL));
    await act(async () => {
      result.current.refresh();
    });
    await waitFor(() => expect(result.current.notice).toBe(NO_NEW_IDEAS));
    expect(result.current.chips).toEqual(MODEL);
  });

  it("waits up to 8 s for the first answer before the fixed sets show", async () => {
    vi.useFakeTimers();
    apiFetchImpl.mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(() => usePromptChips({ where: "home" }));
    expect(FIRST_ANSWER_WAIT_MS).toBe(8000);
    await act(async () => {
      vi.advanceTimersByTime(FIRST_ANSWER_WAIT_MS - 1);
    });
    expect(result.current.ready).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.ready).toBe(true);
    expect(result.current.chips).toEqual(PROMPT_SETS[0]);
  });

  it("a late answer is swapped in when it arrives (nothing picked yet), not thrown away", async () => {
    vi.useFakeTimers();
    let answer: (v: unknown) => void = () => {};
    apiFetchImpl.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const { result } = renderHook(() => usePromptChips({ where: "home" }));
    await act(async () => {
      vi.advanceTimersByTime(FIRST_ANSWER_WAIT_MS);
    });
    expect(result.current.chips).toEqual(PROMPT_SETS[0]);
    await act(async () => {
      answer({ chips: MODEL, source: "model" });
    });
    expect(result.current.chips).toEqual(MODEL);
  });

  it("a late answer after a pick is kept for the next refresh press, which shows it without asking again", async () => {
    vi.useFakeTimers();
    let answer: (v: unknown) => void = () => {};
    apiFetchImpl.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const { result } = renderHook(() => usePromptChips({ where: "home" }));
    await act(async () => {
      vi.advanceTimersByTime(FIRST_ANSWER_WAIT_MS);
    });
    act(() => result.current.notePicked());
    await act(async () => {
      answer({ chips: MODEL, source: "model" });
    });
    expect(result.current.chips).toEqual(PROMPT_SETS[0]);
    act(() => result.current.refresh());
    expect(result.current.chips).toEqual(MODEL);
    expect(apiFetchImpl).toHaveBeenCalledTimes(1);
  });

  it("exactly one GET per open, StrictMode's double effects included", async () => {
    apiFetchImpl.mockResolvedValue({ chips: MODEL, source: "model" });
    const { result } = renderHook(() => usePromptChips({ where: "workspace", workspaceId: "w1" }), {
      reactStrictMode: true,
    });
    await waitFor(() => expect(result.current.chips).toEqual(MODEL));
    expect(apiFetchImpl).toHaveBeenCalledTimes(1);
  });

  it("a change key that only becomes known during the load is a baseline, not a change", async () => {
    apiFetchImpl.mockResolvedValue({ chips: MODEL, source: "model" });
    const { result, rerender } = renderHook(
      ({ key }: { key: string | null }) =>
        usePromptChips({ where: "workspace", workspaceId: "w1", refetchKey: key }),
      { initialProps: { key: null as string | null } }
    );
    await waitFor(() => expect(result.current.chips).toEqual(MODEL));
    rerender({ key: "0:|d1@1" });
    await new Promise((r) => setTimeout(r, 20));
    expect(apiFetchImpl).toHaveBeenCalledTimes(1);
    rerender({ key: "1:2026|d1@1" });
    await waitFor(() => expect(apiFetchImpl).toHaveBeenCalledTimes(2));
  });

  it("asks again when the workspace changes (an answer finished, a document was made or saved)", async () => {
    apiFetchImpl.mockResolvedValueOnce({ chips: MODEL, source: "model" });
    apiFetchImpl.mockResolvedValueOnce({ chips: MORE, source: "model" });
    const { result, rerender } = renderHook(
      ({ key }: { key: string | null }) =>
        usePromptChips({ where: "workspace", workspaceId: "w1", refetchKey: key }),
      { initialProps: { key: "a" as string | null } }
    );
    await waitFor(() => expect(result.current.chips).toEqual(MODEL));
    rerender({ key: "b" });
    await waitFor(() => expect(result.current.chips).toEqual(MORE));
    expect(apiFetchImpl).toHaveBeenCalledTimes(2);
  });

  it("waits for the session before asking", async () => {
    const { result, rerender } = renderHook(
      ({ on }) => usePromptChips({ where: "home", enabled: on }),
      {
        initialProps: { on: false },
      }
    );
    expect(apiFetchImpl).not.toHaveBeenCalled();
    expect(result.current.ready).toBe(false);
    apiFetchImpl.mockResolvedValue({ chips: MODEL, source: "model" });
    rerender({ on: true });
    await waitFor(() => expect(result.current.chips).toEqual(MODEL));
  });

  it("a model answer with 1 or 2 chips is topped up to 3 from the fixed set, no repeats; refresh sends all 3", async () => {
    const one = [MODEL[0]];
    const dup = { ...PROMPT_SETS[0]![0]!, kind: "explore" as const };
    apiFetchImpl.mockImplementation(async (path: string) => {
      if (path === "/moe/suggestions/refresh") return { chips: MORE, source: "model" };
      return { chips: [...one, dup], source: "model" };
    });
    const { result } = renderHook(() => usePromptChips({ where: "workspace", workspaceId: "w1" }));
    await waitFor(() => expect(result.current.chips[0]).toEqual(MODEL[0]));
    // The engine's two (one of them the same as a fixed chip), then fixed chips not already there.
    expect(result.current.chips).toEqual([MODEL[0], dup, PROMPT_SETS[0]![1]]);
    expect(new Set(result.current.chips.map((c) => c.text)).size).toBe(3);
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.chips).toEqual(MORE));
    const [, init] = apiFetchImpl.mock.calls.find((c) => c[0] === "/moe/suggestions/refresh")!;
    expect(JSON.parse(init.body).shown).toEqual([
      MODEL[0].text,
      dup.text,
      PROMPT_SETS[0]![1]!.text,
    ]);
  });
});

describe("topUpChips", () => {
  it("one engine chip becomes three, the rest from the fixed set", () => {
    const chips = topUpChips([MODEL[0]], 0);
    expect(chips).toEqual([MODEL[0], PROMPT_SETS[0]![0], PROMPT_SETS[0]![1]]);
  });
  it("three engine chips stay as they are", () => {
    expect(topUpChips(MODEL, 0)).toEqual(MODEL);
  });
});

describe("kept chips are never left standing (22 Oct)", () => {
  afterEach(() => localStorage.clear());

  it("a full load before the user id is known still paints the last Home set", () => {
    writeCachedChips("u1", "home", null, [...MODEL]);
    apiFetchImpl.mockImplementation(() => new Promise(() => {}));
    const seen: boolean[] = [];
    const { result } = renderHook(() => {
      const state = usePromptChips({ where: "home", cacheScope: null });
      seen.push(state.ready);
      return state;
    });
    expect(seen[0]).toBe(true);
    expect(result.current.chips).toEqual(MODEL);
  });

  it("a full load paints the kept set on the first render, before the GET returns", () => {
    writeCachedChips("u1", "home", null, [...MODEL]);
    apiFetchImpl.mockImplementation(() => new Promise(() => {}));
    const seen: boolean[] = [];
    renderHook(() => {
      const state = usePromptChips({ where: "home", cacheScope: "u1" });
      seen.push(state.ready);
      return state;
    });
    expect(seen[0]).toBe(true);
  });

  it("the GET answers fixed while kept chips show: the fixed set replaces them and the copy is forgotten", async () => {
    writeCachedChips("u1", "home", null, [...MODEL]);
    let answer: (v: unknown) => void = () => {};
    apiFetchImpl.mockImplementation(() => new Promise((r) => (answer = r)));
    const { result } = renderHook(() => usePromptChips({ where: "home", cacheScope: "u1" }));
    expect(result.current.ready).toBe(true);
    expect(result.current.chips).toEqual(MODEL);
    await act(async () => {
      answer({ chips: [], source: "fixed", reason: "first_visit" });
    });
    expect(result.current.chips).toEqual(PROMPT_SETS[0]);
    expect(readCachedChips("u1", "home")).toBeNull();
  });

  it("review H1: the GET fails (model failure or timeout) while kept chips show: they stay, and stay kept", async () => {
    writeCachedChips("u1", "home", null, [...MODEL]);
    let answer: (v: unknown) => void = () => {};
    apiFetchImpl.mockImplementation(() => new Promise((r) => (answer = r)));
    const { result } = renderHook(() => usePromptChips({ where: "home", cacheScope: "u1" }));
    await act(async () => {
      answer({ chips: [], source: "fixed", reason: "failed" });
    });
    expect(result.current.chips).toEqual(MODEL);
    expect(readCachedChips("u1", "home")).toEqual(MODEL);
  });

  it("review H1: a request that never reaches the API keeps the kept chips too", async () => {
    writeCachedChips("u1", "home", null, [...MODEL]);
    apiFetchImpl.mockRejectedValue(new Error("network"));
    const { result } = renderHook(() => usePromptChips({ where: "home", cacheScope: "u1" }));
    await waitFor(() => expect(apiFetchImpl).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current.chips).toEqual(MODEL);
    expect(readCachedChips("u1", "home")).toEqual(MODEL);
  });

  it("a refresh answered no_balance before the GET came back: the fixed set replaces the kept chips, no notice", async () => {
    writeCachedChips("u1", "home", null, [...MODEL]);
    apiFetchImpl.mockImplementation((path: string) =>
      path === "/moe/suggestions/refresh"
        ? Promise.resolve({ chips: [], source: "fixed", reason: "no_balance" })
        : new Promise(() => {})
    );
    const { result } = renderHook(() => usePromptChips({ where: "home", cacheScope: "u1" }));
    expect(result.current.chips).toEqual(MODEL);
    await act(async () => {
      result.current.refresh();
    });
    await waitFor(() => expect(result.current.chips).toEqual(PROMPT_SETS[0]));
    expect(result.current.notice).toBeNull();
    expect(readCachedChips("u1", "home")).toBeNull();
  });

  it("`keep` drops a chip before it shows, and the set is topped up to three", () => {
    const gone = { ...MODEL[0], workspaceId: "w-gone" };
    writeCachedChips("u1", "home", null, [gone, MODEL[1], MODEL[2]]);
    apiFetchImpl.mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(() =>
      usePromptChips({
        where: "home",
        cacheScope: "u1",
        keep: (c) => c.workspaceId !== "w-gone",
      })
    );
    expect(result.current.chips).toHaveLength(3);
    expect(result.current.chips.map((c) => c.text)).not.toContain(gone.text);
    expect(result.current.chips.slice(0, 2)).toEqual([MODEL[1], MODEL[2]]);
  });
});

describe("requests and kept chips per account (review L5)", () => {
  afterEach(() => localStorage.clear());

  it("a GET in flight for one account is never shared with another", async () => {
    let calls = 0;
    apiFetchImpl.mockImplementation(() => {
      calls++;
      return new Promise(() => {});
    });
    void fetchSuggestions("home", null, "u1");
    void fetchSuggestions("home", null, "u1");
    void fetchSuggestions("home", null, "u2");
    expect(calls).toBe(2);
  });

  it("sign-out forgets every kept set and every request in flight", () => {
    writeCachedChips("u1", "home", null, [...MODEL]);
    writeCachedChips("u1", "workspace", "w1", [...MODEL]);
    localStorage.setItem("something-else", "1");
    forgetSuggestionState();
    expect(readCachedChips("u1", "home")).toBeNull();
    expect(readCachedChips("u1", "workspace", "w1")).toBeNull();
    expect(localStorage.getItem("something-else")).toBe("1");
  });
});
