// @vitest-environment jsdom

/**
 * Check a run, wired (B4): the bench runs of the last 7 days with workspace names and outcome words, the Failed filter,
 * a deck run's real slide pictures and file card, the keys that shaped it (Edit → opens the key), the trace link, what
 * content it ran on (drafts ignored said plainly), a filing's parts before and after, a new run from the box on your
 * drafts, "Run again with my drafts" on this round, a `?run=` deep link, and the route-error and trace-off states.
 * Every route is mocked; nothing spends.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { BenchRunListItem, ContentKeysResponse } from "@simplesurface/shared";

const { apiFetchImpl, runMoeImpl, runContentEvalImpl } = vi.hoisted(() => ({
  apiFetchImpl: vi.fn(),
  runMoeImpl: vi.fn(),
  runContentEvalImpl: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  API_URL: "http://api.test",
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  apiUploadFile: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));
vi.mock("@/lib/moe-run", () => ({ runMoe: (o: unknown) => runMoeImpl(o) }));
vi.mock("@/lib/moe-bench/content-eval", () => ({
  runContentEval: (ev: unknown, o: unknown) => runContentEvalImpl(ev, o),
}));

import { contentModeOf } from "@/lib/moe-bench-dock";
import { answerKeys, fakeContent, panel, renderPage, row, tab, type Route } from "./harness";
import { toRun, whenWords } from "../runs-data";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const DECK = uuid(1);
const DOUBT = uuid(2);
const IGNORED = uuid(3);
const FILING = uuid(4);
const OLD = uuid(5);
const CHAT = uuid(10);
const WS = uuid(20);
const OFFER = uuid(30);
const JOB = uuid(31);
const DOC = uuid(32);
const FIL = `fil-${CHAT}-0000abcd`;
const STORYLINE = "prompt:slides.SECTION_ROLE";
const JOB_KEY = "prompt:slides.WRITER_ROLE";

const item = (o: Partial<BenchRunListItem> & { roundId: string }): BenchRunListItem => ({
  runId: CHAT,
  workspaceId: WS,
  workspaceName: "bench coffee market",
  ask: "an ask",
  startedAt: new Date().toISOString(),
  ms: 38_000,
  usd: 0.06,
  outcome: "ok",
  steps: 9,
  tier: "casual",
  result: {
    asked: false,
    doubts: 0,
    checkMisses: 0,
    filed: 0,
    offers: [],
    error: null,
    file: null,
  },
  content: { version: 3, draft: false },
  keysRead: ["model:research.casual"],
  ...o,
});

const RUNS: BenchRunListItem[] = [
  item({
    roundId: DECK,
    ask: "Make 6 slides on the Indian coffee market",
    usd: 0.41,
    ms: 160_000,
    result: {
      asked: false,
      doubts: 0,
      checkMisses: 0,
      filed: 0,
      offers: [OFFER],
      error: null,
      file: { kind: "job", id: JOB, format: "pptx", status: "done", made: 6, note: null },
    },
    content: { version: 3, draft: true, keys: [STORYLINE] },
    keysRead: ["model:research.casual", STORYLINE],
  }),
  item({
    roundId: DOUBT,
    ask: "Size the Indian coffee market",
    result: {
      asked: false,
      doubts: 2,
      checkMisses: 0,
      filed: 0,
      offers: [],
      error: null,
      file: null,
    },
  }),
  item({
    roundId: IGNORED,
    ask: "Make 10 slides for a board audience",
    result: {
      asked: true,
      doubts: 0,
      checkMisses: 0,
      filed: 0,
      offers: [],
      error: null,
      file: null,
    },
    content: { version: 3, draft: false, askedDraft: true },
    keysRead: null,
  }),
  item({
    roundId: FILING,
    ask: "Put this in the simpledoc",
    result: {
      asked: false,
      doubts: 0,
      checkMisses: 0,
      filed: 2,
      offers: [],
      error: null,
      file: null,
    },
  }),
];

const KEYS = {
  liveVersion: 3,
  storeOn: true,
  canPublish: true,
  keys: [
    {
      key: STORYLINE,
      kind: "prompt",
      label: "Storyline planner",
      slots: [],
      default: "x",
      live: null,
      liveHash: "h",
      liveVersion: 3,
      defaultDrift: false,
      draft: {
        value: "y",
        baseVersion: 3,
        baseHash: null,
        changedLive: false,
        tests: [],
        updatedAt: new Date().toISOString(),
      },
    },
  ],
} as unknown as ContentKeysResponse;

const VIEWER = { urlBase: "https://lf.example/project/p/traces/" };

const job = {
  id: JOB,
  threadId: CHAT,
  format: "pptx",
  status: "done",
  steps: [],
  stepIndex: 0,
  quoteUsd: 0,
  chargedUsd: 0.3,
  documentId: DOC,
  fileName: "India coffee market.pptx",
  units: "6 slides",
  flags: [],
  snapshotAt: new Date().toISOString(),
  reportChangedSince: false,
  endedNote: null,
  resultLine: "6 slides made.",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const runsRoute = (runs: BenchRunListItem[] = RUNS, viewer: unknown = VIEWER): Route => [
  /^\/admin\/moe\/bench\/runs\?/,
  (path) => {
    const q = new URL(path, "http://x").searchParams;
    if (q.get("round"))
      return {
        traceOn: true,
        runs: q.get("round") === OLD ? [item({ roundId: OLD, ask: "An older ask" })] : [],
        traceViewer: viewer,
      };
    return { traceOn: true, runs, traceViewer: viewer };
  },
];

const ROUTES: Route[] = [
  runsRoute(),
  [
    new RegExp(`^/workspaces/${WS}/moe/runs/${CHAT}$`),
    () => ({
      run: {},
      plans: [],
      messages: [
        { id: "m1", role: "user", segments: [], sequence_num: 1, round_id: null },
        {
          id: "m2",
          role: "assistant",
          segments: [
            { type: "text", text: "Here is the deck on the coffee market." },
            { type: "file_offer", offerId: OFFER },
          ],
          sequence_num: 2,
          round_id: DECK,
        },
        {
          id: "m3",
          role: "assistant",
          segments: [{ type: "text", text: "Filed under Market size and Segments." }],
          sequence_num: 4,
          round_id: FILING,
        },
      ],
    }),
  ],
  [/\/sessions\/.*\/sources$/, () => []],
  [/^\/workspaces\/.*\/moe\/runs\?/, () => ({ runs: [] })],
  [/^\/workspaces\/.*\/documents$/, () => []],
  [
    /^\/moe\/files\/offers\//,
    () => ({
      offerId: OFFER,
      threadId: CHAT,
      format: "pptx",
      units: "6 slides",
      questions: [],
      partsWithMaterial: 0,
      partsTotal: 0,
      status: "started",
      jobId: JOB,
      blocked: null,
    }),
  ],
  [/^\/moe\/files\/jobs\//, () => job],
  [
    /\/thumbnails$/,
    () => ({
      jobId: JOB,
      documentId: DOC,
      fileName: "India coffee market.pptx",
      available: true,
      cached: true,
      width: 320,
      height: 180,
      slides: [1, 2, 3, 4, 5, 6].map((n) => ({ n, png: `data:image/png;base64,AA${n}` })),
    }),
  ],
  [
    new RegExp(`^/admin/moe/bench/chats/${CHAT}`),
    () => ({
      chatId: CHAT,
      workspaceId: WS,
      title: "t",
      turns: [],
      jobs: [],
      // The deck's job record: its done row says the keys the job read (the slide prompts are read there).
      job: {
        jobId: JOB,
        chatId: CHAT,
        rows: [],
        lineage: { parentJobId: null, parentInferred: false, children: [] },
        records: [
          {
            recordId: JOB,
            scope: "job",
            jobId: JOB,
            parentJobId: OFFER,
            forRoundId: null,
            messageId: null,
            startedAt: new Date().toISOString(),
            steps: 2,
            usd: 0.3,
            trace: [
              {
                seq: 2,
                kind: "done",
                output: { ok: true, content: { read: [STORYLINE, JOB_KEY] } },
              },
            ],
          },
        ],
      },
      records: [
        {
          recordId: uuid(40),
          scope: "filing",
          jobId: FIL,
          parentJobId: null,
          forRoundId: FILING,
          messageId: null,
          startedAt: new Date().toISOString(),
          steps: 3,
          usd: 0,
        },
      ],
    }),
  ],
  [
    /^\/admin\/moe\/bench\/filings\//,
    () => ({
      filingId: FIL,
      chatId: CHAT,
      recordId: uuid(40),
      forRoundId: FILING,
      parts: { documentId: DOC, added: [], changed: ["s2"], removed: [], blocks: 1 },
      snapshot: {
        documentId: DOC,
        parts: [
          {
            sid: "s2",
            number: "2",
            title: "Market size",
            change: "changed",
            before: "## Market size",
            after: "## Market size\n\nINR 9,000 crore in 2025.",
          },
        ],
      },
    }),
  ],
];

const runButton = (ask: RegExp) =>
  within(panel()).getByRole("button", { name: ask }) as HTMLButtonElement;

async function openRuns(routes: Route[] = ROUTES) {
  answerKeys(apiFetchImpl, KEYS, routes);
  await renderPage();
  fireEvent.click(tab("Check a run"));
  await act(async () => {});
}

beforeEach(() => {
  window.history.replaceState(null, "", "/admin/moe/bench-next");
});

afterEach(() => {
  cleanup();
  apiFetchImpl.mockReset();
  runMoeImpl.mockReset();
  runContentEvalImpl.mockReset();
});

describe("the Bench: Check a run, wired", () => {
  it("lists the bench runs of the last 7 days with their workspace and outcome words, and filters the failed", async () => {
    await openRuns();
    const call = apiFetchImpl.mock.calls.find(([p]) =>
      String(p).startsWith("/admin/moe/bench/runs?")
    );
    const q = new URL(String(call![0]), "http://x").searchParams;
    expect(q.get("bench")).toBe("1");
    const days = (Date.now() - Date.parse(q.get("since")!)) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);

    const rows = () => [...panel().querySelectorAll("button[data-run]")] as HTMLElement[];
    expect(rows()).toHaveLength(4);
    const text = rows().map((r) => r.textContent);
    expect(text[0]).toContain("Made 6 slides");
    expect(text[0]).toContain("bench coffee market");
    expect(text[1]).toContain("Failed: the check doubts 2 figures");
    expect(text[2]).toContain("Asked first");
    expect(text[3]).toContain("Filed 2 parts");
    fireEvent.click(within(panel()).getByRole("button", { name: "Failed" }));
    expect(rows().map((r) => r.dataset.run)).toEqual([DOUBT]);
    // The mock-up's preview line is gone from Check a run.
    expect(screen.queryByText(/Preview\. Sample data/)).toBeNull();
  });

  it("opens a deck run: the reply, real slide pictures, the file card, its keys and its trace", async () => {
    await openRuns();
    const p = within(panel());
    expect(
      p.getByRole("heading", { name: '"Make 6 slides on the Indian coffee market"' })
    ).toBeTruthy();
    await waitFor(() => expect(p.getByText("Here is the deck on the coffee market.")).toBeTruthy());
    await waitFor(() => expect(p.getAllByRole("img", { name: /^Slide \d$/ })).toHaveLength(6));
    expect((p.getByRole("img", { name: "Slide 1" }) as HTMLImageElement).src).toContain(
      "data:image/png;base64,AA1"
    );
    expect(p.getByText("India coffee market.pptx")).toBeTruthy();
    expect(p.getByText("6 slides · ready")).toBeTruthy();
    expect(p.getByTestId("run-content").textContent).toBe("Ran on your drafts: 1 key");

    // The trace link lands on this round's trace.
    const trace = p.getByRole("link", { name: "Open trace in Langfuse ↗" }) as HTMLAnchorElement;
    expect(trace.href).toBe(`${VIEWER.urlBase}${DECK.replace(/-/g, "")}`);

    // The keys the turn and its deck's job read, the one it ran on your draft of first; Edit → opens it.
    const keys = within(p.getByRole("complementary", { name: "What shaped the run" }));
    await waitFor(() => expect(keys.getAllByRole("button", { name: /Edit →/ })).toHaveLength(3));
    const edits = keys.getAllByRole("button", { name: /Edit →/ });
    expect(edits[0]!.textContent).toContain(STORYLINE);
    expect(edits.some((e) => e.textContent?.includes(JOB_KEY))).toBe(true);
    fireEvent.click(edits[0]!);
    expect(tab("Edit & publish").getAttribute("aria-selected")).toBe("true");
  });

  it("says plainly when a run asked for your drafts and ran on live content, and when its keys are not recorded", async () => {
    await openRuns();
    fireEvent.click(runButton(/Make 10 slides for a board audience/));
    const p = within(panel());
    const line = p.getByTestId("run-content");
    expect(line.dataset.mode).toBe("ignored");
    expect(line.textContent).toContain("the server ran it on live content");
    expect(p.getByText(/does not list the keys it read/)).toBeTruthy();
  });

  it("shows a filing run's parts before and after, with a link to the simpledoc", async () => {
    await openRuns();
    fireEvent.click(runButton(/Put this in the simpledoc/));
    const p = within(panel());
    await waitFor(() => expect(p.getAllByTestId("filing-part")).toHaveLength(1));
    expect(p.getByText("INR 9,000 crore in 2025.").dataset.mark).toBe("add");
    const doc = p.getByRole("link", { name: /Open the simpledoc/ }) as HTMLAnchorElement;
    expect(doc.getAttribute("href")).toBe(`/workspace/${WS}?doc=${DOC}`);
  });

  it("hides the trace link when no trace viewer is set up", async () => {
    await openRuns([runsRoute(RUNS, null), ...ROUTES.slice(1)]);
    const p = within(panel());
    expect(p.queryByRole("link", { name: /Open trace/ })).toBeNull();
    expect(p.getByText("No trace viewer is set up on this server.")).toBeTruthy();
  });

  it("runs a new ask from the box on your drafts, in a bench workspace, and opens it at the top", async () => {
    let at: { mode: string; opts: Record<string, unknown> } | null = null;
    runMoeImpl.mockImplementation((opts: Record<string, unknown>) => {
      at = { mode: contentModeOf(opts.workspaceId as string), opts };
      return () => {};
    });
    const created: unknown[] = [];
    await openRuns([
      [
        /^\/workspaces$/,
        (_p, init) => {
          if (init?.method === "POST") {
            created.push(JSON.parse(init.body!));
            return { id: uuid(21) };
          }
          return [];
        },
      ],
      ...ROUTES,
    ]);
    const box = within(screen.getByRole("form", { name: "New run" }));
    fireEvent.change(box.getByLabelText("Ask Moe"), {
      target: { value: "What is the Indian coffee market worth?" },
    });
    expect(box.getByText(/Runs on your 1 draft/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(box.getByRole("button", { name: "Run" }));
    });
    await waitFor(() => expect(runMoeImpl).toHaveBeenCalledTimes(1));
    // A fresh bench workspace, the prefix kept; the turn says bench and the workspace runs on the drafts.
    expect(created).toEqual([
      { name: expect.stringMatching(/^bench \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/) },
    ]);
    expect(at!.opts).toMatchObject({
      workspaceId: uuid(21),
      prompt: "What is the Indian coffee market worth?",
      bench: true,
    });
    expect(at!.mode).toBe("draft");
    const opts = at!.opts as {
      onRunStarted: (id: string) => void;
      onFrame: (f: Record<string, unknown>) => void;
      onRunCompleted: (s: unknown) => void;
    };
    act(() => {
      opts.onRunStarted(uuid(11));
      opts.onFrame({ type: "run:started", roundId: uuid(12) });
    });
    const rows = [...panel().querySelectorAll("button[data-run]")] as HTMLElement[];
    expect(rows[0]!.dataset.run).toBe(uuid(12));
    expect(rows[0]!.getAttribute("aria-current")).toBe("true");
    expect(
      within(panel()).getByRole("heading", { name: '"What is the Indian coffee market worth?"' })
    ).toBeTruthy();
    expect(window.location.search).toBe(`?run=${uuid(12)}`);
    act(() => opts.onRunCompleted({ runId: uuid(11), stopReason: null, sources: [] }));
  });

  it("runs this exact round again on your drafts, with the cap, and sets the replies and costs side by side", async () => {
    const posted: unknown[] = [];
    runContentEvalImpl.mockImplementation(
      async (_ev: unknown, o: { onProgress: (l: string) => void; onTurnPosted: () => void }) => {
        o.onProgress("Item 1 · draft · turn 1");
        o.onTurnPosted();
        return "server_stop";
      }
    );
    const ev = {
      id: uuid(50),
      status: "done",
      mode: "vs_recording",
      capUsd: 2,
      spentUsd: 0.5,
      draftHash: "h",
      liveVersion: 3,
      stale: false,
      plan: [
        {
          sourceRunId: CHAT,
          tier: "casual",
          messages: ["Make 6 slides on the Indian coffee market"],
          gradeTurns: [0],
          recorded: { "0": { roundId: DECK, reply: "Recorded reply.", usd: 0.41 } },
        },
      ],
      results: [
        {
          arm: "draft",
          item: 0,
          turn: 0,
          passed: true,
          checks: [],
          usd: 0.5,
          reply: "Draft reply.",
          draftApplied: true,
          contentVersion: 3,
        },
      ],
      summary: {
        live: null,
        draft: { passed: 1, total: 1 },
        usd: 0.5,
        cost: {
          against: "recording",
          turns: [{ item: 0, turn: 0, draft: 0.5, live: 0.41, deltaUsd: 0.09 }],
          paired: 1,
          draftUsd: 0.5,
          liveUsd: 0.41,
          deltaUsd: 0.09,
        },
      },
      createdAt: new Date().toISOString(),
    };
    await openRuns([
      [
        /\/content\/evals$/,
        (_p, init) => {
          posted.push(JSON.parse(init!.body!));
          return { id: ev.id, plan: ev.plan };
        },
      ],
      [/\/content\/evals\//, () => ev],
      ...ROUTES,
    ]);
    const p = within(panel());
    expect(p.getByText(/This run cost \$0\.41\. The replay stops at \$2\.00\./)).toBeTruthy();
    await act(async () => {
      fireEvent.click(p.getByRole("button", { name: "Run again with my drafts" }));
    });
    expect(posted).toEqual([
      { sourceChatId: CHAT, roundId: DECK, n: 1, capUsd: 2, mode: "vs_recording" },
    ]);
    const region = within(await p.findByRole("region", { name: "Run again with your drafts" }));
    await waitFor(() => expect(region.getByText("Draft reply.")).toBeTruthy());
    expect(region.getByText("Recorded reply.")).toBeTruthy();
    expect(
      region.getByText("Same ask, fresh research, on your drafts. Live is the run as recorded.")
    ).toBeTruthy();
    expect(region.getByText("$0.41")).toBeTruthy();
    expect(region.getByText("$0.50")).toBeTruthy();
    // Another run hides the comparison again.
    fireEvent.click(runButton(/Size the Indian coffee market/));
    expect(p.queryByRole("region", { name: "Run again with your drafts" })).toBeNull();
  });

  it("opens a run past the list from a ?run= link", async () => {
    window.history.replaceState(null, "", `/admin/moe/bench-next?run=${OLD}`);
    await openRuns();
    await waitFor(() =>
      expect(within(panel()).getByRole("heading", { name: '"An older ask"' })).toBeTruthy()
    );
    expect(tab("Check a run").getAttribute("aria-selected")).toBe("true");
  });

  it("opens a chat's newest turn from the app's Watch on bench link (?run=<chatId>), in any workspace", async () => {
    const APP_CHAT = uuid(11);
    const APP_WS = uuid(21);
    window.history.replaceState(null, "", `/admin/moe/bench-next?run=${APP_CHAT}`);
    const turn = (roundId: string, ask: string) =>
      item({
        roundId,
        runId: APP_CHAT,
        workspaceId: APP_WS,
        workspaceName: "Coffee research",
        ask,
      });
    await openRuns([
      [
        new RegExp(`^/admin/moe/bench/chats/${APP_CHAT}`),
        () => ({
          chatId: APP_CHAT,
          workspaceId: APP_WS,
          title: "t",
          turns: [turn(uuid(13), "The first ask"), turn(uuid(14), "The newest ask")],
          records: [],
          jobs: [],
        }),
      ],
      ...ROUTES,
    ]);
    await waitFor(() =>
      expect(within(panel()).getByRole("heading", { name: '"The newest ask"' })).toBeTruthy()
    );
    expect(tab("Check a run").getAttribute("aria-selected")).toBe("true");
    // Not a bench workspace: the box never offers to continue this chat.
    expect(within(panel()).queryByText("Continue the open run's chat")).toBeNull();
  });

  it("says plainly when nothing is recorded for a ?run= id", async () => {
    window.history.replaceState(null, "", `/admin/moe/bench-next?run=${uuid(15)}`);
    await openRuns();
    await waitFor(() =>
      expect(
        within(panel()).getByText(/Nothing is recorded for that run on this server/)
      ).toBeTruthy()
    );
  });

  it("says why when the runs can't be read, and when the turn record is off", async () => {
    await openRuns([
      [
        /^\/admin\/moe\/bench\/runs\?/,
        () => {
          throw Object.assign(new Error("error"), { status: 500, body: { message: "db down" } });
        },
      ],
    ]);
    expect(within(panel()).getByRole("alert").textContent).toBe("db down");
    cleanup();
    await openRuns([
      [/^\/admin\/moe\/bench\/runs\?/, () => ({ traceOn: false, runs: [], traceViewer: null })],
    ]);
    expect(within(panel()).getByTestId("trace-off").textContent).toContain("MOE_TRACE");
  });
});

describe("Edit & publish: Recent runs this key shaped (B4's read)", () => {
  it("lists the bench runs that read the open key, and Open run opens it on Check a run", async () => {
    const asked: string[] = [];
    fakeContent(apiFetchImpl, {
      rows: [row(STORYLINE, { def: "You plan a set of slides." })],
      keyRuns: (key) => {
        asked.push(key);
        return key === STORYLINE ? [RUNS[0]!] : [];
      },
    });
    await renderPage();
    const p = within(panel());
    await waitFor(() => expect(p.getByText("Recent runs this key shaped")).toBeTruthy());
    expect(asked).toContain(STORYLINE);
    expect(p.getByText('"Make 6 slides on the Indian coffee market"')).toBeTruthy();
    expect(p.getByText(/bench coffee market · .* · Made 6 slides · \$0\.41/)).toBeTruthy();
    fireEvent.click(p.getByRole("button", { name: "Open run" }));
    expect(tab("Check a run").getAttribute("aria-selected")).toBe("true");
  });
});

describe("toRun and whenWords", () => {
  it("reads a list item in the screen's words", () => {
    const run = toRun(RUNS[0]!, VIEWER, new Date());
    expect(run).toMatchObject({
      id: DECK,
      runId: CHAT,
      workspace: "bench coffee market",
      cost: "$0.41",
      duration: "2 min 40 s",
      outcome: "Made 6 slides",
      tone: "ok",
      failed: false,
      content: { mode: "draft", drafts: [STORYLINE] },
    });
    expect(run.keys?.find((k) => k.key === STORYLINE)).toMatchObject({ draft: true });
    expect(toRun(RUNS[2]!, null).content).toEqual({ mode: "ignored", drafts: [] });
    expect(toRun(RUNS[2]!, null).traceUrl).toBeNull();
  });

  it("says today, yesterday or the date", () => {
    const now = new Date(2026, 9, 28, 15, 0);
    expect(whenWords(new Date(2026, 9, 28, 14, 31).toISOString(), now)).toBe("Today 14:31");
    expect(whenWords(new Date(2026, 9, 27, 17, 5).toISOString(), now)).toBe("Yesterday 17:05");
    expect(whenWords(new Date(2026, 9, 21, 9, 40).toISOString(), now)).toBe("21 Oct 09:40");
  });
});
