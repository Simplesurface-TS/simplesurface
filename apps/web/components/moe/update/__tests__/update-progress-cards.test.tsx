// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { UpdateWorkingCard } from "../update-progress-cards";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const LABEL = "Making a DOCX file from 'Cold chain India'…";

describe("UpdateWorkingCard", () => {
  it("shows the stage alone: no seconds counting up, and no 'taking longer' without recent runs to go on", () => {
    vi.useFakeTimers();
    render(<UpdateWorkingCard label={LABEL} />);
    const card = screen.getByTestId("update-working");
    expect(card.textContent).toBe(LABEL);
    act(() => void vi.advanceTimersByTime(10 * 60_000));
    expect(card.textContent).toBe(LABEL);
    expect(card.textContent).not.toMatch(/\d+s|longer than usual/);
  });
});
