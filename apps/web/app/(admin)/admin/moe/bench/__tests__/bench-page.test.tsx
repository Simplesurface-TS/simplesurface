// @vitest-environment jsdom

/**
 * The bench page: the runs list (Runs tab) and the trace-off hint render from the runs route; a turn the docked chat
 * runs is followed from its relayed frames; and the thread view renders a cite segment as a link to the source's
 * address. apiFetch is mocked by path; nothing touches a server.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));

vi.mock("@/lib/api", () => ({
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  apiGetSimpleDoc: vi.fn(),
  ApiUnreachableError: class extends Error {},
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true }),
}));

// The evals run turns through runMoe.
const { runMoeImpl } = vi.hoisted(() => ({ runMoeImpl: vi.fn() }));
vi.mock("@/lib/moe-run", () => ({ runMoe: (o: unknown) => runMoeImpl(o) }));

// The docked chat is the app's: a stand-in here. Its turns reach the bench as relayed frames.
vi.mock("@/components/workspace/moe-prompt-lazy", () => ({
  MoePrompt: () => <div data-testid="real-chat" />,
}));

// The Map tab is the page's default and its canvas is slow to draw in jsdom; these tests are not about it.
vi.mock("@xyflow/react", async (importActual) =>
  (await import("../../bench-next/__tests__/xyflow-mock")).xyflowStandIn(await importActual())
);

import MoeBenchPage from "../page";
import { StepsTable, rowsFromSteps } from "../steps-panel";
import { EvalsPanel } from "../evals-panel";
import { ContentStoreContext, type ContentStore } from "@/lib/moe-bench/content-api";
import { evalWaits } from "@/lib/moe-bench/eval-runner";
import { contentModeOf } from "@/lib/moe-bench-dock";
import { segmentsToMarkdown } from "@/lib/moe-bench/thread";
import { ThreadView } from "../thread-view";
import { useSessionsStore } from "@/lib/sessions-store";

const RUN = {
  runId: "11111111-1111-4111-8111-111111111111",
  roundId: "round-1",
  workspaceId: "ws-1",
  ask: "Atlas Copco 2025 revenue",
  startedAt: "2026-10-15T10:00:00.000Z",
  ms: 42_000,
  usd: 0.1234,
  outcome: "ok",
  steps: 31,
};

function routes(runsBody: unknown) {
  apiFetchImpl.mockImplementation((path: string) => {
    if (path.startsWith("/admin/moe/bench/runs")) return Promise.resolve(runsBody);
    if (path === "/admin/moe/bench/sets") return Promise.resolve({ sets: [] });
    if (path.startsWith("/admin/moe/bench/batches")) return Promise.resolve({ batches: [] });
    return Promise.reject(new Error(`unexpected ${path}`));
  });
}

const openTab = (name: string) =>
  fireEvent.click(screen.getByText(name, { selector: '[role="tab"]' }));

// The eval runner's own waits (the turn's done row, the chat read for a card) are zero here: the panel tests answer
// only the routes they name, so a real wait would run to its limit.
const REAL_WAITS = { ...evalWaits };

beforeEach(() => {
  Object.assign(evalWaits, {
    recordPollMs: 0,
    recordGraceMs: 0,
    recordFloorMs: 0,
    offerRetryMs: 0,
  });
  apiFetchImpl.mockReset();
  runMoeImpl.mockReset();
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  Object.assign(evalWaits, REAL_WAITS);
  cleanup();
});

// The whole bench page (React Flow map, inspector, dock) mounts in jsdom here: ~2-4 s a test locally, but twice as
// slow again on a loaded shared CI runner (CI 39780995303 / 39785222221 timed out at 15 s), so these get 60 s each,
// as vitest.config.ts asks for genuinely heavy tests.
describe("MoeBenchPage", { timeout: 60_000 }, () => {
  it("lists the recorded runs and shows no hint when the record is on", async () => {
    routes({ traceOn: true, runs: [RUN] });
    render(<MoeBenchPage />);
    openTab("Runs");

    const picker = await screen.findByLabelText("Runs");
    await waitFor(() => {
      expect(within(picker).getByText(/Atlas Copco 2025 revenue/)).toBeTruthy();
    });
    expect(within(picker).getByText(/ok · 42\.0 s · \$0\.123/)).toBeTruthy();
    expect(screen.queryByTestId("trace-off-hint")).toBeNull();
    expect(apiFetchImpl).toHaveBeenCalledWith("/admin/moe/bench/runs?limit=50", undefined);
  });

  it("says the turn record is off when traceOn is false", async () => {
    routes({ traceOn: false, runs: [] });
    render(<MoeBenchPage />);

    const hint = await screen.findByTestId("trace-off-hint");
    expect(hint.textContent).toMatch(/MOE_TRACE/);
    openTab("Runs");
    expect(await screen.findByText("No recorded runs yet")).toBeTruthy();
  });

  it("has no composer of its own: the docked chat is the only way to run a turn", async () => {
    routes({ traceOn: true, runs: [] });
    render(<MoeBenchPage />);
    await screen.findByTestId("bench-dock");
    expect(screen.queryByLabelText("Ask Moe")).toBeNull();
    expect(screen.queryByText("New thread", { selector: "button" })).toBeNull();
    expect(screen.getByTestId("bench-dock-start")).toBeTruthy();
  });

  it("says the bench routes are off when the runs call 404s", async () => {
    apiFetchImpl.mockImplementation(() =>
      Promise.reject(Object.assign(new Error("HTTP 404"), { status: 404 }))
    );
    render(<MoeBenchPage />);
    expect(await screen.findByText("Moe bench routes are off (MOE_BENCH)")).toBeTruthy();
  });

  it("says what you can do on every tab", async () => {
    routes({ traceOn: true, runs: [] });
    render(<MoeBenchPage />);
    await screen.findByTestId("bench-dock");
    const tabs: [string, string][] = [
      ["Map", "here-map"],
      ["Steps", "here-steps"],
      ["Runs", "here-runs"],
      ["Evals", "here-evals"],
      ["Workflows", "here-workflows"],
      ["simpledoc", "here-document"],
    ];
    for (const [tab, id] of tabs) {
      openTab(tab);
      expect(screen.getByTestId(id).textContent!.length).toBeGreaterThan(20);
    }
  });

  it("opens the guided tour once by itself; Close remembers it, and the header button opens it again", async () => {
    routes({ traceOn: true, runs: [] });
    const { unmount } = render(<MoeBenchPage />);
    expect(await screen.findByTestId("bench-tour")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close the tour" }));
    expect(screen.queryByTestId("bench-tour")).toBeNull();
    expect(window.localStorage.getItem("moe-bench-tour-seen")).toBe("1");
    unmount();

    render(<MoeBenchPage />);
    await screen.findByTestId("bench-dock");
    expect(screen.queryByTestId("bench-tour")).toBeNull();
    fireEvent.click(screen.getByTestId("tour-open"));
    expect(screen.getByTestId("bench-tour")).toBeTruthy();
    // "Show me" on step 1 puts the bench in Watch on the Map.
    fireEvent.click(screen.getByTestId("tour-show"));
    expect(
      screen.getByText("Map", { selector: '[role="tab"]' }).getAttribute("aria-selected")
    ).toBe("true");
  });

  it("keeps the Evals set and batch picks across a tab switch, and reads the sets once", async () => {
    const BATCH = {
      batchId: "b-1",
      setId: "golden",
      createdAt: "2026-11-06T10:00:00.000Z",
      passed: 1,
      total: 1,
      usd: 0.01,
      ms: 1000,
      tier: "casual",
    };
    apiFetchImpl.mockImplementation((path: string) => {
      if (path.startsWith("/admin/moe/bench/runs"))
        return Promise.resolve({ traceOn: true, runs: [] });
      if (path === "/admin/moe/bench/sets")
        return Promise.resolve({
          sets: [
            { id: "decks", version: 1, title: "Decks", cases: 1, turns: 1 },
            { id: "golden", version: 1, title: "Golden", cases: 2, turns: 2 },
          ],
        });
      if (path.startsWith("/admin/moe/bench/batches"))
        return Promise.resolve({ batches: path.includes("golden") ? [BATCH] : [] });
      if (path.startsWith("/admin/moe/bench/results")) return Promise.resolve({ results: [] });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    render(<MoeBenchPage />);
    // The first load reads no sets: the Evals tab mounts when it is first opened.
    await screen.findByTestId("bench-dock");
    expect(apiFetchImpl.mock.calls.some(([p]) => p === "/admin/moe/bench/sets")).toBe(false);
    openTab("Evals");
    await screen.findByRole("option", { name: "Golden (2 cases)" });
    fireEvent.change(screen.getByLabelText("Set"), { target: { value: "golden" } });
    await within(screen.getByLabelText("Batch")).findByRole("option", { name: /1\/1 passed/ });
    fireEvent.change(screen.getByLabelText("Batch"), { target: { value: "b-1" } });
    openTab("Map");
    openTab("Evals");
    expect((screen.getByLabelText("Set") as HTMLSelectElement).value).toBe("golden");
    expect((screen.getByLabelText("Batch") as HTMLSelectElement).value).toBe("b-1");
    expect(apiFetchImpl.mock.calls.filter(([p]) => p === "/admin/moe/bench/sets")).toHaveLength(1);
  });

  it("shows a plain line when the runs route fails", async () => {
    apiFetchImpl.mockImplementation(() =>
      Promise.reject(Object.assign(new Error("admin_required"), { status: 403 }))
    );
    render(<MoeBenchPage />);
    expect(await screen.findByText("This page is for platform admins.")).toBeTruthy();
  });
});

const RUN_ID = "11111111-1111-4111-8111-111111111111";

function activity(label: string, elapsedMs: number) {
  return {
    type: "activity",
    runId: RUN_ID,
    roundId: "round-1",
    phase: "run",
    round: 1,
    action: "check",
    label,
    elapsedMs,
    sourcesSoFar: 3,
    stepId: "a5",
    kind: "check",
  };
}

/** The docked chat in ws-1, and a relay for its frames. */
async function dockedTurn() {
  window.localStorage.setItem(
    "moe-bench-dock",
    JSON.stringify({ open: true, workspaceId: "ws-1", workspaceName: "bench dock x" })
  );
  render(<MoeBenchPage />);
  await screen.findByTestId("real-chat");
  const relay = new BroadcastChannel("moe-bench");
  return {
    send: (frame: Record<string, unknown>) => relay.postMessage({ frame, workspaceId: "ws-1" }),
    close: () => relay.close(),
  };
}

