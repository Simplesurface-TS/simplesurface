// @vitest-environment jsdom

/**
 * The Map tab, rendered whole through the bench page with the registry and steps routes mocked. It draws the registry
 * (six groups, a tile per node, dashed tiles for the nodes that write no rows), lights tiles from a past run's rows
 * and from a live run's frames and polled rows, lists unmapped rows, opens the inspector, replays by scrubber and Play,
 * and falls back to the page's own table when the registry route is not there.
 *
 * Drawing is slow in jsdom (1.5 to 3 s a render, more per replay step), so React Flow is a stand-in
 * (`xyflow-mock.tsx`: it renders each node's own component and nothing else) in every test but one: the live-run test
 * runs the real library (with a ResizeObserver shim) and asserts a tile lights, active from a frame and done from a
 * polled row, and that the dashed tiles are dashed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MOE_EDGES, MOE_LANES, MOE_NODES, MOE_STAGES } from "@simplesurface/shared";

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

const { runMoeImpl, chatMounts } = vi.hoisted(() => ({
  runMoeImpl: vi.fn(),
  chatMounts: { n: 0 },
}));
// The docked chat is the app's; here a stand-in that counts its mounts.
vi.mock("@/components/workspace/moe-prompt-lazy", async () => {
  const { useEffect } = await import("react");
  return {
    MoePrompt: () => {
      useEffect(() => {
        chatMounts.n += 1;
      }, []);
      return <div data-testid="real-chat" />;
    },
  };
});
vi.mock("@/lib/moe-run", () => ({ runMoe: (o: unknown) => runMoeImpl(o) }));
// The Document tab's editor is the app's (Yjs and a socket); a stand-in here.
vi.mock("@/components/workspace/simpledoc/simpledoc-editor-lazy", () => ({
  SimpleDocEditorLazy: ({ documentId }: { documentId: string }) => (
    <div data-testid="simpledoc-editor" data-document-id={documentId} />
  ),
}));

import { installFlowShims } from "./dom-shims";
import { canvas } from "../../bench-next/__tests__/xyflow-mock";
import MoeBenchPage from "../page";
import { openReport, showFiling } from "@/components/moe/filing/show-filing";
import { clearStepBodies } from "../step-bodies";

vi.mock("@xyflow/react", async (importActual) =>
  (await import("../../bench-next/__tests__/xyflow-mock")).xyflowStandIn(await importActual())
);

installFlowShims();

const RUN_ID = "11111111-1111-4111-8111-111111111111";

const RUN = {
  runId: RUN_ID,
  roundId: "round-1",
  workspaceId: "ws-1",
  ask: "Atlas Copco 2025 revenue",
  startedAt: "2026-10-19T10:00:00.000Z",
  ms: 42_000,
  usd: 0.1234,
  outcome: "ok",
  steps: 10,
  tier: "serious",
};

const REGISTRY = {
  stages: MOE_STAGES,
  lanes: MOE_LANES,
  nodes: MOE_NODES,
  edges: MOE_EDGES,
  environment: {
    tools: { xlsx: true },
    flags: { trace: true, bench: true },
    tiers: {
      casual: { research: { model: "kimi-k2", label: "Kimi K2", host: null } },
      serious: { research: { model: "claude-sonnet", label: "Claude Sonnet", host: "anthropic" } },
    },
  },
};

type Row = Record<string, unknown>;
function row(seq: number, kind: string, label: string, extra: Row = {}): Row {
  return {
    seq,
    parentSeq: null,
    kind,
    label,
    // One second apart: at ten times real time, a tenth of a second between rows.
    startedAt: new Date(Date.UTC(2026, 9, 19, 10, 0, seq)).toISOString(),
    endedAt: null,
    ms: 100,
    model: null,
    host: null,
    tokens: null,
    usd: 0,
    input: null,
    output: null,
    ...extra,
  };
}

const STEPS = [
  row(1, "gate", "gate"),
  row(2, "brief", "workspace"),
  row(3, "plan", "plan"),
  row(4, "model", "research", {
    ms: 20_000,
    usd: 0.05,
    model: "claude-sonnet",
    host: "anthropic",
  }),
  row(5, "note", "round 1"),
  row(6, "search", "exa", { usd: 0.007, ms: 900 }),
  row(7, "report", "put_in_report"),
  row(8, "check", "doubt", { parentSeq: 7 }),
  row(9, "note", "a label nobody mapped"),
  row(10, "done", "done"),
];

function routes(
  opts: {
    registry?: "ok" | "404";
    steps?: Row[];
    runs?: unknown[];
    linked?: unknown[];
    /** What the one-row read adds to a row: its bodies. */
    whole?: Row;
  } = {}
) {
  apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
    if (path === "/admin/moe/bench/registry") {
      return opts.registry === "404"
        ? Promise.reject(Object.assign(new Error("HTTP 404"), { status: 404 }))
        : Promise.resolve(REGISTRY);
    }
    if (path.startsWith("/admin/moe/bench/runs?")) {
      return Promise.resolve({ traceOn: true, runs: opts.runs ?? [RUN] });
    }
    const one = /\/steps\/(\d+)\?roundId=/.exec(path);
    if (one) {
      oneRowReads.push(path);
      const row = (opts.steps ?? STEPS).find((r) => r.seq === Number(one[1]));
      return row
        ? Promise.resolve({ step: { ...row, ...(opts.whole ?? {}) } })
        : Promise.reject(Object.assign(new Error("HTTP 404"), { status: 404 }));
    }
    if (path.includes("/steps")) {
      return Promise.resolve({
        rounds: ["round-1"],
        done: true,
        steps: opts.steps ?? STEPS,
        ...(opts.linked ? { scope: "turn", linked: opts.linked } : {}),
      });
    }
    if (path === "/workspaces" && init?.method === "POST") return Promise.resolve({ id: "ws-1" });
    if (path === `/workspaces/ws-1/moe/runs/${RUN_ID}`) {
      return Promise.resolve({ run: {}, messages: [], plans: [] });
    }
    if (path === `/workspaces/ws-1/sessions/${RUN_ID}/sources`) return Promise.resolve([]);
    return Promise.reject(new Error(`unexpected ${path}`));
  });
}

