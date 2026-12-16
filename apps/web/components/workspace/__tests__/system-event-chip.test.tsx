// @vitest-environment jsdom

/**
 * Wave 1 (Club U1.3) — visual contract for the system-event chip.
 *
 * Component is UI-only at this stage (not yet wired into MoePrompt's
 * message renderer), so the assertions here lock the rendering
 * contract that the Wave 2 wiring sprint will depend on:
 *
 *   - Icon + label always render.
 *   - Timestamp section is conditional on the prop being passed.
 *   - When present, timestamp renders inside a <time> element with a
 *     middle-dot separator that's hidden from assistive tech.
 *   - role="status" so screen readers announce these inline events
 *     as live-region updates rather than silent visual noise.
 *   - Custom className merges with (doesn't replace) the base styles.
 */

import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { Pencil, Sparkles } from "lucide-react";
import { SystemEventChip } from "../system-event-chip";

describe("SystemEventChip", () => {
  it("renders the icon and label", () => {
    const { container } = render(
      <SystemEventChip icon={Pencil} label="Renamed workspace to Q3 planning" />
    );
    const root = container.querySelector("[role='status']");
    expect(root).toBeTruthy();
    expect(root?.textContent).toContain("Renamed workspace to Q3 planning");
    // lucide-react renders an inline <svg> — that's our icon slot.
    expect(root?.querySelector("svg")).toBeTruthy();
  });

  it("omits the timestamp section when no timestamp is provided", () => {
    const { container } = render(<SystemEventChip icon={Pencil} label="Switched model to Smart" />);
    const root = container.querySelector("[role='status']");
    expect(root?.querySelector("time")).toBeNull();
    expect(root?.textContent).not.toContain("·");
  });

  it("renders the timestamp + middle-dot separator when provided", () => {
    const { container } = render(
      <SystemEventChip icon={Sparkles} label="Ran skill: research" timestamp="2:34 pm" />
    );
    const root = container.querySelector("[role='status']");
    const time = root?.querySelector("time");
    expect(time).toBeTruthy();
    expect(time?.textContent).toBe("2:34 pm");
    // Middle-dot is in the chip's text but marked aria-hidden so
    // screen readers don't read it as "middle dot" between the label
    // and the timestamp.
    expect(root?.textContent).toContain("·");
    const dot = Array.from(root?.querySelectorAll("[aria-hidden='true']") ?? []).find(
      (el) => el.textContent === "·"
    );
    expect(dot).toBeTruthy();
  });

  it("has role='status' so the row is announced as a live region", () => {
    const { container } = render(
      <SystemEventChip icon={Pencil} label="Opened doc: pricing.docx" />
    );
    expect(container.querySelector("[role='status']")).toBeTruthy();
  });

  it("merges a caller-supplied className with the base styles", () => {
    const { container } = render(
      <SystemEventChip icon={Pencil} label="Renamed workspace" className="ml-4 custom-marker" />
    );
    const root = container.querySelector("[role='status']");
    // Caller class is present...
    expect(root?.className).toContain("ml-4");
    expect(root?.className).toContain("custom-marker");
    // ...AND the base contract classes are still there (not replaced).
    expect(root?.className).toContain("text-[11px]");
    expect(root?.className).toContain("bg-paper-cream/40");
  });
});