describe("MoeBenchPage following a docked turn", () => {
  it("shows a step that is updated under the same stepId once, with its latest words", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    apiFetchImpl.mockImplementation((path: string) => {
      if (path.startsWith("/admin/moe/bench/runs")) {
        return Promise.resolve({ traceOn: true, runs: [] });
      }
      return Promise.resolve({});
    });
    const relay = await dockedTurn();
    try {
      openTab("Steps");
      relay.send({ type: "run:started", runId: RUN_ID, roundId: "round-1" });
      relay.send(activity("Checking 6 claims against their sources", 1000));
      relay.send(activity("Checked 6 claims against their sources", 15_600));

      expect(await screen.findByText("Checked 6 claims against their sources")).toBeTruthy();
      expect(screen.queryByText("Checking 6 claims against their sources")).toBeNull();
      expect(screen.getAllByText(/claims against their sources/)).toHaveLength(1);
    } finally {
      relay.close();
    }
    const duplicateKey = errors.mock.calls.some((c) => String(c[0]).includes("same key"));
    errors.mockRestore();
    expect(duplicateKey).toBe(false);
  });

  it("when the turn is done: only the recorded rows, and the runs list stops saying running", async () => {
    let runsCalls = 0;
    const listed = (outcome: string) => ({
      traceOn: true,
      runs: [{ ...RUN, runId: RUN_ID, roundId: "round-1", workspaceId: "ws-1", outcome }],
    });
    apiFetchImpl.mockImplementation((path: string) => {
      if (path.startsWith("/admin/moe/bench/runs?")) {
        // Before the done row is written the turn is listed as running; after the steps load, ok.
        runsCalls += 1;
        return Promise.resolve(listed(runsCalls === 1 ? "running" : "ok"));
      }
      if (path.includes("/steps")) {
        return Promise.resolve({
          rounds: ["round-1"],
          done: true,
          steps: [
            {
              seq: 1,
              parentSeq: null,
              kind: "check",
              label: "Checked 6 claims",
              startedAt: "2026-10-15T10:00:00.000Z",
              endedAt: "2026-10-15T10:00:15.000Z",
              ms: 15_600,
              model: null,
              host: null,
              tokens: null,
              usd: 0,
              input: null,
              output: null,
            },
          ],
        });
      }
      if (path === `/workspaces/ws-1/moe/runs/${RUN_ID}`) {
        return Promise.resolve({ run: {}, messages: [], plans: [] });
      }
      if (path === `/workspaces/ws-1/sessions/${RUN_ID}/sources`) return Promise.resolve([]);
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    const relay = await dockedTurn();
    try {
      openTab("Runs");
      await screen.findByText(/running/, { selector: "option" });
      openTab("Steps");
      relay.send({ type: "run:started", runId: RUN_ID, roundId: "round-1" });
      relay.send(activity("Checking 6 claims against their sources", 15_600));
      relay.send({ type: "run:completed", runId: RUN_ID, roundId: "round-1" });

      expect(await screen.findByText("Recorded steps (1) · $0")).toBeTruthy();
      expect(screen.getByText("Checked 6 claims")).toBeTruthy();
      expect(screen.queryByText(/Checking 6 claims/)).toBeNull();
      openTab("Runs");
      await waitFor(() => {
        expect(screen.queryByText(/running/, { selector: "option" })).toBeNull();
      });
      expect(screen.getByText(/· ok ·/, { selector: "option" })).toBeTruthy();
      expect(runsCalls).toBe(2);
    } finally {
      relay.close();
    }
  });
});

describe("MoeBenchPage: Compare draft and live", { timeout: 60_000 }, () => {
  it("opens the evals form set to one turn and spends nothing until Start", async () => {
    const draftKey = {
      key: "prompt:agent.MOE_ROLE",
      kind: "prompt",
      label: "Moe's role",
      value: "text",
      slots: [],
      default: "You are Moe.",
      live: null,
      liveHash: "h",
      liveVersion: 41,
      defaultDrift: false,
      draft: {
        value: "You are Moe, briefly.",
        baseVersion: 41,
        baseHash: null,
        changedLive: false,
        tests: [],
        updatedAt: "2026-11-06T10:00:00.000Z",
      },
    };
    const calls: string[] = [];
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (path.startsWith("/admin/moe/bench/runs"))
        return Promise.resolve({ traceOn: true, runs: [] });
      if (path === "/admin/moe/bench/content/keys")
        return Promise.resolve({
          liveVersion: 41,
          storeOn: true,
          canPublish: true,
          keys: [draftKey],
        });
      if (path === "/admin/moe/bench/content/tests") return Promise.resolve({ keys: [] });
      if (path.startsWith("/admin/moe/bench/content/evals"))
        return Promise.reject(new Error("an eval was started"));
      return Promise.resolve({});
    });
    const relay = await dockedTurn();
    try {
      // A chat is open in the dock: the old Compare replayed it at once.
      act(() => useSessionsStore.setState({ currentRunId: "chat-1" }));
      const compare = await screen.findByRole("button", { name: "Compare draft and live" });
      fireEvent.click(compare);
      const panel = await screen.findByTestId("tests-evals-panel");
      expect(within(panel).getByRole("button", { name: "Start evals" })).toBeTruthy();
      expect((within(panel).getByLabelText("Turns") as HTMLInputElement).value).toBe("1");
      // Give any stray start a chance to go out.
      await new Promise((r) => setTimeout(r, 50));
      expect(calls.filter((c) => c.includes("/content/evals"))).toEqual([]);
      expect(runMoeImpl).not.toHaveBeenCalled();
    } finally {
      relay.close();
      useSessionsStore.setState({ currentRunId: null });
    }
  });
});