const oneRowReads: string[] = [];

// getByRole walks and styles every element of the page: seconds a query in jsdom with the map on screen. The queries
// below find the same controls by their text or label.
const button = (name: string) => screen.getByText(name, { selector: "button" });
const tile = (id: string) => screen.getByTestId(`tile-${id}`);
const stateOf = (id: string) => tile(id).getAttribute("data-state");

const openTab = (name: string) =>
  fireEvent.click(screen.getByText(name, { selector: '[role="tab"]' }));

/** A past run, picked from the Runs tab, then the Map. */
async function openPastRun() {
  render(<MoeBenchPage />);
  openTab("Runs");
  const picker = await screen.findByLabelText("Runs");
  await waitFor(() => expect(within(picker).getAllByRole("option")).toHaveLength(2));
  fireEvent.change(picker, { target: { value: `${RUN_ID}:round-1` } });
  openTab("Map");
  await waitFor(() => expect(stateOf("turn.gate")).toBe("done"));
}

/** Opens a node in the inspector, on one of its tabs. */
async function inspect(id: string, tab?: string) {
  fireEvent.click(within(tile(id)).getAllByRole("button")[0]!);
  const inspector = await screen.findByTestId("node-inspector");
  // A test names a tab by its id; the tab shows plain words ("Slots" reads "Parts").
  if (tab) fireEvent.click(inspector.querySelector(`[role="tab"][data-tab="${tab}"]`)!);
  return inspector;
}

beforeEach(() => {
  apiFetchImpl.mockReset();
  runMoeImpl.mockReset();
  document.documentElement.classList.remove("dark");
  canvas.real = false;
  canvas.nodes = null;
  canvas.edges = null;
  canvas.onNodesChange = null;
  canvas.nodesDraggable = null;
  window.localStorage.clear();
});
afterEach(() => cleanup());

describe("the docked chat beside every tab", () => {
  it("is mounted once: switching tabs never remounts it", async () => {
    routes();
    chatMounts.n = 0;
    window.localStorage.setItem(
      "moe-bench-dock",
      JSON.stringify({ open: true, workspaceId: "ws-dock", workspaceName: "bench dock x" })
    );
    render(<MoeBenchPage />);
    await screen.findByTestId("real-chat");
    for (const t of ["Steps", "Runs", "Evals", "Map", "Steps"]) {
      fireEvent.click(screen.getByText(t, { selector: '[role="tab"]' }));
      expect(screen.getByTestId("real-chat")).toBeTruthy();
    }
    expect(chatMounts.n).toBe(1);
  });
});

