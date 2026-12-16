// @vitest-environment jsdom

/**
 * The bench's help (the ease pass): the guided tour steps through, Show me switches the bench, Done closes it; the
 * seen-flag lives in localStorage and a page without storage still works (the tour just never opens by itself).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { TOUR_COPY, TOUR_SEEN_KEY, TOUR_STEPS, markTourSeen, tourSeen } from "../bench-help";
import { BenchTour, HereLine } from "../bench-tour";

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const step = () => screen.getByTestId("tour-step").textContent;

describe("BenchTour", () => {
  it("steps forward and back, shows a step on the bench, and closes on Done", () => {
    const onShow = vi.fn();
    const onClose = vi.fn();
    render(<BenchTour onShow={onShow} onClose={onClose} />);
    expect(screen.getByRole("region", { name: TOUR_COPY.title })).toBeTruthy();
    expect(step()).toBe(`1 of ${TOUR_STEPS.length}`);
    expect(screen.getByTestId("tour-title").textContent).toBe(TOUR_STEPS[0]!.title);
    expect(
      (screen.getByRole("button", { name: TOUR_COPY.back }) as HTMLButtonElement).disabled
    ).toBe(true);

    fireEvent.click(screen.getByTestId("tour-show"));
    expect(onShow).toHaveBeenCalledWith({ mode: "watch", tab: "Map" });

    fireEvent.click(screen.getByRole("button", { name: TOUR_COPY.next }));
    expect(step()).toBe(`2 of ${TOUR_STEPS.length}`);
    fireEvent.click(screen.getByRole("button", { name: TOUR_COPY.back }));
    expect(step()).toBe(`1 of ${TOUR_STEPS.length}`);

    for (let i = 1; i < TOUR_STEPS.length; i++)
      fireEvent.click(screen.getByRole("button", { name: TOUR_COPY.next }));
    expect(step()).toBe(`${TOUR_STEPS.length} of ${TOUR_STEPS.length}`);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: TOUR_COPY.done }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes from its close button", () => {
    const onClose = vi.fn();
    render(<BenchTour onShow={vi.fn()} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: TOUR_COPY.close }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("the tour's seen-flag", () => {
  it("is unset on a first visit and set once marked", () => {
    expect(tourSeen()).toBe(false);
    markTourSeen();
    expect(window.localStorage.getItem(TOUR_SEEN_KEY)).toBe("1");
    expect(tourSeen()).toBe(true);
  });

  it("reads as seen (never nags) and marks nothing when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(tourSeen()).toBe(true);
    expect(() => markTourSeen()).not.toThrow();
  });
});

describe("HereLine", () => {
  it("says what you can do on the screen", () => {
    render(<HereLine id="versions" />);
    expect(screen.getByTestId("here-versions").textContent).toMatch(/roll back/);
  });
});