describe("StepsTable: a row's input and output", () => {
  const step = {
    seq: 1,
    parentSeq: null,
    kind: "search" as const,
    label: "exa",
    startedAt: "2026-10-19T10:00:00.000Z",
    endedAt: null,
    ms: 5,
    model: null,
    host: null,
    tokens: null,
    usd: 0,
    input: { query: "atlas copco revenue" },
    output: { results: ["a", "b"] },
  };

  it("builds nothing for a closed disclosure: no <pre> until it is opened, and none again once closed", () => {
    const { container } = render(<StepsTable rows={rowsFromSteps([step])} />);
    // A closed row lays out nothing of its record; opening it shows the disclosures, still closed.
    expect(container.querySelectorAll("details")).toHaveLength(0);
    fireEvent.click(screen.getByLabelText("Open row 1 exa"));
    const details = Array.from(container.querySelectorAll("details"));
    expect(details.map((d) => d.querySelector("summary")?.textContent)).toEqual([
      "Input",
      "Output",
    ]);
    expect(container.querySelectorAll("pre")).toHaveLength(0);
    expect(container.textContent).not.toMatch(/atlas copco revenue/);

    // The browser opens a <details> and tells React with a toggle event.
    const input = details[0]!;
    input.open = true;
    fireEvent(input, new Event("toggle"));
    const pres = container.querySelectorAll("pre");
    expect(pres).toHaveLength(1);
    expect(pres[0]!.textContent).toBe("atlas copco revenue");
    expect(container.textContent).not.toMatch(/"results"/);

    input.open = false;
    fireEvent(input, new Event("toggle"));
    expect(container.querySelectorAll("pre")).toHaveLength(0);
  });
});

