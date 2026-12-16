// @vitest-environment jsdom

/**
 * Walk 11 Nov (zero-balance walk): the chip read "$0.00 left ($0.23 over)" while the chat's card said only "Out of
 * funds. Your balance has run out. Add funds to keep going." With the balance below zero, the card adds one plain
 * sentence: the amount over comes off the next funds added.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true }),
}));
vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({
    agents: [],
    isLoading: false,
    error: null,
    refetch: () => {},
    deleteAgent: async () => {},
  }),
}));
vi.mock("@/lib/sources-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sources-api")>();
  return {
    ...actual,
    fetchSessionSources: vi.fn().mockResolvedValue([]),
    fetchSessionCitations: vi.fn().mockResolvedValue([]),
  };
});
const runMoeMock = vi.hoisted(() => vi.fn<(options: RunMoeOptions) => () => void>(() => () => {}));
vi.mock("@/lib/moe-run", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/moe-run")>();
  return { ...actual, runMoe: runMoeMock };
});
const balance = vi.hoisted(() => ({ usd: -0.23 }));
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    apiFetch: vi.fn(async (path: string) =>
      path === "/user/credits" ? { provisioned: true, balanceUsd: balance.usd } : {}
    ),
  };
});
vi.mock("@/lib/sessions-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sessions-api")>();
  return {
    ...actual,
    fetchSessions: vi.fn().mockResolvedValue({ runs: [], limit: 20, offset: 0 }),
    fetchSessionDetail: vi.fn(),
    fetchCanvasArtifacts: vi.fn().mockResolvedValue(null),
  };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useSessionsStore } from "@/lib/sessions-store";

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, openTabs: [] });
  useSessionsStore.setState({ currentRunId: null, sessionsByWorkspace: {} });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
});

afterEach(() => cleanup());

function refused() {
  render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
  fireEvent.change(screen.getByTestId("moe-prompt-input"), {
    target: { value: "One more question" },
  });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
  const opts = runMoeMock.mock.calls[0]![0];
  act(() => opts.onError?.("out_of_budget"));
}

describe("Out of funds, with the balance below zero", () => {
  it("adds that the amount over comes off the next funds added", async () => {
    balance.usd = -0.23;
    refused();
    expect(screen.getByText("Out of funds.")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("moe-error-over").textContent).toBe(
        "The $0.23 over comes off the next funds you add."
      )
    );
  });

  it("says nothing more when the balance is at zero", async () => {
    balance.usd = 0;
    refused();
    expect(screen.getByText("Out of funds.")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("moe-error-over")).toBeNull();
  });
});
