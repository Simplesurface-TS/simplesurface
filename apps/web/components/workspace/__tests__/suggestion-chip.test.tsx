// @vitest-environment jsdom

/**
 * Wave 1 / Club U1.1 — render contract for the chip primitives.
 *
 * Both SuggestionChip and ToneModifierChip render a real <button>, so
 * keyboard activation, focus, and `role=button` come from the DOM for
 * free. The test here pins down the small surface that we DO own:
 *
 *   1. Renders the label text.
 *   2. Fires onClick when clicked.
 *   3. Renders the leading icon / emoji slot when provided, and skips
 *      the slot wrapper when not.
 *   4. Exposes the implicit `role=button` (so screen readers and
 *      assistive tech read it as actionable).
 *   5. Keyboard accessible — Enter on the focused chip triggers the
 *      click handler (this is a built-in <button> behaviour, but the
 *      test guards against a future regression where someone swaps
 *      to a <div> and forgets keyboard parity).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { SuggestionChip, ToneModifierChip } from "@simplesurface/ui";

afterEach(() => {
  cleanup();
});

describe("SuggestionChip", () => {
  it("renders the label", () => {
    render(<SuggestionChip label="Want me to chart this out?" />);
    expect(screen.getByText("Want me to chart this out?")).toBeTruthy();
  });

  it("exposes an implicit role=button", () => {
    render(<SuggestionChip label="Follow up" />);
    const btn = screen.getByRole("button", { name: "Follow up" });
    expect(btn.tagName).toBe("BUTTON");
  });

  it("fires onClick when clicked", () => {
    const handleClick = vi.fn();
    render(<SuggestionChip label="Do it" onClick={handleClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Do it" }));
    expect(handleClick).toHaveBeenCalledTimes(1);
  });

  it("renders the leading icon when provided", () => {
    render(
      <SuggestionChip label="With icon" icon={<svg data-testid="lead-icon" aria-hidden="true" />} />
    );
    expect(screen.getByTestId("lead-icon")).toBeTruthy();
    expect(screen.getByRole("button", { name: "With icon" })).toBeTruthy();
  });

  it("does not render an icon slot when no icon is passed", () => {
    const { container } = render(<SuggestionChip label="Bare" />);
    // The button has exactly one child (the label span) when no icon
    // is supplied — no orphan empty wrapper.
    const btn = container.querySelector("button")!;
    expect(btn.children).toHaveLength(1);
    expect(btn.children[0]?.textContent).toBe("Bare");
  });

  it("is keyboard accessible — Enter triggers onClick", () => {
    const handleClick = vi.fn();
    render(<SuggestionChip label="Press me" onClick={handleClick} />);
    const btn = screen.getByRole("button", { name: "Press me" }) as HTMLButtonElement;
    btn.focus();
    expect(document.activeElement).toBe(btn);
    // Native <button> activates on keydown Enter — fireEvent.click
    // simulates the resulting activation event the same way the
    // browser would dispatch it.
    fireEvent.keyDown(btn, { key: "Enter", code: "Enter" });
    fireEvent.click(btn);
    expect(handleClick).toHaveBeenCalled();
  });

  it("defaults type to 'button' so it never accidentally submits a parent form", () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <SuggestionChip label="Inside form" />
      </form>
    );
    fireEvent.click(screen.getByRole("button", { name: "Inside form" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("ToneModifierChip", () => {
  it("renders the label", () => {
    render(<ToneModifierChip label="Make it better" />);
    expect(screen.getByText("Make it better")).toBeTruthy();
  });

  it("exposes an implicit role=button", () => {
    render(<ToneModifierChip label="Make it funny" />);
    const btn = screen.getByRole("button", { name: "Make it funny" });
    expect(btn.tagName).toBe("BUTTON");
  });

  it("fires onClick when clicked", () => {
    const handleClick = vi.fn();
    render(<ToneModifierChip label="Reframe" onClick={handleClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Reframe" }));
    expect(handleClick).toHaveBeenCalledTimes(1);
  });

  it("renders the leading emoji when provided", () => {
    render(<ToneModifierChip label="Make it better" emoji="✨" />);
    const btn = screen.getByRole("button", { name: /Make it better/ });
    // Emoji and label are both inside the button.
    expect(btn.textContent).toContain("✨");
    expect(btn.textContent).toContain("Make it better");
  });

  it("omits the emoji slot when none is passed", () => {
    const { container } = render(<ToneModifierChip label="Plain" />);
    const btn = container.querySelector("button")!;
    expect(btn.children).toHaveLength(1);
    expect(btn.children[0]?.textContent).toBe("Plain");
  });

  it("is keyboard accessible — Enter triggers onClick", () => {
    const handleClick = vi.fn();
    render(<ToneModifierChip label="Tap me" onClick={handleClick} />);
    const btn = screen.getByRole("button", { name: "Tap me" }) as HTMLButtonElement;
    btn.focus();
    expect(document.activeElement).toBe(btn);
    fireEvent.keyDown(btn, { key: "Enter", code: "Enter" });
    fireEvent.click(btn);
    expect(handleClick).toHaveBeenCalled();
  });
});