describe("the simpledoc tab", () => {
  /** The routes, plus the dock workspace's reports and a filing's parts (A's contract, mocked). */
  function docRoutes(linked?: unknown[]) {
    routes(linked ? { linked } : {});
    const base = apiFetchImpl.getMockImplementation()!;
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
      if (path === "/workspaces/ws-dock/documents")
        return Promise.resolve([
          {
            id: "d-1",
            workspaceId: "ws-dock",
            title: "The report",
            format: "simpledoc",
            updatedAt: "2026-10-20T10:00:00.000Z",
          },
        ]);
      if (path === "/admin/moe/bench/filings/fil-x")
        return Promise.resolve({
          filingId: "fil-x",
          chatId: RUN_ID,
          recordId: "rec-x",
          forRoundId: "round-1",
          parts: { documentId: "d-1", added: ["s3"], changed: [], removed: [], blocks: 2 },
          snapshot: { documentId: "d-1", parts: [] },
        });
      return base(path, init);
    });
  }
  const dockAt = () =>
    window.localStorage.setItem(
      "moe-bench-dock",
      JSON.stringify({ open: true, workspaceId: "ws-dock", workspaceName: "bench dock x" })
    );
  const docTab = () => screen.getByText("simpledoc", { selector: '[role="tab"]' });

  it("a Show from the docked chat opens it, beside the same chat", async () => {
    docRoutes();
    dockAt();
    chatMounts.n = 0;
    render(<MoeBenchPage />);
    await screen.findByTestId("real-chat");
    expect(docTab().getAttribute("aria-selected")).toBe("false");
    act(() => showFiling("d-1", "fil-x", "s3"));
    await waitFor(() => expect(docTab().getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByTestId("document-pane").closest("[hidden]")).toBeNull();
    expect(
      screen.getByText("Same simpledoc component as the app; bench workspace only")
    ).toBeTruthy();
    expect(chatMounts.n).toBe(1);
  });

  it("lights the filing of the turn on screen, with its turn", async () => {
    docRoutes([
      {
        recordId: "rec-x",
        scope: "filing",
        jobId: "fil-x",
        parentJobId: null,
        forRoundId: "round-1",
        messageId: null,
        startedAt: "2026-10-19T10:00:30.000Z",
        steps: 3,
        usd: 0,
      },
    ]);
    dockAt();
    await openPastRun();
    openTab("simpledoc");
    // The filing's report is not opened for it (stage-4 walk, Major 1): the tab says where it went.
    const line = await screen.findByTestId("doc-filed-elsewhere");
    expect(line.textContent).toContain("Turn 1 filed into “The report”");
    expect(screen.queryByTestId("filed-pill")).toBeNull();
    fireEvent.click(screen.getByTestId("doc-open-it"));
    expect((await screen.findByTestId("filed-pill")).textContent).toBe(
      "Filed in Turn 1 · 2 blocks"
    );
    // See change: the filing's before and after, in the job panel.
    fireEvent.click(screen.getByTestId("see-change"));
    const panel = await screen.findByTestId("job-panel");
    expect(within(panel).getByText("fil-x")).toBeTruthy();
    expect(within(panel).getByText("Filing")).toBeTruthy();
  });

  it("Steps lists the turn's filing with Before / after, which opens its record", async () => {
    docRoutes([
      {
        recordId: "rec-x",
        scope: "filing",
        jobId: "fil-x",
        parentJobId: null,
        forRoundId: "round-1",
        messageId: null,
        startedAt: "2026-10-19T10:00:30.000Z",
        steps: 3,
        usd: 0,
      },
    ]);
    dockAt();
    await openPastRun();
    openTab("Steps");
    const row = await screen.findByTestId("steps-filing-row");
    expect(row.textContent).toContain("fil-x");
    fireEvent.click(within(row).getByText("Before / after"));
    const panel = await screen.findByTestId("job-panel");
    expect(within(panel).getByText("fil-x")).toBeTruthy();
  });

  it("the report Moe makes for a filing opens there as New simpledoc from Moe; nothing else opens by itself", async () => {
    docRoutes();
    dockAt();
    render(<MoeBenchPage />);
    await screen.findByTestId("real-chat");
    openTab("simpledoc");
    await waitFor(() =>
      expect(screen.getByTestId("report-pick").querySelectorAll("option")).toHaveLength(2)
    );
    // Shown, and still nothing open.
    expect((screen.getByTestId("report-pick") as HTMLSelectElement).value).toBe("");
    act(() => openReport("d-1", "created"));
    await waitFor(() =>
      expect((screen.getByTestId("report-pick") as HTMLSelectElement).value).toBe("d-1")
    );
    expect(screen.getByTestId("from-moe-pill").textContent).toBe("New simpledoc from Moe");
  });
});

describe("Map tab: the canvas", () => {
  it("is the first tab and selected by default, with Steps, Runs, Evals, Workflows and Document after it", async () => {
    routes();
    render(<MoeBenchPage />);
    await screen.findByTestId("map-panel");
    const tabs = Array.from(
      document.querySelectorAll('[role="tablist"][aria-label="Bench"] [role="tab"]')
    );
    expect(tabs.map((t) => t.textContent)).toEqual([
      "Map",
      "Steps",
      "Runs",
      "Evals",
      "Workflows",
      "simpledoc",
    ]);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("map-panel")).toBeTruthy();
  });

  it("draws the registry as nodes only, a tile for every node with its stage and lane, dark until a run lights them", async () => {
    routes();
    render(<MoeBenchPage />);
    await waitFor(() => expect(screen.getByTestId("registry-source").textContent).toMatch(/API/));
    // No group or container nodes: the canvas holds the tiles (and the edges) only.
    expect(canvas.nodes!.every((n) => n.type === "moeTile")).toBe(true);
    // Stage and lane are chips on the node, not columns or bands.
    expect(within(tile("turn.research")).getByText("2 · Research")).toBeTruthy();
    expect(within(tile("turn.research")).getByText("fixed code")).toBeTruthy();
    expect(within(tile("render.offer")).getByText("on screen")).toBeTruthy();
    expect(tile("render.offer").getAttribute("data-lane")).toBe("render");
    const tiles = screen.getAllByTestId(/^tile-/);
    expect(tiles).toHaveLength(MOE_NODES.length);
    expect(tiles.every((t) => t.getAttribute("data-state") === "dark")).toBe(true);
    // Dashed (writes no rows yet) where the registry says so; the type on every box.
    expect(tile("turn.history").getAttribute("data-records")).toBe("no");
    expect(tile("job.xlsx.box").getAttribute("data-records")).toBe("no");
    expect(tile("turn.gate").getAttribute("data-records")).toBe("yes");
    expect(tile("turn.research").getAttribute("data-type")).toBe("model");
    expect(tile("tool.search").getAttribute("data-type")).toBe("tool");
    // No run on screen: no grey "not run" body yet, the caption instead.
    expect(tile("turn.research").getAttribute("data-run")).toBe("no");
    expect(screen.getByLabelText("Legend")).toBeTruthy();
  });

  it("draws from the page's own table when the registry route is not there, and says the environment is unknown", async () => {
    routes({ registry: "404" });
    render(<MoeBenchPage />);
    await waitFor(() =>
      expect(screen.getByTestId("registry-source").textContent).toMatch(/own copy/)
    );
    expect(screen.getAllByTestId(/^tile-/)).toHaveLength(MOE_NODES.length);
    const inspector = await inspect("turn.research", "Model");
    expect(within(inspector).getByText("environment unknown")).toBeTruthy();
  });

  it("follows the app's dark class", async () => {
    document.documentElement.classList.add("dark");
    routes();
    render(<MoeBenchPage />);
    await screen.findByTestId("map-panel");
    // The canvas is given the library's dark colour mode (the stand-in shows what it was given).
    await waitFor(() =>
      expect(screen.getByTestId("flow-stand-in").getAttribute("data-color-mode")).toBe("dark")
    );
  });
});

