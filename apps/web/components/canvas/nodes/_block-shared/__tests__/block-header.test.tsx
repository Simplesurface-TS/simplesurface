// @vitest-environment jsdom

/**
 * Sprint 38A — `<BlockHeader>` factor tests.
 *
 * The header is pure-additive in 38A; no block consumes it yet. These
 * tests pin the contract that 38B will compose against:
 *   - title vs. placeholder rendering
 *   - eyebrow semantic color application
 *   - collapse chevron toggle
 *   - meta slot pass-through
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BlockHeader } from "../block-header";

afterEach(() => {
  cleanup();
});

describe("<BlockHeader>", () => {
  it("renders the title when one is provided", () => {
    render(<BlockHeader title="Quarterly forecast" />);
    expect(screen.getByText("Quarterly forecast")).toBeTruthy();
    // Title should consume the title role class.
    expect(screen.getByText("Quarterly forecast").className).toContain("text-block-title");
  });

  it("renders the italic-Newsreader placeholder when title is undefined and a placeholder is given", () => {
    render(<BlockHeader title={undefined} titlePlaceholder="Untitled note" />);
    const button = screen.getByText("Untitled note");
    expect(button).toBeTruthy();
    // Empty-state takes the editorial-aside register, not the title register.
    expect(button.className).toContain("text-block-aside");
    expect(button.className).not.toContain("text-block-title");
  });

  it("renders the placeholder when title is an empty / whitespace-only string", () => {
    render(<BlockHeader title="   " titlePlaceholder="Untitled note" />);
    expect(screen.getByText("Untitled note")).toBeTruthy();
  });

  it("renders no title text when neither title nor placeholder is provided", () => {
    render(<BlockHeader />);
    const button = screen.getAllByRole("button")[0];
    // The title button still mounts (it's the click target for inline edit
    // even when read-only) but its textual content is empty.
    expect(button.textContent).toBe("");
  });

  it("applies the default ink-light color to an eyebrow when eyebrowColor is omitted", () => {
    render(<BlockHeader title="x" eyebrow="INSIGHT" />);
    const eyebrow = screen.getByTestId("block-header-eyebrow");
    expect(eyebrow.getAttribute("data-eyebrow-color")).toBe("default");
    expect(eyebrow.style.color).toBe("var(--color-ink-light)");
  });

  it("applies a semantic ink color when eyebrowColor is set", () => {
    render(<BlockHeader title="x" eyebrow="WARNING" eyebrowColor="warning" />);
    const eyebrow = screen.getByTestId("block-header-eyebrow");
    expect(eyebrow.getAttribute("data-eyebrow-color")).toBe("warning");
    expect(eyebrow.style.color).toBe("var(--color-semantic-warning)");
  });

  it("applies the eyebrow utility class so the role-locked typography lands", () => {
    render(<BlockHeader title="x" eyebrow="INSIGHT" eyebrowColor="info" />);
    const eyebrow = screen.getByTestId("block-header-eyebrow");
    expect(eyebrow.className).toContain("text-block-eyebrow");
  });

  it("toggles the collapse chevron when clicked", () => {
    const onToggle = vi.fn();
    render(<BlockHeader title="x" onToggleCollapse={onToggle} collapsed={false} />);
    const chevron = screen.getByTestId("block-header-collapse");
    expect(chevron.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(chevron);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("flips the chevron's aria-expanded state when collapsed=true", () => {
    render(<BlockHeader title="x" onToggleCollapse={() => {}} collapsed />);
    const chevron = screen.getByTestId("block-header-collapse");
    expect(chevron.getAttribute("aria-expanded")).toBe("false");
    expect(chevron.getAttribute("aria-label")).toBe("Expand block");
  });

  it("hides the collapse chevron when no onToggleCollapse handler is provided", () => {
    render(<BlockHeader title="x" />);
    expect(screen.queryByTestId("block-header-collapse")).toBeNull();
  });

  it("renders the meta slot when provided", () => {
    render(<BlockHeader title="x" metaSlot={<span data-testid="meta-row">3 rows</span>} />);
    expect(screen.getByTestId("block-header-meta-slot")).toBeTruthy();
    expect(screen.getByTestId("meta-row").textContent).toBe("3 rows");
  });

  it("hides the meta slot wrapper when metaSlot is omitted", () => {
    render(<BlockHeader title="x" />);
    expect(screen.queryByTestId("block-header-meta-slot")).toBeNull();
  });

  it("enters edit mode when the title is clicked and onTitleChange is wired", () => {
    const onTitleChange = vi.fn();
    render(<BlockHeader title="Old" onTitleChange={onTitleChange} />);
    fireEvent.click(screen.getByText("Old"));
    // The button is replaced with an input on edit-mode entry.
    const input = screen.getByRole("textbox");
    expect((input as HTMLInputElement).defaultValue).toBe("Old");
  });

  it("does not enter edit mode when locked is true even if onTitleChange is provided", () => {
    const onTitleChange = vi.fn();
    render(<BlockHeader title="Old" onTitleChange={onTitleChange} locked />);
    fireEvent.click(screen.getByText("Old"));
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("commits edit on Enter and calls onTitleChange with the new value", () => {
    const onTitleChange = vi.fn();
    render(<BlockHeader title="Old" onTitleChange={onTitleChange} />);
    fireEvent.click(screen.getByText("Old"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "New title" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onTitleChange).toHaveBeenCalledWith("New title");
  });

  it("commits edit on blur with the typed value", () => {
    const onTitleChange = vi.fn();
    render(<BlockHeader title="Old" onTitleChange={onTitleChange} />);
    fireEvent.click(screen.getByText("Old"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Blurred" } });
    fireEvent.blur(input);
    expect(onTitleChange).toHaveBeenCalledWith("Blurred");
  });

  it("cancels edit on Escape without calling onTitleChange", () => {
    const onTitleChange = vi.fn();
    render(<BlockHeader title="Old" onTitleChange={onTitleChange} />);
    fireEvent.click(screen.getByText("Old"));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Discarded" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onTitleChange).not.toHaveBeenCalled();
  });
});