describe("ThreadView", () => {
  const sources = [
    {
      id: "row-1",
      source_id: "s3",
      url: "https://example.com/annual-report?y=2025",
      title: "Annual report",
      published_at: null,
      excerpt: "",
      created_at: "2026-10-15T10:00:00.000Z",
    },
  ];
  const messages = [
    {
      id: "m1",
      role: "assistant" as const,
      segments: [
        { type: "text", text: "Revenue was 5.6 bn" },
        { type: "cite", toolUseId: "tu1", sourceIds: ["s3"] },
        { type: "text", text: ". Done." },
        { type: "document", documentId: "d1", title: "Report", format: "simpledoc" },
      ],
    },
  ];

  it("renders a cite segment as a link to the source in a new tab", () => {
    render(<ThreadView messages={messages} sources={sources} running={false} />);
    const link = screen.getByRole("link", { name: "S3" });
    expect(link.getAttribute("href")).toBe("https://example.com/annual-report?y=2025");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noreferrer");
    expect(screen.getByText("Document: Report (simpledoc)")).toBeTruthy();
  });

  it("keeps a cite whose source is unknown as plain text, not a link", () => {
    render(<ThreadView messages={messages} sources={[]} running={false} />);
    expect(screen.queryByRole("link", { name: "S3" })).toBeNull();
    expect(screen.getByText(/\[S3\]/)).toBeTruthy();
  });

  it("puts the cite inline after the sentence it supports", () => {
    expect(segmentsToMarkdown(messages[0]!.segments, sources)).toBe(
      "Revenue was 5.6 bn [S3](<https://example.com/annual-report?y=2025>). Done."
    );
  });
});