describe("Map tab: a past run", () => {
  it("lights the nodes the rows reach, with the doubt under a filing parent on the figure check", async () => {
    routes();
    await openPastRun();
    expect(stateOf("turn.gate")).toBe("done");
    expect(stateOf("turn.brief")).toBe("done");
    expect(stateOf("turn.research")).toBe("done");
    expect(stateOf("tool.search")).toBe("done");
    expect(stateOf("tool.put_in_report")).toBe("done");
    expect(stateOf("filing.figure_check")).toBe("done");
    expect(stateOf("turn.check.doubts")).toBe("dark");
    // Nodes that write no rows never light.
    expect(stateOf("turn.history")).toBe("dark");
    expect(stateOf("turn.meter")).toBe("dark");
    // A done tile says so with its time; a tool its calls; a node that did not run, "not run" on a grey body.
    expect(within(tile("turn.research")).getByText("done · 20.1 s")).toBeTruthy();
    expect(within(tile("tool.search")).getByText("1 call")).toBeTruthy();
    expect(within(tile("turn.check.doubts")).getByText("not run")).toBeTruthy();
    expect(tile("turn.check.doubts").getAttribute("data-run")).toBe("yes");
  });

  it("counts the rows no node claims and lists them on a click", async () => {
    routes();
    await openPastRun();
    const count = await screen.findByTestId("unmapped-count");
    expect(count.textContent).toBe("unmapped: 1");
    expect(screen.queryByTestId("unmapped-list")).toBeNull();
    fireEvent.click(count);
    expect(
      within(screen.getByTestId("unmapped-list")).getByText("note · a label nobody mapped")
    ).toBeTruthy();
  });

  it("shows no unmapped count when every row maps", async () => {
    routes({ steps: STEPS.filter((s) => s.seq !== 9) });
    await openPastRun();
    expect(screen.queryByTestId("unmapped-count")).toBeNull();
  });

  it("opens the inspector on a click: facts, model for the run's tier, totals, and the node's rows", async () => {
    routes();
    await openPastRun();
    const inspector = await inspect("turn.research", "Model");
    expect(within(inspector).getByRole("heading", { name: "Research loop" })).toBeTruthy();
    expect(
      within(inspector).getByText(
        "Moe calls its tools inside the budget, up to six calls a round; every passage it sees gets an evidence id."
      )
    ).toBeTruthy();
    // Both tiers, by name and host; the run's own tier (serious) outlined.
    const serious = within(inspector).getByTestId("model-tier-serious");
    expect(serious.textContent).toBe("seriousClaude Sonnet on anthropic");
    expect(serious.className).toMatch(/border-\[1\.5px\]/);
    expect(within(inspector).getByTestId("model-tier-casual").className).not.toMatch(
      /border-\[1\.5px\]/
    );
    fireEvent.click(within(inspector).getByText("Runs", { selector: '[role="tab"]' }));
    expect(inspector.querySelector('[data-testid="inspector-totals"]')!.textContent).toMatch(
      /2 rows · 20\.1 s · \$0\.050/
    );
    // Its rows, as in the Steps tab.
    expect(within(inspector).getByText("research")).toBeTruthy();
    expect(within(inspector).getByText("round 1")).toBeTruthy();
    expect(within(inspector).queryByText("gate")).toBeNull();
    expect(screen.getByTestId("inspector-state").textContent).toBe("Ran · 2 calls");
  });

  it("reads a model with no live host plainly, for a casual run", async () => {
    routes({ runs: [{ ...RUN, tier: "casual" }] });
    await openPastRun();
    const inspector = await inspect("turn.research", "Model");
    const casual = within(inspector).getByTestId("model-tier-casual");
    expect(casual.textContent).toBe("casualKimi K2 on no live host");
    expect(casual.className).toMatch(/border-\[1\.5px\]/);
  });

  it("says a node that writes no rows writes none yet, and shows whether XLSX is offered", async () => {
    routes();
    await openPastRun();
    await inspect("turn.history", "Runs");
    expect((await screen.findByTestId("inspector-no-rows")).textContent).toBe(
      "Keeps no record in a chat turn; its own records show when this run made a file or filed."
    );
    const inspector = await inspect("tool.make_file", "Tools");
    expect(within(inspector).getByText("Offered here")).toBeTruthy();
  });

  it("names the node's type and lists its slots, read-only, with where each lives", async () => {
    routes();
    await openPastRun();
    const inspector = await inspect("turn.research", "Slots");
    expect(screen.getByTestId("inspector-type").textContent).toBe("Model");
    expect(screen.getByTestId("inspector-place").textContent).toBe("Model2 · ResearchFixed code");
    // The model's tabs, in the fixed order.
    expect(
      Array.from(inspector.querySelectorAll('[role="tab"]')).map((t) => t.textContent)
    ).toEqual(["Prompt", "Reply", "Model", "Tools", "Parts", "Evals", "Runs"]);
    const slots = within(inspector).getByTestId("inspector-slots");
    expect(slots.querySelector('[data-slot="config:model.research"]')).toBeTruthy();
    expect(
      slots.querySelector('[data-slot="config:model.research"] [data-testid="slot-fence"]')!
        .textContent
    ).toBe("Editable");
    expect(
      slots.querySelector('[data-slot="code:run-agent-turn"] [data-testid="slot-fence"]')!
        .textContent
    ).toBe("Engine code");
    expect(slots.querySelector('[data-slot="prompt:system-prompt"]')!.textContent).toMatch(
      /export function systemPrompt/
    );
    expect(slots.querySelector('[data-slot="prompt:system-prompt"]')!.textContent).not.toMatch(
      /apps\/api/
    );
    // A screen part says what it is instead of "no rows"; an output node shows Reply and Slots only.
    const output = await inspect("render.offer");
    expect((await screen.findByTestId("inspector-no-rows")).textContent).toMatch(/chat screen/);
    expect(screen.getByTestId("inspector-type").textContent).toBe("Output");
    expect(Array.from(output.querySelectorAll('[role="tab"]')).map((t) => t.textContent)).toEqual([
      "Reply",
      "Parts",
    ]);
    fireEvent.click(within(output).getByText("Parts", { selector: '[role="tab"]' }));
    expect(
      screen.getByTestId("inspector-slots").querySelector('[data-slot="code:offer-view"]')!
        .textContent
    ).toMatch(/lines 40–246 · export function FileOfferView/);
  });

  it("draws the job nodes a run reached solid, and shows a model call's prompt and reply", async () => {
    const steps = STEPS.map((r) =>
      r.seq === 4
        ? {
            ...r,
            tokens: { input: 1200, output: 300 },
            prompt: {
              messages: [
                { role: "system", content: "You are Moe, the research lead." },
                { role: "user", content: "Atlas Copco 2025 revenue" },
              ],
              tools: ["search", "read"],
            },
            reply: { text: "Atlas Copco's 2025 revenue was…", finish: "stop" },
          }
        : r
    );
    routes({
      steps,
      linked: [
        {
          recordId: "job-1",
          scope: "job",
          jobId: "job-1",
          parentJobId: "offer-1",
          forRoundId: "round-1",
          messageId: null,
          startedAt: "2026-10-19T10:01:00.000Z",
          steps: 4,
          usd: 0.2,
        },
      ],
    });
    await openPastRun();
    expect(tile("job.runner").getAttribute("data-records")).toBe("yes");
    expect(tile("job.offer").getAttribute("data-records")).toBe("yes");
    // A node the run did not reach stays dashed (the filing guards: no filing in this run).
    expect(tile("filing.guards").getAttribute("data-records")).toBe("no");

    const inspector = await inspect("turn.research");
    const prompt = within(inspector).getByTestId("step-prompt");
    expect(prompt.textContent).toMatch(/prompt\.messages\[2\] · .* chars/);
    expect(prompt.textContent).toMatch(/tools: search, read/);
    // The system message is open; another message's text is laid out only once it is opened.
    expect(within(prompt).getByText("You are Moe, the research lead.")).toBeTruthy();
    const user = within(prompt).getByTestId("prompt-message-1");
    expect(user.querySelector("pre")).toBeNull();
    fireEvent.click(user.querySelector("button")!);
    expect(user.querySelector("pre")!.textContent).toBe("Atlas Copco 2025 revenue");
    fireEvent.click(within(inspector).getByText("Reply", { selector: '[role="tab"]' }));
    expect(within(inspector).getByTestId("step-reply").textContent).toMatch(/finish stop/);
  });

  it("reads a row's bodies the polls leave out only when its call is shown, once", async () => {
    clearStepBodies();
    oneRowReads.length = 0;
    const steps = STEPS.map((r) =>
      r.seq === 4 ? { ...r, bodies: { prompt: 2048, reply: 300 } } : r
    );
    routes({
      steps,
      whole: {
        prompt: { messages: [{ role: "system", content: "You are Moe, read whole." }] },
        reply: { text: "The whole reply.", finish: "stop" },
      },
    });
    await openPastRun();
    // The map lights from the polled rows alone: nothing is read whole.
    expect(oneRowReads).toEqual([]);
    // The inspector opens on the Prompt tab: the call shown is read whole, once.
    const inspector = await inspect("turn.research");
    expect(await within(inspector).findByText("You are Moe, read whole.")).toBeTruthy();
    expect(oneRowReads).toEqual([`/admin/moe/bench/runs/${RUN_ID}/steps/4?roundId=round-1`]);
    fireEvent.click(within(inspector).getByText("Reply", { selector: '[role="tab"]' }));
    expect(await within(inspector).findByText("The whole reply.")).toBeTruthy();
    expect(oneRowReads).toHaveLength(1);
    // In the Runs tab's table the row opens to its full record, read from the same cache.
    fireEvent.click(within(inspector).getByText("Runs", { selector: '[role="tab"]' }));
    fireEvent.click(within(inspector).getByLabelText(/^Open row 4 research/));
    const full = within(inspector).getByTestId("step-full-record");
    expect(full.querySelector("summary")!.textContent).toBe(
      "Full record (prompt 2.0 KB · reply 300 B)"
    );
  });

  it("'Show these in Steps' goes to the Steps tab narrowed to that node's rows", async () => {
    routes();
    await openPastRun();
    await inspect("turn.research", "Runs");
    fireEvent.click(await screen.findByText("Show in Steps", { selector: "button" }));
    expect(await screen.findByText(/Showing the rows of/)).toBeTruthy();
    expect(screen.getByText("Research loop")).toBeTruthy();
    expect(screen.getByText("Recorded steps (10) · $0.057")).toBeTruthy();
    fireEvent.click(button("Show all"));
    expect(screen.queryByText(/Showing the rows of/)).toBeNull();
  });
});

