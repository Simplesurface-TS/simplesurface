// @vitest-environment jsdom

/**
 * Sprint 38A — `<BlockCard>` wrapper tests.
 *
 * Pins the standard cross-block frame contract: 1px parchment border,
 * 4px radius, paper-cream background, NO shadow. 38B opts blocks in
 * to the wrapper.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { BlockCard } from "../block-card";

afterEach(() => {
  cleanup();
});

describe("<BlockCard>", () => {
  it("renders the standard frame styles", () => {
    render(
      <BlockCard>
        <div>child</div>
      </BlockCard>
    );
    const card = screen.getByTestId("block-card");
    // Inline styles set by the component.
    expect(card.style.background).toBe("var(--color-block-bg)");
    expect(card.style.border).toContain("1px");
    expect(card.style.border).toContain("solid");
    expect(card.style.border).toContain("var(--color-block-border)");
    expect(card.style.borderRadius).toBe("var(--radius-md)");
  });

  it("explicitly applies no shadow", () => {
    render(
      <BlockCard>
        <div>child</div>
      </BlockCard>
    );
    const card = screen.getByTestId("block-card");
    expect(card.style.boxShadow).toBe("none");
  });

  it("renders the children inside the frame", () => {
    render(
      <BlockCard>
        <span data-testid="probe">hello</span>
      </BlockCard>
    );
    expect(screen.getByTestId("probe").textContent).toBe("hello");
  });

  it("uses a dashed border when locked is true", () => {
    render(
      <BlockCard locked>
        <div>child</div>
      </BlockCard>
    );
    const card = screen.getByTestId("block-card");
    expect(card.style.border).toContain("dashed");
    expect(card.getAttribute("data-locked")).toBe("true");
  });

  it("applies the block-selected utility class when selected", () => {
    render(
      <BlockCard selected>
        <div>child</div>
      </BlockCard>
    );
    const card = screen.getByTestId("block-card");
    expect(card.className).toContain("block-card");
    expect(card.className).toContain("block-selected");
    expect(card.getAttribute("data-selected")).toBe("true");
  });

  it("does not apply block-selected by default", () => {
    render(
      <BlockCard>
        <div>child</div>
      </BlockCard>
    );
    const card = screen.getByTestId("block-card");
    expect(card.className).toContain("block-card");
    expect(card.className).not.toContain("block-selected");
  });

  it("inlines width and height when provided", () => {
    render(
      <BlockCard width={320} height={180}>
        <div>child</div>
      </BlockCard>
    );
    const card = screen.getByTestId("block-card");
    expect(card.style.width).toBe("320px");
    expect(card.style.height).toBe("180px");
  });

  it("merges custom className after the standard frame classes", () => {
    render(
      <BlockCard className="extra-helper">
        <div>child</div>
      </BlockCard>
    );
    const card = screen.getByTestId("block-card");
    expect(card.className).toContain("block-card");
    expect(card.className).toContain("extra-helper");
  });

  it("merges inline style overrides without dropping the standard frame", () => {
    render(
      <BlockCard style={{ padding: 16 }}>
        <div>child</div>
      </BlockCard>
    );
    const card = screen.getByTestId("block-card");
    expect(card.style.padding).toBe("16px");
    // Standard frame still in place.
    expect(card.style.background).toBe("var(--color-block-bg)");
  });
});