describe("EvalsPanel tier picker", () => {
  const SET_ROUTES = (path: string) => {
    if (path === "/admin/moe/bench/sets") {
      return Promise.resolve({
        sets: [{ id: "core", version: 1, title: "Core", cases: 1, turns: 1 }],
      });
    }
    if (path.startsWith("/admin/moe/bench/batches")) return Promise.resolve({ batches: [] });
    return undefined;
  };

  it("defaults to casual, runs the set at the tier picked, shows the tier with the results, and says when a turn finished", async () => {
    apiFetchImpl.mockImplementation((path: string) => {
      const set = SET_ROUTES(path);
      if (set) return set;
      if (path === "/admin/moe/bench/set-core" || path.startsWith("/admin/moe/bench/sets/")) {
        return Promise.resolve({
          schema: 1,
          id: "core",
          version: 1,
          title: "Core",
          cases: [
            {
              id: "atlas",
              title: "Atlas",
              turns: [{ ask: "Atlas Copco 2025 revenue", expect: [{ type: "answered" }] }],
            },
          ],
        });
      }
      if (path === "/workspaces") return Promise.resolve({ id: "ws-1" });
      if (path === "/admin/moe/bench/grade") {
        return Promise.resolve({
          resultId: "res",
          tier: "serious",
          passed: true,
          checks: [{ type: "answered", pass: true, detail: "ok" }],
          usd: 0.05,
          ms: 1000,
        });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    runMoeImpl.mockImplementation((opts: Record<string, unknown>) => {
      queueMicrotask(() => {
        (opts.onRunStarted as (id: string) => void)("run-1");
        (opts.onFrame as (f: unknown) => void)({ roundId: "round-1" });
        (opts.onRunCompleted as (s: unknown) => void)({ runId: "run-1" });
      });
      return vi.fn();
    });

    // The page reads its runs list again when told (no manual Refresh after a set's turn).
    const onTurnSettled = vi.fn();
    render(<EvalsPanel onTurnSettled={onTurnSettled} />);
    expect(await screen.findByRole("option", { name: "Core (1 cases)" })).toBeTruthy();
    const picker = screen.getByLabelText("Tier") as HTMLSelectElement;
    expect(picker.value).toBe("casual");
    expect(
      within(picker)
        .getAllByRole("option")
        .map((o) => o.textContent)
    ).toEqual(["Casual", "Serious"]);

    fireEvent.change(picker, { target: { value: "serious" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));

    const tier = await screen.findByTestId("batch-tier", {}, { timeout: 8000 });
    expect(tier.textContent).toBe(" · Tier serious");
    expect(runMoeImpl).toHaveBeenCalledTimes(1);
    expect(runMoeImpl.mock.calls[0]![0]).toMatchObject({ tier: "serious" });
    // The one turn was graded: told once, not on a timer.
    expect(onTurnSettled).toHaveBeenCalledTimes(1);
  });

  it("an earlier batch reads back with the tier the API reports on it", async () => {
    apiFetchImpl.mockImplementation((path: string) => {
      if (path === "/admin/moe/bench/sets") {
        return Promise.resolve({
          sets: [{ id: "core", version: 1, title: "Core", cases: 1, turns: 1 }],
        });
      }
      if (path.startsWith("/admin/moe/bench/batches")) {
        const batch = (batchId: string, extra: object = {}) => ({
          batchId,
          setId: "core",
          createdAt: "2026-10-15T10:00:00.000Z",
          passed: 1,
          total: 1,
          usd: 0.5,
          ms: 1000,
          ...extra,
        });
        return Promise.resolve({
          batches: [batch("b1", { tier: "serious" }), batch("b2", { tier: "casual" })],
        });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    render(<EvalsPanel />);
    const select = await screen.findByLabelText("Batch");
    await waitFor(() => expect(within(select).getAllByRole("option")).toHaveLength(3));
    const texts = within(select)
      .getAllByRole("option")
      .map((o) => o.textContent ?? "");
    expect(texts[1]).toMatch(/ · serious$/);
    expect(texts[2]).toMatch(/ · casual$/);
  });
});

describe("EvalsPanel", () => {
  it("reads the wrapped sets, batches and results routes", async () => {
    apiFetchImpl.mockImplementation((path: string) => {
      if (path === "/admin/moe/bench/sets") {
        return Promise.resolve({
          sets: [{ id: "core", version: 1, title: "Core", cases: 6, turns: 8 }],
        });
      }
      if (path.startsWith("/admin/moe/bench/batches")) {
        return Promise.resolve({
          batches: [
            {
              batchId: "b1",
              setId: "core",
              createdAt: "2026-10-15T10:00:00.000Z",
              passed: 7,
              total: 8,
              usd: 1.2,
              ms: 300_000,
            },
          ],
        });
      }
      if (path.startsWith("/admin/moe/bench/results")) {
        return Promise.resolve({
          results: [
            {
              id: "r1",
              batchId: "b1",
              setId: "core",
              setVersion: 1,
              caseId: "atlas",
              turnIndex: 0,
              runId: "run",
              roundId: "round",
              workspaceId: "ws",
              passed: true,
              checks: [{ type: "answered", pass: true, detail: "ok" }],
              usd: 0.1,
              ms: 1000,
              createdAt: "2026-10-15T10:00:00.000Z",
            },
          ],
        });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    render(<EvalsPanel />);

    expect(await screen.findByRole("option", { name: "Core (6 cases)" })).toBeTruthy();
    const select = screen.getByLabelText("Batch");
    const batch = await waitFor(() => {
      const opt = within(select).getByRole("option", { name: /7\/8 passed/ });
      return opt as HTMLOptionElement;
    });
    fireEvent.change(select, { target: { value: batch.value } });
    expect(await screen.findByTestId("check-chip")).toBeTruthy();
  });
});

describe("EvalsPanel runs on drafts", () => {
  const SETS = {
    sets: [
      { id: "decks", version: 1, title: "Decks", cases: 1, turns: 1 },
      { id: "golden", version: 1, title: "Golden", cases: 1, turns: 1, contentKey: "set:golden" },
    ],
  };
  const SET_BODY = {
    schema: 1,
    id: "decks",
    version: 1,
    title: "Decks",
    cases: [
      {
        id: "d1",
        title: "D1",
        turns: [{ ask: "Make a deck", expect: [{ type: "answered" }] }],
      },
    ],
  };
  const storeWith = (drafts: unknown[]) =>
    ({ drafts, rowOf: () => null }) as unknown as ContentStore;
  const routesFor = () =>
    apiFetchImpl.mockImplementation((path: string) => {
      if (path === "/admin/moe/bench/sets") return Promise.resolve(SETS);
      if (path.startsWith("/admin/moe/bench/batches")) return Promise.resolve({ batches: [] });
      if (path.startsWith("/admin/moe/bench/sets/")) return Promise.resolve(SET_BODY);
      if (path === "/workspaces") return Promise.resolve({ id: "ws-1" });
      return Promise.reject(new Error(`unexpected ${path}`));
    });

  it("offers the checkbox on a set that is not stored content, and runs it on the drafts when ticked", async () => {
    routesFor();
    runMoeImpl.mockReturnValue(vi.fn());
    render(
      <ContentStoreContext.Provider value={storeWith([{ key: "model:slides.casual" }])}>
        <EvalsPanel />
      </ContentStoreContext.Provider>
    );
    await screen.findByRole("option", { name: "Decks (1 cases)" });
    fireEvent.change(screen.getByLabelText("Set"), { target: { value: "decks" } });
    const box = (await screen.findByLabelText("Run on my drafts")) as HTMLInputElement;
    expect(box.disabled).toBe(false);
    expect(screen.queryByText("View or edit the set")).toBeNull();
    fireEvent.click(box);
    expect(box.checked).toBe(true);
    // Switching to the stored set keeps the control and adds the editor button.
    fireEvent.change(screen.getByLabelText("Set"), { target: { value: "golden" } });
    expect(await screen.findByText("View or edit the set")).toBeTruthy();
    expect((screen.getByLabelText("Run on my drafts") as HTMLInputElement).disabled).toBe(false);
  });

  it("a ticked run sends the set's turns in draft mode, an unticked one in live mode", async () => {
    const modes: string[] = [];
    apiFetchImpl.mockImplementation((path: string) => {
      if (path === "/admin/moe/bench/sets") return Promise.resolve(SETS);
      if (path.startsWith("/admin/moe/bench/batches")) return Promise.resolve({ batches: [] });
      if (path.startsWith("/admin/moe/bench/sets/")) return Promise.resolve(SET_BODY);
      if (path === "/workspaces") return Promise.resolve({ id: "ws-1" });
      if (path === "/admin/moe/bench/grade")
        return Promise.resolve({
          resultId: "res",
          tier: "casual",
          passed: true,
          checks: [{ type: "answered", pass: true, detail: "ok" }],
          usd: 0.05,
          ms: 1000,
        });
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    runMoeImpl.mockImplementation((opts: Record<string, unknown>) => {
      modes.push(contentModeOf(opts.workspaceId as string));
      queueMicrotask(() => {
        (opts.onRunStarted as (id: string) => void)("run-1");
        (opts.onFrame as (f: unknown) => void)({ roundId: "round-1" });
        (opts.onRunCompleted as (s: unknown) => void)({ runId: "run-1" });
      });
      return vi.fn();
    });
    render(
      <ContentStoreContext.Provider value={storeWith([{ key: "model:slides.casual" }])}>
        <EvalsPanel />
      </ContentStoreContext.Provider>
    );
    await screen.findByRole("option", { name: "Decks (1 cases)" });
    fireEvent.change(screen.getByLabelText("Set"), { target: { value: "decks" } });
    fireEvent.click(await screen.findByLabelText("Run on my drafts"));
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(modes).toEqual(["draft"]), { timeout: 8000 });
    await screen.findByTestId("batch-tier", {}, { timeout: 8000 });
    fireEvent.click(screen.getByLabelText("Run on my drafts"));
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(modes).toEqual(["draft", "live"]), { timeout: 8000 });
  });

  it("is off, and says the published content runs, when the admin has no drafts", async () => {
    routesFor();
    render(
      <ContentStoreContext.Provider value={storeWith([])}>
        <EvalsPanel />
      </ContentStoreContext.Provider>
    );
    await screen.findByRole("option", { name: "Decks (1 cases)" });
    const box = (await screen.findByLabelText("Run on my drafts")) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(false);
    expect(screen.getByText("Runs the published content (no drafts)")).toBeTruthy();
  });
});

describe("EvalsPanel case picker", () => {
  let n = 0;
  function mockRoutes() {
    n = 0;
    apiFetchImpl.mockImplementation((path: string) => {
      if (path === "/admin/moe/bench/sets") {
        return Promise.resolve({
          sets: [{ id: "core", version: 1, title: "Core", cases: 2, turns: 2 }],
        });
      }
      if (path.startsWith("/admin/moe/bench/batches")) return Promise.resolve({ batches: [] });
      if (path.startsWith("/admin/moe/bench/results")) return Promise.resolve({ results: [] });
      if (path.startsWith("/admin/moe/bench/sets/")) {
        return Promise.resolve({
          schema: 1,
          id: "core",
          version: 1,
          title: "Core",
          cases: ["atlas", "vague"].map((id) => ({
            id,
            title: id === "atlas" ? "Atlas" : "Vague",
            turns: [{ ask: `ask ${id}`, expect: [{ type: "answered" }] }],
          })),
        });
      }
      if (path === "/workspaces") return Promise.resolve({ id: `ws-${++n}` });
      if (path === "/admin/moe/bench/grade") {
        return Promise.resolve({
          resultId: "res",
          tier: "casual",
          passed: true,
          checks: [{ type: "answered", pass: true, detail: "ok" }],
          usd: 0.05,
          ms: 1000,
        });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    let r = 0;
    runMoeImpl.mockImplementation((opts: Record<string, unknown>) => {
      const id = `run-${++r}`;
      queueMicrotask(() => {
        (opts.onRunStarted as (id: string) => void)(id);
        (opts.onFrame as (f: unknown) => void)({ roundId: `round-${r}` });
        (opts.onRunCompleted as (s: unknown) => void)({ runId: id });
      });
      return vi.fn();
    });
  }

  it("defaults to all cases with no Times box, and a Run plays the whole set", async () => {
    mockRoutes();
    render(<EvalsPanel />);
    const picker = (await screen.findByLabelText("Case")) as HTMLSelectElement;
    await waitFor(() => expect(within(picker).getAllByRole("option")).toHaveLength(3));
    expect(picker.value).toBe("");
    expect(within(picker).getAllByRole("option")[0]!.textContent).toBe("All cases");
    expect(screen.queryByLabelText("Times")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(runMoeImpl).toHaveBeenCalledTimes(2), { timeout: 8000 });
  });

  it("one case times three plays three fresh chats and shows three labelled rows", async () => {
    mockRoutes();
    render(<EvalsPanel />);
    const picker = (await screen.findByLabelText("Case")) as HTMLSelectElement;
    await waitFor(() => expect(within(picker).getAllByRole("option")).toHaveLength(3));
    fireEvent.change(picker, { target: { value: "vague" } });
    fireEvent.change(screen.getByLabelText("Times"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(screen.getAllByTestId("result-row")).toHaveLength(3), {
      timeout: 15000,
    });
    expect(runMoeImpl).toHaveBeenCalledTimes(3);
    expect(screen.getAllByTestId("row-repeat").map((e) => e.textContent?.trim())).toEqual([
      "· run 1 of 3",
      "· run 2 of 3",
      "· run 3 of 3",
    ]);
  }, 20000);
});

describe("EvalsPanel: one case on my drafts", () => {
  const SETS = {
    sets: [
      { id: "decks", version: 1, title: "Decks", cases: 2, turns: 2 },
      { id: "core", version: 1, title: "Core", cases: 2, turns: 2 },
    ],
  };
  const body = (id: string) => ({
    schema: 1,
    id,
    version: 1,
    title: id,
    cases: [
      { id: `${id}-a`, title: `${id} A`, turns: [{ ask: "one", expect: [{ type: "answered" }] }] },
      { id: `${id}-b`, title: `${id} B`, turns: [{ ask: "two", expect: [{ type: "answered" }] }] },
    ],
  });
  const storeWith = (drafts: unknown[], status?: string) =>
    ({ drafts, status, rowOf: () => null }) as unknown as ContentStore;
  /** What each turn's request carried, as the runner sends it: its workspace's mode and the case it played. */
  const sent: { mode: string; ask: unknown }[] = [];
  function mockRoutes() {
    sent.length = 0;
    apiFetchImpl.mockImplementation((path: string, init?: { body?: string }) => {
      if (path === "/admin/moe/bench/sets") return Promise.resolve(SETS);
      if (path.startsWith("/admin/moe/bench/batches")) return Promise.resolve({ batches: [] });
      if (path.startsWith("/admin/moe/bench/results")) return Promise.resolve({ results: [] });
      const m = /^\/admin\/moe\/bench\/sets\/([^?]+)/.exec(path);
      if (m) return Promise.resolve(body(m[1]!));
      if (path === "/workspaces") return Promise.resolve({ id: "ws-1" });
      if (path === "/admin/moe/bench/grade") {
        void init;
        return Promise.resolve({
          resultId: "res",
          tier: "casual",
          passed: true,
          checks: [{ type: "answered", pass: true, detail: "ok" }],
          usd: 0.05,
          ms: 1000,
        });
      }
      return Promise.reject(new Error(`unexpected ${path}`));
    });
    runMoeImpl.mockImplementation((opts: Record<string, unknown>) => {
      sent.push({ mode: contentModeOf(opts.workspaceId as string), ask: opts.prompt });
      queueMicrotask(() => {
        (opts.onRunStarted as (id: string) => void)("run-1");
        (opts.onFrame as (f: unknown) => void)({ roundId: "round-1" });
        (opts.onRunCompleted as (s: unknown) => void)({ runId: "run-1" });
      });
      return vi.fn();
    });
  }
  const box = () => screen.getByLabelText("Run on my drafts") as HTMLInputElement;
  const caseSel = () => screen.getByLabelText("Case") as HTMLSelectElement;
  async function ready(store: ContentStore) {
    const view = render(
      <ContentStoreContext.Provider value={store}>
        <EvalsPanel />
      </ContentStoreContext.Provider>
    );
    await screen.findByRole("option", { name: "Decks (2 cases)" });
    fireEvent.change(screen.getByLabelText("Set"), { target: { value: "decks" } });
    await waitFor(() => expect(within(caseSel()).getAllByRole("option")).toHaveLength(3));
    return view;
  }

  it("a single-case run with the box ticked sends its turn on the drafts", async () => {
    mockRoutes();
    await ready(storeWith([{ key: "model:slides.casual" }]));
    fireEvent.click(box());
    await waitFor(() => expect(within(caseSel()).getAllByRole("option")).toHaveLength(3));
    fireEvent.change(caseSel(), { target: { value: "decks-b" } });
    fireEvent.change(screen.getByLabelText("Times"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(sent).toHaveLength(2), { timeout: 8000 });
    expect(sent.map((t) => t.mode)).toEqual(["draft", "draft"]);
    expect(sent.map((t) => t.ask)).toEqual(["two", "two"]);
  }, 20000);

  it("the box and the tier keep their value across case, Times and set changes and after a run", async () => {
    mockRoutes();
    await ready(storeWith([{ key: "model:slides.casual" }]));
    fireEvent.change(screen.getByLabelText("Tier"), { target: { value: "serious" } });
    fireEvent.click(box());
    expect(box().checked).toBe(true);
    // Ticking the box does not undo the case picked after it.
    await waitFor(() => expect(within(caseSel()).getAllByRole("option")).toHaveLength(3));
    fireEvent.change(caseSel(), { target: { value: "decks-a" } });
    fireEvent.change(screen.getByLabelText("Times"), { target: { value: "3" } });
    fireEvent.change(caseSel(), { target: { value: "decks-b" } });
    expect(box().checked).toBe(true);
    // The drafts list is read again when the box is ticked; the case stays.
    fireEvent.click(box());
    fireEvent.click(box());
    await waitFor(() => expect(box().checked).toBe(true));
    expect(caseSel().value).toBe("decks-b");
    // A run.
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(sent.length).toBeGreaterThan(0), { timeout: 8000 });
    await screen.findByTestId("batch-tier", {}, { timeout: 8000 });
    expect(box().checked).toBe(true);
    expect((screen.getByLabelText("Tier") as HTMLSelectElement).value).toBe("serious");
    // Another set: the case starts again at all cases, the box and tier stay.
    fireEvent.change(screen.getByLabelText("Set"), { target: { value: "core" } });
    await waitFor(() => expect(within(caseSel()).getAllByRole("option")).toHaveLength(3));
    expect(caseSel().value).toBe("");
    expect(box().checked).toBe(true);
    expect((screen.getByLabelText("Tier") as HTMLSelectElement).value).toBe("serious");
  }, 30000);

  it("the tick is not lost while the drafts are still loading, and survives the panel being remounted", async () => {
    mockRoutes();
    const first = await ready(storeWith([{ key: "model:slides.casual" }]));
    fireEvent.click(box());
    first.unmount();
    // A fresh panel (the store has not loaded yet): the box is still ticked, and a run goes out on the drafts.
    render(
      <ContentStoreContext.Provider value={storeWith([], "loading")}>
        <EvalsPanel />
      </ContentStoreContext.Provider>
    );
    await screen.findByRole("option", { name: "Decks (2 cases)" });
    expect(box().checked).toBe(true);
    expect(box().disabled).toBe(false);
    await waitFor(() => expect(within(caseSel()).getAllByRole("option")).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(sent.length).toBeGreaterThan(0), { timeout: 8000 });
    expect(sent[0]!.mode).toBe("draft");
  }, 20000);
});
