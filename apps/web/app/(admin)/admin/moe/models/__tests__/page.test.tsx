// @vitest-environment jsdom

/**
 * "Models allowed" (A4): the registry, read only. The Bench is the only owner of Moe's models, so the page has no
 * edit control and never writes; it says where the picks are made and links there.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
}));
vi.mock("@clerk/nextjs", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: true }) }));

import AdminMoeModelsPage from "../page";

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
});

const row = (over: Record<string, unknown>) => ({
  id: "00000000-0000-0000-0000-0000000000a1",
  modelId: "fireworks-deepseek-v4-pro",
  provider: "fireworks",
  displayName: "DeepSeek V4 Pro",
  kind: "text",
  pricePer1mInputUsd: "0.5",
  pricePer1mOutputUsd: "1.5",
  supportsToolCalling: true,
  supportsVision: false,
  webGrounded: false,
  enabled: true,
  userVisible: false,
  chatWired: true,
  keyConfigured: true,
  ...over,
});

describe("Models allowed", () => {
  it("lists the registry with no edit controls and points to the Bench", async () => {
    apiFetchImpl.mockResolvedValue({
      rows: [
        row({}),
        row({
          id: "00000000-0000-0000-0000-0000000000a2",
          modelId: "claude-sonnet-4-6",
          provider: "anthropic",
          displayName: "Claude Sonnet 4.6",
          supportsVision: true,
          userVisible: true,
        }),
        row({
          id: "00000000-0000-0000-0000-0000000000a3",
          displayName: "Old",
          enabled: false,
          supportsToolCalling: false,
        }),
      ],
    });
    render(<AdminMoeModelsPage />);
    expect(await screen.findByText("DeepSeek V4 Pro")).toBeTruthy();

    expect(screen.getByRole("heading", { name: "Models allowed" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Bench" }).getAttribute("href")).toBe(
      "/admin/moe/bench"
    );
    expect(document.body.textContent).toContain("Moe's model picks are made on the Bench.");
    // Read only: no buttons, no inputs, and the only call is the list read.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(document.querySelectorAll("input, select, textarea")).toHaveLength(0);
    expect(apiFetchImpl.mock.calls).toEqual([["/admin/moe/models", undefined]]);
    // What each model can do and is allowed for, in words.
    expect(screen.getByText("text · tools")).toBeTruthy();
    expect(screen.getByText("text · vision · tools")).toBeTruthy();
    expect(screen.getByText("On · Studio agents")).toBeTruthy();
    expect(screen.getByText("Off")).toBeTruthy();
    expect(screen.queryByText(/default/i)).toBeNull();
  });
});
