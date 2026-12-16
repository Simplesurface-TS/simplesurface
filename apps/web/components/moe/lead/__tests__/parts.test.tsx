// @vitest-environment jsdom

/** Every choice in the chat is a text link (contract §8.1); the picked one is ink-dark, not underlined, with a ✓. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Choices } from "../parts";
import * as styles from "../styles";

afterEach(() => cleanup());

describe("Choices", () => {
  it("are text links on one line, separated by dots — no pills", () => {
    const onPick = vi.fn();
    render(
      <Choices
        label="Make it"
        testId="c"
        choices={[
          { id: "make", text: "Make slides", onPick },
          { id: "not-now", text: "Not now", onPick: vi.fn() },
        ]}
      />
    );
    const group = screen.getByRole("group", { name: "Make it" });
    expect(group.textContent).toBe("Make slides·Not now");
    const make = screen.getByTestId("c-make");
    expect(make.className).toContain("underline");
    expect(make.className).toContain("text-accent-amber-dark");
    expect(make.className).not.toMatch(/rounded-full|border-ink-dark|bg-ink-dark/);
    expect(make.getAttribute("aria-pressed")).toBeNull();
    fireEvent.click(make);
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("marks the picked one ink-dark, not underlined, with a ✓", () => {
    render(
      <Choices
        label="Who reads it"
        testId="q"
        chosen="1"
        choices={[
          { id: "0", text: "The board", onPick: vi.fn() },
          { id: "1", text: "The buying team", onPick: vi.fn() },
        ]}
      />
    );
    const picked = screen.getByTestId("q-1");
    expect(picked.textContent).toBe("✓The buying team");
    expect(picked.className).toContain("text-ink-dark");
    expect(picked.className).toContain("no-underline");
    expect(picked.getAttribute("aria-pressed")).toBe("true");
    const other = screen.getByTestId("q-0");
    expect(other.textContent).toBe("The board");
    expect(other.getAttribute("aria-pressed")).toBe("false");
  });

  it("the pill styles are gone", () => {
    expect(Object.keys(styles)).not.toContain("PILL");
    expect(Object.keys(styles)).not.toContain("PILL_ON");
    expect(Object.keys(styles)).not.toContain("PILL_OFF");
  });
});
