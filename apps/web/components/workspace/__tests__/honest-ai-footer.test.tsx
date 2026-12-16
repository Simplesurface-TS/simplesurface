// @vitest-environment jsdom

/**
 * Wave 1 (U1.2) — HonestAIFooter render contract.
 *
 * Locks down the four properties downstream surfaces will rely on
 * when they mount this caption under their AI inputs:
 *
 *   1. Exact copy — UX writing was deliberate; a typo or rewording
 *      should fail loud.
 *   2. role="note" — contextual aside semantics for screen readers.
 *   3. Default class list preserved — spacing + colour tokens are
 *      part of the visual contract.
 *   4. Custom className merges (doesn't replace) — surfaces should be
 *      able to add overrides without losing the defaults.
 */

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { HonestAIFooter } from "../honest-ai-footer";

describe("HonestAIFooter", () => {
  it("renders the exact disclaimer copy", () => {
    const { container } = render(<HonestAIFooter />);
    const note = container.querySelector("p");
    expect(note).not.toBeNull();
    expect(note?.textContent).toBe("AI can make mistakes. Check important information.");
  });

  it("uses role=note for contextual-aside semantics", () => {
    const { container } = render(<HonestAIFooter />);
    const note = container.querySelector("p");
    expect(note?.getAttribute("role")).toBe("note");
    expect(note?.getAttribute("aria-live")).toBe("polite");
  });

  it("preserves the default class list", () => {
    const { container } = render(<HonestAIFooter />);
    const note = container.querySelector("p");
    const className = note?.getAttribute("class") ?? "";
    expect(className).toContain("text-[11px]");
    expect(className).toContain("text-ink-light");
    expect(className).toContain("text-center");
    expect(className).toContain("mt-1");
    expect(className).toContain("px-2");
  });

  it("merges a custom className with the defaults (does not replace)", () => {
    const { container } = render(<HonestAIFooter className="opacity-70 custom-token" />);
    const note = container.querySelector("p");
    const className = note?.getAttribute("class") ?? "";
    // Custom classes present...
    expect(className).toContain("opacity-70");
    expect(className).toContain("custom-token");
    // ...AND the defaults are still there.
    expect(className).toContain("text-[11px]");
    expect(className).toContain("text-ink-light");
    expect(className).toContain("text-center");
  });
});
