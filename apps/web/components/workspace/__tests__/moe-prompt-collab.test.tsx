// @vitest-environment jsdom

/** K1 — collaboration under the Moe composer: the pay hint, only while the switch is on and more than one person. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";

vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({
    agents: [],
    isLoading: false,
    error: null,
    refetch: () => {},
    deleteAgent: async () => {},
  }),
}));
vi.mock("@/lib/moe-studio/use-visible-models", () => ({
  useVisibleModels: () => ({ models: [], isLoading: false, error: null }),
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
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: vi.fn().mockResolvedValue({}) };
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
import { collabIds, collabSwitch } from "@/lib/collab/__tests__/collab-test-utils";
import { COLLAB_LINES_DEFAULT } from "@simplesurface/shared";

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true });
  Element.prototype.scrollIntoView = vi.fn();
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  collabSwitch(false);
  useWorkspaceStore.setState({ moePanelOpen: false });
});

describe("K1 collaboration — the pay hint under the Moe composer", () => {
  it("adds nothing while the switch is off", () => {
    collabSwitch(false);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    expect(collabIds()).toEqual([]);
  });

  it("with the switch on, says who pays for the next ask", () => {
    collabSwitch(true);
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    expect(screen.getByTestId("collab-pay-hint").textContent).toBe(COLLAB_LINES_DEFAULT.ws_pays);
  });

  it("a solo workspace shows no hint", () => {
    collabSwitch(true, "solo");
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    expect(screen.queryByTestId("collab-pay-hint")).toBeNull();
  });
});
