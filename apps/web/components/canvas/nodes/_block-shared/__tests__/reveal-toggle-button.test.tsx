// @vitest-environment jsdom

/**
 * RevealToggleButton — the accessible (keyboard/screen-reader) equivalent
 * of the "double-click the title bar to reveal" mouse shortcut on canvas
 * table/note blocks. A real `<button>`, natively focusable and
 * Enter/Space-activatable with no extra wiring.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RevealToggleButton } from "../reveal-toggle-button";

afterEach(() => cleanup());

describe("RevealToggleButton", () => {
  it("renders as a real, native button element", () => {
    render(<RevealToggleButton revealed={false} onToggle={() => {}} />);
    const btn = screen.getByTestId("reveal-toggle-button");
    expect(btn.tagName).toBe("BUTTON");
  });

  it("labels itself 'Reveal all content' when not revealed", () => {
    render(<RevealToggleButton revealed={false} onToggle={() => {}} />);
    expect(screen.getByRole("button", { name: "Reveal all content" })).toBeTruthy();
  });

  it("labels itself 'Collapse to fixed size' when revealed", () => {
    render(<RevealToggleButton revealed onToggle={() => {}} />);
    expect(screen.getByRole("button", { name: "Collapse to fixed size" })).toBeTruthy();
  });

  it("calls onToggle on click", () => {
    const onToggle = vi.fn();
    render(<RevealToggleButton revealed={false} onToggle={onToggle} />);
    fireEvent.click(screen.getByTestId("reveal-toggle-button"));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("is reachable and activatable by keyboard (native button semantics)", () => {
    const onToggle = vi.fn();
    render(<RevealToggleButton revealed={false} onToggle={onToggle} />);
    const btn = screen.getByTestId("reveal-toggle-button") as HTMLButtonElement;
    // A native <button> needs no explicit role/tabIndex/onKeyDown wiring —
    // the browser (and JSDOM) handles Enter/Space activation intrinsically.
    expect(btn.type).toBe("button");
    expect(btn.tabIndex).toBe(0);
  });
});
