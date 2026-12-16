// @vitest-environment jsdom

/**
 * The new Bench's shell: the page renders, its three tabs switch, the host store reads the content keys once, on
 * load, and no screen says it shows sample data (all three are wired).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

import { answerKeys, panel, renderPage, tab } from "./harness";

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

describe("the Bench: shell and tabs", () => {
  beforeEach(() => answerKeys(apiFetchImpl));

  it("reads the content keys once, on load, for every screen", async () => {
    await renderPage();
    const reads = () =>
      apiFetchImpl.mock.calls.filter(([path]) => String(path).endsWith("/content/keys"));
    expect(reads()).toHaveLength(1);
    fireEvent.click(tab("Check a run"));
    fireEvent.click(tab("Design"));
    expect(reads()).toHaveLength(1);
  });

  it("shows no sample-data line on any screen: all three are wired", async () => {
    await renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Moe Bench" })).toBeTruthy();
    expect(tab("Edit & publish").getAttribute("aria-selected")).toBe("true");
    const line = "Preview. Sample data; nothing here changes Moe yet.";
    expect(screen.queryByText(line)).toBeNull();
    expect(screen.getByText("Can publish")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /Mock-up/ })).toBeNull();
    fireEvent.click(tab("Check a run"));
    expect(screen.queryByText(line)).toBeNull();
    fireEvent.click(tab("Design"));
    expect(screen.queryByText(line)).toBeNull();
  });

  it("switches between the three screens", async () => {
    await renderPage();
    fireEvent.click(tab("Check a run"));
    expect(tab("Check a run").getAttribute("aria-selected")).toBe("true");
    expect(within(panel()).getByRole("form", { name: "New run" })).toBeTruthy();
    fireEvent.click(tab("Design"));
    expect(within(panel()).getByRole("list", { name: "Layouts" })).toBeTruthy();
    fireEvent.click(tab("Edit & publish"));
    expect(within(panel()).getByRole("searchbox")).toBeTruthy();
  });
});