describe("Map tab: what React Flow is handed", () => {
  // React Flow drops a node's measured size and handles (and so its edges, for a frame) for any node it is handed as
  // a new object. These pin which node objects the page keeps across a change of lights and across a pick.
  const nodeMap = () => new Map(canvas.nodes!.map((n) => [n.id, n]));
  it("keeps a tile the same object when the lights change and its own figures do not", async () => {
    routes();
    await openPastRun();
    const before = nodeMap();
    const scrub = screen.getByLabelText("Replay position") as HTMLInputElement;
    fireEvent.change(scrub, { target: { value: "2" } }); // lights change: only the gate and the briefing stay lit
    expect(stateOf("turn.research")).toBe("dark");
    const after = nodeMap();
    // A tile whose figures changed is a new object; one whose figures did not is the same one.
    expect(after.get("turn.research")).not.toBe(before.get("turn.research"));
    expect(after.get("turn.gate")).toBe(before.get("turn.gate"));
    expect(after.get("turn.history")).toBe(before.get("turn.history"));
  });

  it("keeps every node object, and the nodes array, the same when only the pick changes", async () => {
    routes();
    await openPastRun();
    const nodesBefore = canvas.nodes;
    const before = nodeMap();
    fireEvent.click(within(tile("turn.research")).getByRole("button"));
    await screen.findByTestId("node-inspector");
    expect(tile("turn.research").getAttribute("data-selected")).toBe("true");
    expect(tile("turn.gate").getAttribute("data-selected")).toBe("false");
    // The very same array of the very same objects: nothing was handed to React Flow again for a pick.
    expect(canvas.nodes).toBe(nodesBefore);
    const after = nodeMap();
    for (const [id, node] of before) expect(after.get(id)).toBe(node);

    // The pick moves to another tile, and the first one lets go.
    fireEvent.click(within(tile("turn.gate")).getByRole("button"));
    expect(tile("turn.research").getAttribute("data-selected")).toBe("false");
    expect(tile("turn.gate").getAttribute("data-selected")).toBe("true");
    expect(canvas.nodes).toBe(nodesBefore);
  });

  it("gives every node its size as `measured`, so React Flow can keep the handles it measured", async () => {
    routes();
    render(<MoeBenchPage />);
    await screen.findByTestId("map-panel");
    expect(canvas.nodes).toHaveLength(MOE_NODES.length);
    for (const n of canvas.nodes!) {
      expect(n.width).toBeGreaterThan(0);
      expect(n.measured).toEqual({ width: n.width, height: n.height });
    }
  });

  it("swaps only the picked node's edges when the pick changes, and the rest stay the same objects", async () => {
    routes();
    await openPastRun();
    const before = new Map(canvas.edges!.map((e) => [e.id, e]));
    fireEvent.click(within(tile("turn.research")).getByRole("button"));
    await screen.findByTestId("node-inspector");
    const after = canvas.edges!;
    expect(after).toHaveLength(before.size);
    let hot = 0;
    for (const e of after) {
      const touches = e.source === "turn.research" || e.target === "turn.research";
      if (touches) {
        hot += 1;
        expect(e.className).toMatch(/moe-edge-hot/);
        expect(e).not.toBe(before.get(e.id));
      } else {
        expect(e).toBe(before.get(e.id));
      }
    }
    expect(hot).toBeGreaterThan(3);
    // Letting go hands the plain edges back, the same objects as before the pick.
    fireEvent.click(within(await screen.findByTestId("node-inspector")).getByLabelText("Close"));
    for (const e of canvas.edges!) expect(e).toBe(before.get(e.id));
  });
});

