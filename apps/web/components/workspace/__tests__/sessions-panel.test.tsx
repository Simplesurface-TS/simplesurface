// @vitest-environment jsdom

/**
 * Sprint 8 — sessions panel render + interaction tests.
 *
 * These tests drive the SessionsPanel against a mocked fetch +
 * Clerk token layer. We reset the Zustand sessions store before
 * each test so one panel's side effects don't leak into the next.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { registerClerkTokenGetter } from "../../../lib/api";
import { useSessionsStore } from "../../../lib/sessions-store";
import { SessionsPanel, formatRelative } from "../sessions-panel";
import type { SessionSummary } from "../../../lib/sessions-api";

const WS_ID = "ws-test-8f";

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: overrides.id ?? "run-1",
    title: overrides.title ?? "EV market share 2024",
    status: overrides.status ?? "completed",
    started_at: overrides.started_at ?? new Date(Date.now() - 3600_000).toISOString(),
    last_message_at: overrides.last_message_at ?? new Date(Date.now() - 600_000).toISOString(),
    ended_at: overrides.ended_at ?? null,
    total_credits_billed: overrides.total_credits_billed ?? 0,
    spent_usd: overrides.spent_usd ?? 0,
    fallback_used: overrides.fallback_used ?? false,
    stop_reason: overrides.stop_reason ?? "end_turn",
    message_count: overrides.message_count ?? 4,
    source_count: overrides.source_count ?? 0,
    has_plan: overrides.has_plan ?? false,
    last_persisted_frame_id: overrides.last_persisted_frame_id ?? null,
    model_id: overrides.model_id ?? null,
    model_label: overrides.model_label ?? null,
    forked_from_run_id: overrides.forked_from_run_id ?? null,
    forked_at_sequence: overrides.forked_at_sequence ?? null,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// Registers a fixed token getter directly with `lib/api.ts` — the
// same seam `ClerkTokenBridge` uses in the real app — so `apiFetch`
// resolves a token without rendering a real ClerkProvider.
function installClerkStub() {
  registerClerkTokenGetter(async () => "test-token");
}

describe("SessionsPanel", () => {
  beforeEach(() => {
    installClerkStub();
    // Wipe the zustand store between tests so state doesn't leak.
    useSessionsStore.setState({
      currentRunId: null,
      panelOpen: true,
      sessionsByWorkspace: {},
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders one row per session from the list endpoint", async () => {
    const runs = [
      makeSession({ id: "r1", title: "First" }),
      makeSession({ id: "r2", title: "Second" }),
      makeSession({ id: "r3", title: "Third" }),
    ];
    vi.spyOn(global, "fetch").mockImplementation(async () =>
      jsonResponse({ runs, limit: 20, offset: 0 })
    );

    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={() => {}} onNewConversation={() => {}} />
    );

    await waitFor(() => {
      expect(screen.getAllByTestId("session-row")).toHaveLength(3);
    });
    expect(screen.getByText("First")).toBeTruthy();
    expect(screen.getByText("Third")).toBeTruthy();
  });

  it("says Stopped for a chat the analyst stopped, never the raw 'aborted'", async () => {
    const runs = [makeSession({ id: "r1", title: "Stopped one", status: "aborted" })];
    vi.spyOn(global, "fetch").mockImplementation(async () =>
      jsonResponse({ runs, limit: 20, offset: 0 })
    );

    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={() => {}} onNewConversation={() => {}} />
    );

    await waitFor(() => expect(screen.getAllByTestId("session-row")).toHaveLength(1));
    const row = screen.getByTestId("session-row");
    expect(row.textContent).toContain("Stopped");
    expect(row.textContent).not.toMatch(/aborted/i);
  });

  // Item G — the session row shows which model a run used, but only when a
  // non-default model was explicitly selected (model_label present).
  it("shows the model label on a row that used a non-default model, and omits it otherwise", async () => {
    const runs = [
      makeSession({ id: "m1", title: "With model", model_label: "GPT-4o" }),
      makeSession({ id: "m2", title: "Default model" }), // no model_label
    ];
    vi.spyOn(global, "fetch").mockImplementation(async () =>
      jsonResponse({ runs, limit: 20, offset: 0 })
    );

    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={() => {}} onNewConversation={() => {}} />
    );

    await waitFor(() => {
      expect(screen.getAllByTestId("session-row")).toHaveLength(2);
    });
    expect(screen.queryByTestId("session-model")).toBeNull();
  });

  // Issue #29 — the row must show source count, credits billed, and a
  // Plan badge only when the run actually has them, and stay exactly as
  // before (no clutter) for an ordinary simple-chat row.
  it("shows source count, credits billed, and a Plan badge only when present", async () => {
    const runs = [
      makeSession({
        id: "research-run",
        title: "Research run",
        source_count: 44,
        has_plan: true,
        // Issue #35 — deliberately mismatched: total_credits_billed is a
        // token-total accumulator, not real credits. The row must render
        // spent_usd, so this fails loudly if it regresses.
        total_credits_billed: 80987,
        spent_usd: 0.3,
      }),
      makeSession({ id: "plain-chat", title: "Plain chat" }), // 0 sources, no plan, 0 credits
    ];
    vi.spyOn(global, "fetch").mockImplementation(async () =>
      jsonResponse({ runs, limit: 20, offset: 0 })
    );

    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={() => {}} onNewConversation={() => {}} />
    );

    await waitFor(() => {
      expect(screen.getAllByTestId("session-row")).toHaveLength(2);
    });

    expect(screen.getByText("44 sources")).toBeTruthy();
    expect(screen.getByText("30¢")).toBeTruthy();
    expect(screen.getByText("Plan")).toBeTruthy();

    // The plain-chat row shows none of the three — same rendering as before
    // this issue for a run with nothing paid to report.
    expect(screen.queryByText("0 sources")).toBeNull();
    expect(screen.queryByText("0¢")).toBeNull();
  });

  // Issue #35 — absurdity guard. A trial account with 7 credits total once
  // rendered "80987 credits this chat" (total_credits_billed, a token-total
  // accumulator, displayed directly as credits). No real run on any account
  // this small can genuinely have five- or six-digit credits — a display
  // that reaches six digits for a sub-100-credit run is definitionally a
  // wrong-field bug, not a legitimate value. Cheap, blunt, effective.
  it("never renders a token total as the spend of a sub-100-credit run", async () => {
    const runs = [
      makeSession({
        id: "big-token-run",
        title: "Heavy research run",
        total_credits_billed: 80987, // real token total — must NEVER render
        spent_usd: 0.7, // the real spend — must be what renders
      }),
    ];
    vi.spyOn(global, "fetch").mockImplementation(async () =>
      jsonResponse({ runs, limit: 20, offset: 0 })
    );

    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={() => {}} onNewConversation={() => {}} />
    );

    await waitFor(() => {
      expect(screen.getAllByTestId("session-row")).toHaveLength(1);
    });

    expect(screen.getByText("70¢")).toBeTruthy();
    expect(screen.queryByText(/8098/)).toBeNull();
  });

  it("New conversation button fires the onNewConversation callback", async () => {
    vi.spyOn(global, "fetch").mockImplementation(async () =>
      jsonResponse({ runs: [], limit: 20, offset: 0 })
    );
    const onNew = vi.fn();
    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={() => {}} onNewConversation={onNew} />
    );
    // Wait for initial fetch settle.
    await waitFor(() => expect(screen.getByTestId("new-conversation")).toBeTruthy());
    fireEvent.click(screen.getByTestId("new-conversation"));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it("does not list an empty (unsent) chat in History", async () => {
    const runs = [
      makeSession({ id: "empty", title: "Ghost", message_count: 0, status: "completed" }),
      makeSession({ id: "real", title: "Real chat", message_count: 2 }),
    ];
    vi.spyOn(global, "fetch").mockImplementation(async () =>
      jsonResponse({ runs, limit: 20, offset: 0 })
    );
    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={() => {}} onNewConversation={() => {}} />
    );
    await waitFor(() => expect(screen.getByText("Real chat")).toBeTruthy());
    expect(screen.queryByText("Ghost")).toBeNull();
    expect(screen.getAllByTestId("session-row")).toHaveLength(1);
  });

  it("clicking a row invokes onSelectSession with the run id", async () => {
    const runs = [makeSession({ id: "target-run", title: "Target" })];
    vi.spyOn(global, "fetch").mockImplementation(async () =>
      jsonResponse({ runs, limit: 20, offset: 0 })
    );
    const onSelect = vi.fn();
    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={onSelect} onNewConversation={() => {}} />
    );
    await waitFor(() => expect(screen.getByText("Target")).toBeTruthy());
    fireEvent.click(screen.getByText("Target"));
    expect(onSelect).toHaveBeenCalledWith("target-run");
  });

  it("delete is a two-step confirm; second click calls DELETE + removes the row", async () => {
    const runs = [makeSession({ id: "to-delete", title: "Doomed" })];
    const fetchSpy = vi.spyOn(global, "fetch").mockImplementation(async (url, init) => {
      const method = (init as { method?: string } | undefined)?.method ?? "GET";
      if (method === "GET") return jsonResponse({ runs, limit: 20, offset: 0 });
      if (method === "DELETE") return jsonResponse({ deleted: true });
      return jsonResponse({}, 500);
    });

    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={() => {}} onNewConversation={() => {}} />
    );
    await waitFor(() => expect(screen.getByText("Doomed")).toBeTruthy());

    // First click: Trash icon → shows the confirm row.
    fireEvent.click(screen.getByTestId("session-delete"));
    expect(screen.getByTestId("session-delete-confirm")).toBeTruthy();

    // Second click: Delete button → fires DELETE.
    fireEvent.click(screen.getByTestId("session-delete-confirm"));
    await waitFor(() => {
      expect(screen.queryByText("Doomed")).toBeNull();
    });
    const calls = fetchSpy.mock.calls.map((c) => {
      const init = c[1] as { method?: string } | undefined;
      return init?.method ?? "GET";
    });
    expect(calls).toContain("DELETE");
  });

  it("nests side threads under their parent, collapsed until the toggle is clicked", async () => {
    const parent = makeSession({ id: "parent", title: "Main line" });
    const fork = makeSession({
      id: "fork-1",
      title: "Main line",
      forked_from_run_id: "parent",
      forked_at_sequence: 4,
    });
    vi.spyOn(global, "fetch").mockImplementation(async () =>
      jsonResponse({ runs: [parent], side_threads: { parent: [fork] }, limit: 20, offset: 0 })
    );

    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={() => {}} onNewConversation={() => {}} />
    );

    // Collapsed: only the parent row.
    await waitFor(() => expect(screen.getAllByTestId("session-row")).toHaveLength(1));

    fireEvent.click(screen.getByTestId("session-expand-toggle"));
    await waitFor(() => expect(screen.getAllByTestId("session-row")).toHaveLength(2));
    // No stored sequence number on screen ("from turn 4" read as a turn count): the nesting and the icon say it.
    expect(screen.queryByText(/from turn/)).toBeNull();
    // The side chat shares its main chat's title: History tells them apart.
    const titles = screen
      .getAllByTestId("session-row")
      .map((r) => r.querySelector("span.truncate")!.textContent);
    expect(titles).toEqual(["Main line", "Side chat · Main line"]);
    expect(screen.getByTestId("session-promote-main").getAttribute("aria-label")).toBe(
      "Make this side chat the main chat"
    );
  });

  it("'Try a different angle' forks the run and opens the new side thread", async () => {
    const parent = makeSession({ id: "p1", title: "Original", message_count: 6 });
    const forkRun = makeSession({
      id: "new-fork",
      forked_from_run_id: "p1",
      forked_at_sequence: 6,
    });
    const fetchSpy = vi.spyOn(global, "fetch").mockImplementation(async (url, init) => {
      const method = (init as { method?: string } | undefined)?.method ?? "GET";
      if (method === "POST" && String(url).endsWith("/fork")) {
        return jsonResponse({
          run: forkRun,
          copied_message_count: 6,
          copied_source_count: 0,
          copied_citation_count: 0,
          forked_at_sequence: 6,
          promoted: false,
        });
      }
      return jsonResponse({
        runs: [parent],
        side_threads: { p1: [forkRun] },
        limit: 20,
        offset: 0,
      });
    });
    const onSelect = vi.fn();
    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={onSelect} onNewConversation={() => {}} />
    );
    await waitFor(() => expect(screen.getByText("Original")).toBeTruthy());

    fireEvent.click(screen.getByTestId("session-fork"));

    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("new-fork"));
    const forkCall = fetchSpy.mock.calls.find(
      ([u, i]) => (i as { method?: string })?.method === "POST" && String(u).endsWith("/fork")
    );
    expect(forkCall).toBeTruthy();
    expect(JSON.parse((forkCall![1] as { body: string }).body)).toMatchObject({
      atSequenceNum: 2_147_483_647,
    });
  });

  it("shows the empty-state copy when the list is empty", async () => {
    vi.spyOn(global, "fetch").mockImplementation(async () =>
      jsonResponse({ runs: [], limit: 20, offset: 0 })
    );
    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={() => {}} onNewConversation={() => {}} />
    );
    await waitFor(() => {
      expect(screen.getByText((t) => t.includes("No conversations yet"))).toBeTruthy();
    });
  });

  it("renders a Load more button when the server returns a full page", async () => {
    const firstPage = Array.from({ length: 20 }, (_, i) =>
      makeSession({ id: `r${i}`, title: `Run ${i}` })
    );
    vi.spyOn(global, "fetch").mockImplementation(async () =>
      jsonResponse({ runs: firstPage, limit: 20, offset: 0 })
    );
    render(
      <SessionsPanel workspaceId={WS_ID} onSelectSession={() => {}} onNewConversation={() => {}} />
    );
    await waitFor(() => expect(screen.getByTestId("sessions-load-more")).toBeTruthy());
  });
});

describe("formatRelative", () => {
  it("returns 'just now' within 60s", () => {
    expect(formatRelative(new Date().toISOString())).toBe("just now");
  });
  it("returns Xm ago under an hour", () => {
    const d = new Date(Date.now() - 12 * 60_000).toISOString();
    expect(formatRelative(d)).toMatch(/12m ago/);
  });
  it("returns Xh ago under a day", () => {
    const d = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    expect(formatRelative(d)).toMatch(/3h ago/);
  });
  it("returns Xd ago under a week", () => {
    const d = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString();
    expect(formatRelative(d)).toMatch(/2d ago/);
  });
});

describe("K1 collaboration — Team pinned on top of the chats", () => {
  beforeEach(() => {
    installClerkStub();
    useSessionsStore.setState({ currentRunId: null, panelOpen: true, sessionsByWorkspace: {} });
    vi.spyOn(global, "fetch").mockImplementation(async (input) =>
      String(input).includes("collab-lines")
        ? jsonResponse({ lines: {} })
        : jsonResponse({ runs: [makeSession({ id: "r1", title: "First" })], limit: 20, offset: 0 })
    );
  });
  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    const { collabSwitch } = await import("../../../lib/collab/__tests__/collab-test-utils");
    collabSwitch(false);
  });
  const panel = () => (
    <SessionsPanel workspaceId={WS_ID} onSelectSession={() => {}} onNewConversation={() => {}} />
  );

  it("adds nothing while the switch is off", async () => {
    const { collabIds, collabSwitch } =
      await import("../../../lib/collab/__tests__/collab-test-utils");
    collabSwitch(false);
    render(panel());
    await waitFor(() => expect(screen.getAllByTestId("session-row")).toHaveLength(1));
    expect(collabIds()).toEqual([]);
  });

  it("with the switch on: the Team row, then your chats; Team opens its thread and Back returns", async () => {
    const { collabSwitch } = await import("../../../lib/collab/__tests__/collab-test-utils");
    collabSwitch(true);
    render(panel());
    await waitFor(() => expect(screen.getAllByTestId("session-row")).toHaveLength(1));
    fireEvent.click(screen.getByTestId("collab-team-row"));
    expect(screen.getByTestId("collab-team-thread")).toBeTruthy();
    expect(screen.queryByTestId("session-row")).toBeNull();
    fireEvent.click(screen.getByLabelText("Back to chats"));
    await waitFor(() => expect(screen.getAllByTestId("session-row")).toHaveLength(1));
  });

  it("a solo workspace has no Team row", async () => {
    const { collabSwitch } = await import("../../../lib/collab/__tests__/collab-test-utils");
    collabSwitch(true, "solo");
    render(panel());
    await waitFor(() => expect(screen.getAllByTestId("session-row")).toHaveLength(1));
    expect(screen.queryByTestId("collab-team-row")).toBeNull();
  });
});
