// @vitest-environment jsdom

/** The chat's $ / $$ tier switch: radio semantics, keyboard, the details popover from /moe/tiers, the lock while running. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TierInfo } from "@/lib/moe-tier";

const TIERS: TierInfo[] = [
  {
    id: "casual",
    label: "Everyday",
    models: [
      { role: "Research and writing", name: "DeepSeek V4 Pro" },
      { role: "Quick lines", name: "DeepSeek V4 Flash" },
      { role: "Checks", name: "GLM-5.3 Flash" },
    ],
    cost: "Quick and economical, for most questions and simpledocs.",
    speed: "Faster: a deep research pass is held to about 8 minutes.",
  },
  {
    id: "serious",
    label: "In-depth",
    models: [
      { role: "Research and writing", name: "GPT-6.1 Sol" },
      { role: "Quick lines", name: "GPT-6 Luna" },
      { role: "Checks", name: "DeepSeek V4 Pro" },
    ],
    cost: "Stronger models for deeper work; costs more each time.",
    speed: "Slower: a deep research pass is held to about 12 minutes.",
  },
];

const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: apiFetchMock };
});

import { TierSwitch } from "../tier-switch";
import { resetTierInfoCache } from "@/lib/moe-tier";

beforeEach(() => {
  resetTierInfoCache();
  apiFetchMock.mockReset();
  apiFetchMock.mockResolvedValue({ tiers: TIERS });
});
afterEach(cleanup);

describe("TierSwitch", () => {
  it("is a radiogroup of $ and $$ with the current one checked", async () => {
    render(<TierSwitch value="casual" onChange={() => {}} />);
    expect(screen.getByRole("radiogroup", { name: "Research depth" })).toBeTruthy();
    const [one, two] = screen.getAllByRole("radio");
    expect(one!.textContent).toBe("$");
    expect(two!.textContent).toBe("$$");
    expect(one!.getAttribute("aria-checked")).toBe("true");
    expect(two!.getAttribute("aria-checked")).toBe("false");
    await waitFor(() => expect(two!.getAttribute("aria-label")).toBe("$$ In-depth"));
    expect(apiFetchMock).toHaveBeenCalledWith("/moe/tiers");
  });

  it("changes on click and on the arrow keys, moving focus", () => {
    const onChange = vi.fn();
    render(<TierSwitch value="casual" onChange={onChange} />);
    const [one, two] = screen.getAllByRole("radio");
    fireEvent.click(two!);
    expect(onChange).toHaveBeenLastCalledWith("serious");
    one!.focus();
    fireEvent.keyDown(one!, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("serious");
    expect(document.activeElement).toBe(two);
    // Only the checked segment is in the tab order.
    expect(one!.getAttribute("tabindex")).toBe("0");
    expect(two!.getAttribute("tabindex")).toBe("-1");
  });

  it("shows the tier's name, models, cost and speed on hover, and hides them on leave", async () => {
    render(<TierSwitch value="casual" onChange={() => {}} />);
    const two = screen.getAllByRole("radio")[1]!;
    await waitFor(() => expect(two.getAttribute("aria-label")).toBe("$$ In-depth"));
    fireEvent.mouseEnter(two);
    const pop = screen.getByTestId("moe-tier-details");
    expect(pop.textContent).toContain("In-depth");
    expect(pop.textContent).toContain("Research and writing: GPT-6.1 Sol");
    expect(pop.textContent).toContain("Quick lines: GPT-6 Luna");
    expect(pop.textContent).toContain("Checks: DeepSeek V4 Pro");
    expect(pop.textContent).toContain("costs more each time");
    expect(pop.textContent).not.toMatch(/\$\d/);
    expect(pop.textContent).toContain("12 minutes");
    fireEvent.mouseLeave(two);
    expect(screen.queryByTestId("moe-tier-details")).toBeNull();
  });

  it("shows the details on keyboard focus and on a tap, and closes on Escape or a tap away", async () => {
    render(<TierSwitch value="casual" onChange={() => {}} />);
    const [one, two] = screen.getAllByRole("radio");
    await waitFor(() => expect(two!.getAttribute("aria-label")).toBe("$$ In-depth"));
    fireEvent.focus(one!);
    expect(screen.getByTestId("moe-tier-details").textContent).toContain("Everyday");
    fireEvent.keyDown(one!, { key: "Escape" });
    expect(screen.queryByTestId("moe-tier-details")).toBeNull();
    fireEvent.click(two!);
    expect(screen.getByTestId("moe-tier-details").textContent).toContain("In-depth");
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId("moe-tier-details")).toBeNull();
  });

  it("still works when the tiers cannot be fetched (no details, no crash)", () => {
    apiFetchMock.mockRejectedValue(new Error("offline"));
    const onChange = vi.fn();
    render(<TierSwitch value="casual" onChange={onChange} />);
    const two = screen.getAllByRole("radio")[1]!;
    fireEvent.click(two);
    expect(onChange).toHaveBeenCalledWith("serious");
    expect(screen.queryByTestId("moe-tier-details")).toBeNull();
  });

  it("is locked while an answer runs: no change, a hint instead", () => {
    const onChange = vi.fn();
    render(<TierSwitch value="casual" onChange={onChange} disabled />);
    const two = screen.getAllByRole("radio")[1]!;
    expect(two.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(two);
    fireEvent.keyDown(two, { key: "ArrowLeft" });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("moe-tier-locked").textContent).toBe(
      "Switch after this answer finishes"
    );
    expect(screen.getByTestId("moe-tier-switch").parentElement!.getAttribute("title")).toBe(
      "Switch after this answer finishes"
    );
  });

  it("lists the models step by step and costs in relative words, never an amount of money", async () => {
    render(<TierSwitch value="casual" onChange={() => {}} />);
    const [one, two] = screen.getAllByRole("radio");
    await waitFor(() => expect(two!.getAttribute("aria-label")).toBe("$$ In-depth"));
    fireEvent.mouseEnter(one!);
    const cheap = screen.getByTestId("moe-tier-details").textContent ?? "";
    expect(cheap).toMatch(/Research and writing: .+/);
    expect(cheap).toMatch(/Quick lines: .+/);
    expect(cheap).toMatch(/Checks: .+/);
    expect(cheap).toMatch(/economical/i);
    fireEvent.mouseLeave(one!);
    fireEvent.mouseEnter(two!);
    const deep = screen.getByTestId("moe-tier-details").textContent ?? "";
    expect(deep).toMatch(/costs more/i);
    for (const text of [cheap, deep]) {
      expect(text).not.toMatch(/[$€£₹¢]\s?\d|\d\s?(?:¢|cents?|dollars?|usd)/i);
    }
  });
});