describe("Map tab: Build and Watch, Tidy and Guides", () => {
  const drag = (id: string, x: number, y: number, dragging: boolean) =>
    act(() => canvas.onNodesChange!([{ type: "position", id, position: { x, y }, dragging }]));

  it("does not drag in Watch; in Build a drag moves only that tile, is kept per viewer, and Tidy puts it back", async () => {
    routes();
    render(<MoeBenchPage />);
    await waitFor(() => expect(screen.getByTestId("registry-source").textContent).toMatch(/API/));
    expect(canvas.nodesDraggable).toBe(false);
    const home = canvas.nodes!.find((n) => n.id === "turn.gate") as unknown as {
      position: { x: number; y: number };
    };
    drag("turn.gate", 900, 900, false);
    expect(
      (canvas.nodes!.find((n) => n.id === "turn.gate") as unknown as typeof home).position
    ).toEqual(home.position);

    fireEvent.click(button("Build"));
    expect(canvas.nodesDraggable).toBe(true);
    const others = new Map(canvas.nodes!.map((n) => [n.id, n]));
    drag("turn.gate", 900, 600, true);
    drag("turn.gate", 910, 610, false);
    const moved = canvas.nodes!.find((n) => n.id === "turn.gate") as unknown as typeof home;
    expect(moved.position).toEqual({ x: 910, y: 610 });
    // Only the dragged tile is a new object.
    for (const n of canvas.nodes!) if (n.id !== "turn.gate") expect(n).toBe(others.get(n.id));
    const saved = Object.keys(window.localStorage).find((k) =>
      k.startsWith("moe-bench-map-positions:")
    )!;
    expect(JSON.parse(window.localStorage.getItem(saved)!)).toEqual({
      "turn.gate": { x: 910, y: 610 },
    });

    fireEvent.click(button("Tidy"));
    expect(
      (canvas.nodes!.find((n) => n.id === "turn.gate") as unknown as typeof home).position
    ).toEqual(home.position);
    expect(window.localStorage.getItem(saved)).toBeNull();
  });

  it("starts from where the viewer left the nodes", async () => {
    routes();
    const { registryVersion } = await import("../map-positions");
    window.localStorage.setItem(
      `moe-bench-map-positions:v2-${registryVersion(MOE_NODES)}`,
      JSON.stringify({ "turn.plan": { x: 1, y: 2 } })
    );
    render(<MoeBenchPage />);
    await waitFor(() =>
      expect(
        (
          canvas.nodes!.find((n) => n.id === "turn.plan") as unknown as {
            position: { x: number; y: number };
          }
        ).position
      ).toEqual({ x: 1, y: 2 })
    );
  });

  it("draws faint stage labels along the top: on in Watch, off in Build, and the viewer can switch them", async () => {
    routes();
    render(<MoeBenchPage />);
    await screen.findByTestId("map-panel");
    const guides = screen.getByTestId("map-guides");
    expect(within(guides).getByText("2 · Research")).toBeTruthy();
    expect(guides.getAttribute("aria-hidden")).toBe("true");
    expect(canvas.nodes!.every((n) => n.type === "moeTile")).toBe(true);
    fireEvent.click(screen.getByLabelText("Guides"));
    expect(screen.queryByTestId("map-guides")).toBeNull();
    fireEvent.click(button("Build"));
    expect(screen.queryByTestId("map-guides")).toBeNull();
    fireEvent.click(screen.getByLabelText("Guides"));
    expect(screen.getByTestId("map-guides")).toBeTruthy();
  });
});

