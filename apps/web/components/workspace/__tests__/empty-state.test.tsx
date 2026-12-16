// @vitest-environment jsdom

/**
 * Wave 1 (Club U1.5) — EmptyState primitive tests.
 *
 * Lock down the four contracts that surfaces will rely on:
 *   - Renders the icon + title + description when all three are passed
 *   - CTA is optional: renders a button when `cta` is provided, omits
 *     it when not
 *   - Clicking the CTA fires its `onClick` exactly once
 *   - The companion variants config has all six target-surface keys
 *     (canvas / chat / history / skills / spend / workspaces) so the
 *     Wave 2 swap-in can rely on every key being present
 *
 * The variants assertion is load-bearing: if a future edit drops a key
 * (or a surface adopts a new key without registering it here), the
 * Wave 2 swap-in will fail typed-property-access at compile time, but
 * this test pins the runtime shape too.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Sparkles } from "lucide-react";
import { EmptyState } from "@simplesurface/ui";
import { EMPTY_STATE_VARIANTS, type EmptyStateVariantKey } from "@/lib/empty-state-variants";

afterEach(() => {
  cleanup();
});

describe("EmptyState — rendering", () => {
  it("renders the icon, title, and description when all are provided", () => {
    const { container } = render(
      <EmptyState
        icon={Sparkles}
        title="Nothing here yet"
        description="Add your first thing to get started."
      />
    );
    expect(screen.getByText("Nothing here yet")).toBeTruthy();
    expect(screen.getByText("Add your first thing to get started.")).toBeTruthy();
    // The lucide icon renders as an inline <svg>; one and only one
    // svg should land in the DOM (the icon).
    const svgs = container.querySelectorAll("svg");
    expect(svgs.length).toBe(1);
  });

  it("renders without a description when none is provided", () => {
    render(<EmptyState icon={Sparkles} title="Just the title" />);
    expect(screen.getByText("Just the title")).toBeTruthy();
    // No supporting paragraph — only the title text node should be
    // present from the body copy.
    expect(screen.queryByText(/get started/i)).toBeNull();
  });
});

describe("EmptyState — CTA", () => {
  it("omits the CTA button when no `cta` prop is passed", () => {
    render(<EmptyState icon={Sparkles} title="No CTA" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders the CTA button with the provided label when `cta` is passed", () => {
    render(
      <EmptyState
        icon={Sparkles}
        title="With CTA"
        cta={{ label: "Create one", onClick: () => {} }}
      />
    );
    const button = screen.getByRole("button", { name: "Create one" });
    expect(button).toBeTruthy();
  });

  it("fires the CTA's onClick exactly once when clicked", () => {
    const onClick = vi.fn();
    render(<EmptyState icon={Sparkles} title="Click me" cta={{ label: "Do it", onClick }} />);
    fireEvent.click(screen.getByRole("button", { name: "Do it" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("EMPTY_STATE_VARIANTS config", () => {
  it("defines all six target-surface keys", () => {
    const keys = Object.keys(EMPTY_STATE_VARIANTS).sort();
    expect(keys).toEqual(["canvas", "chat", "history", "skills", "spend", "workspaces"].sort());
  });

  it("each variant carries icon + title + description", () => {
    const keys = Object.keys(EMPTY_STATE_VARIANTS) as EmptyStateVariantKey[];
    for (const key of keys) {
      const variant = EMPTY_STATE_VARIANTS[key];
      expect(typeof variant.icon).toBe("object"); // lucide icons are forwardRef objects
      expect(typeof variant.title).toBe("string");
      expect(variant.title.length).toBeGreaterThan(0);
      expect(typeof variant.description).toBe("string");
      expect(variant.description.length).toBeGreaterThan(0);
    }
  });
});
