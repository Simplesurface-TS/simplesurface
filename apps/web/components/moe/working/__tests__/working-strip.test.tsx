// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WorkingStrip } from "../working-strip";
import { applyEstimate, foldWork, startWork, workFromSummary, type WorkState } from "../state";

afterEach(() => cleanup());

const NO_SEARCH = {
  elapsedMs: 4000,
  searches: 0,
  reads: 0,
  sources: 0,
  claims: 0,
  priceUsd: 0,
  charged: true,
  steps: [],
};

describe("WorkingStrip — a finished turn that ran no search", () => {
  it("opens nothing and never says No steps yet", () => {
    render(<WorkingStrip work={workFromSummary(NO_SEARCH)} />);
    expect(screen.getByTestId("moe-working-done").textContent).toBe("Worked 4s");
    fireEvent.click(screen.getByTestId("moe-working-toggle"));
    expect(screen.queryByTestId("moe-working-steps")).toBeNull();
    expect(screen.queryByText("No steps yet.")).toBeNull();
    expect(screen.getByTestId("moe-working-toggle").getAttribute("aria-expanded")).toBe("false");
  });

  it("a turn folded without any step is the same", () => {
    const work: WorkState = foldWork(startWork(1_000), 5_000);
    render(<WorkingStrip work={work} />);
    fireEvent.click(screen.getByTestId("moe-working-toggle"));
    expect(screen.queryByText("No steps yet.")).toBeNull();
  });

  it("a turn with steps still opens them", () => {
    render(
      <WorkingStrip
        work={workFromSummary({
          ...NO_SEARCH,
          reads: 1,
          steps: [{ kind: "read", text: "Read a.com" }],
        })}
      />
    );
    fireEvent.click(screen.getByTestId("moe-working-toggle"));
    expect(screen.getByTestId("moe-working-step").textContent).toBe("Read a.com");
  });
});

describe("WorkingStrip — a live turn never counts up", () => {
  const T0 = Date.UTC(2026, 10, 18, 9, 0, 0);
  const WORDS = {
    under: "under a minute left",
    one: "about a minute left",
    many: "about {{n}} min left",
    hours: "more than an hour left",
    over: "Taking longer than usual · {{stage}}",
    over_plain: "Taking longer than usual",
  };
  afterEach(() => vi.useRealTimers());

  it("shows the Ack and no clock when no recent turns give a time", () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    render(<WorkingStrip work={startWork(T0)} ack="Looking at this…" />);
    expect(screen.getByTestId("moe-working-line").textContent).toBe("Looking at this…");
    expect(screen.queryByTestId("moe-working-counter")).toBeNull();
    act(() => void vi.advanceTimersByTime(120_000));
    expect(screen.getByTestId("moe-working-line").textContent).toBe("Looking at this…");
    expect(screen.queryByTestId("moe-working-counter")).toBeNull();
  });

  it("counts a time left down, then says it is taking longer than usual with the stage", () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const work = applyEstimate(startWork(T0), {
      leftSeconds: 90,
      overSeconds: 130,
      at: new Date(T0).toISOString(),
      words: WORDS,
    });
    render(<WorkingStrip work={work} ack="Looking at this…" />);
    expect(screen.getByTestId("moe-working-counter").textContent).toBe("about 2 min left");
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByTestId("moe-working-counter").textContent).toBe("under a minute left");
    act(() => void vi.advanceTimersByTime(70_000));
    expect(screen.getByTestId("moe-working-line").textContent).toBe(
      "Taking longer than usual · Looking at this…"
    );
    expect(screen.queryByTestId("moe-working-counter")).toBeNull();
  });
});