describe("Map tab: replay", () => {
  it("the scrubber lights only the rows up to it, in start order, and no frames", async () => {
    routes();
    await openPastRun();
    const scrub = screen.getByLabelText("Replay position") as HTMLInputElement;
    expect(scrub.max).toBe("10");
    expect(scrub.value).toBe("10");

    fireEvent.change(scrub, { target: { value: "0" } });
    expect(stateOf("turn.gate")).toBe("dark");
    expect(screen.getByTestId("replay-position").textContent).toMatch(/^0 of 10 rows/);

    fireEvent.change(scrub, { target: { value: "2" } });
    expect(stateOf("turn.gate")).toBe("done");
    expect(stateOf("turn.brief")).toBe("done");
    expect(stateOf("turn.plan")).toBe("dark");

    fireEvent.change(scrub, { target: { value: "10" } });
    expect(stateOf("turn.plan")).toBe("done");
  });

  it("Play steps through the rows at a tenth of the real gaps and ends with the whole run lit; Pause stops it", async () => {
    // Rows are one second apart, so a tenth of a second between them; the first waits a blink (40 ms).
    routes({ steps: STEPS.slice(0, 4) });
    await openPastRun();
    vi.useFakeTimers();
    try {
      fireEvent.click(button("Play 10×"));
      expect(button("Pause")).toBeTruthy();
      // Play starts from the top: nothing lit yet.
      expect(screen.getByTestId("replay-position").textContent).toMatch(/^0 of 4 rows/);
      expect(stateOf("turn.gate")).toBe("dark");

      act(() => void vi.advanceTimersByTime(40));
      expect(stateOf("turn.gate")).toBe("done");
      expect(stateOf("turn.brief")).toBe("dark");
      act(() => void vi.advanceTimersByTime(99));
      expect(stateOf("turn.brief")).toBe("dark");
      act(() => void vi.advanceTimersByTime(1));
      expect(stateOf("turn.brief")).toBe("done");
      expect(screen.getByTestId("replay-position").textContent).toMatch(/^2 of 4 rows/);

      // Pause holds the position.
      fireEvent.click(button("Pause"));
      act(() => void vi.advanceTimersByTime(5000));
      expect(screen.getByTestId("replay-position").textContent).toMatch(/^2 of 4 rows/);
      expect(stateOf("turn.plan")).toBe("dark");

      // Play again carries on from there, and at the end the whole run is lit and the button says Play.
      fireEvent.click(button("Play 10×"));
      act(() => void vi.advanceTimersByTime(100));
      expect(stateOf("turn.plan")).toBe("done");
      act(() => void vi.advanceTimersByTime(100));
      expect(stateOf("turn.research")).toBe("done");
      expect(button("Play 10×")).toBeTruthy();
      expect(screen.getByTestId("replay-position").textContent).toMatch(/^4 of 4 rows/);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Map tab: a live run", () => {
  it("a frame lights the running step active; the polled row then finishes it with figures; nodes with no rows never light", async () => {
    canvas.real = true; // the one test that draws with the real React Flow
    const polled = { rows: [] as Row[], calls: 0 };
    routes();
    const base = apiFetchImpl.getMockImplementation()!;
    apiFetchImpl.mockImplementation((path: string, init?: { method?: string }) => {
      if (path.includes("/steps")) {
        polled.calls += 1;
        return Promise.resolve({ rounds: ["round-1"], done: false, steps: polled.rows });
      }
      if (path.startsWith("/admin/moe/bench/runs?"))
        return Promise.resolve({ traceOn: true, runs: [] });
      return base(path, init);
    });
    // The turn runs in the docked chat; its frames reach the bench relayed on the bench channel.
    window.localStorage.setItem(
      "moe-bench-dock",
      JSON.stringify({ open: true, workspaceId: "ws-1", workspaceName: "bench dock x" })
    );
    render(<MoeBenchPage />);
    await screen.findByTestId("map-panel");
    await screen.findByTestId("real-chat");
    const relay = new BroadcastChannel("moe-bench");
    const send = (frame: Record<string, unknown>) =>
      relay.postMessage({ frame, workspaceId: "ws-1" });
    try {
      send({ type: "run:started", runId: RUN_ID, roundId: "round-1" });
      send({ type: "activity", kind: "round", stepId: "r1", label: "Round 1", roundId: "round-1" });
      send({ type: "run:summary", elapsedMs: 5 });

      // The real canvas draws the tiles the registry says write no rows with a dashed border.
      expect(tile("turn.history").getAttribute("data-records")).toBe("no");
      expect(tile("job.xlsx.box").getAttribute("data-records")).toBe("no");
      expect(tile("turn.gate").getAttribute("data-records")).toBe("yes");

      // Before any row has landed: the round frame alone lights the research loop active (a followed run:started
      // takes the screen and lights nothing itself).
      await waitFor(() => expect(stateOf("turn.research")).toBe("active"));
      expect(stateOf("turn.plan")).toBe("dark");
      expect(within(tile("turn.research")).getByText("running now")).toBeTruthy();
      // run:summary names the metering node, which writes no rows: it stays dark.
      expect(stateOf("turn.meter")).toBe("dark");
      // The replay controls belong to a finished run; the map says the run is still being recorded.
      expect(screen.queryByTestId("replay")).toBeNull();
      expect(screen.getByTestId("still-recording")).toBeTruthy();

      // A row lands: the whole round is read every second and replaces the rows. The research loop is still
      // running: it stays amber, with its figures (one node runs at a time; the gate it moved on from is done).
      polled.rows = [
        row(1, "gate", "gate", { ms: 12 }),
        row(2, "model", "research", { ms: 28_000, usd: 0.04, model: "kimi-k2", host: "fireworks" }),
      ];
      await waitFor(
        () => expect(within(tile("turn.research")).getByText("running now · ×1")).toBeTruthy(),
        { timeout: 15_000 }
      );
      expect(stateOf("turn.research")).toBe("active");
      expect(stateOf("turn.gate")).toBe("done");
      expect(stateOf("turn.plan")).toBe("dark");
      expect(polled.calls).toBeGreaterThanOrEqual(1);
      expect(apiFetchImpl).toHaveBeenCalledWith(
        `/admin/moe/bench/runs/${RUN_ID}/steps?roundId=round-1`,
        undefined
      );
      // The poll reads the whole round: no cursor.
      expect(
        apiFetchImpl.mock.calls.some(
          ([q]) => String(q).includes("/steps") && String(q).includes("after=")
        )
      ).toBe(false);
    } finally {
      relay.close();
    }
  }, 30_000);
});
