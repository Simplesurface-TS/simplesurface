// @vitest-environment jsdom

/**
 * Check a run's three panels (H6): the chat's turns to pick from, the picked turn's steps as a timeline (a host the
 * call gave up on marked, a pause shown as a gap), what Moe knew (each fill marked, its key on hover), what Moe did
 * (each outcome, a warning on the row the answer's words disagree with), and Make an eval. Every route is mocked.
 */

import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BenchTurnBoxResponse, LedgerEntry, TraceStep } from "@simplesurface/shared";

const { apiFetchImpl } = vi.hoisted(() => ({ apiFetchImpl: vi.fn() }));
vi.mock("@/lib/api", () => ({
  API_URL: "http://api.test",
  apiFetch: (path: string, init?: unknown) => apiFetchImpl(path, init),
  apiDownloadDocument: vi.fn(),
  apiUploadFile: vi.fn(),
  getActiveClerkToken: async () => "t",
  ApiUnreachableError: class extends Error {},
}));

import { TurnPanels } from "../turn-panels";
import { boxRun } from "../runs-data";
import type { Run } from "../types";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CHAT = uuid(1);
const FIRST = uuid(2);
const SECOND = uuid(3);
const WS = uuid(4);
const T0 = Date.parse("2026-10-29T10:00:00.000Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

const step = (seq: number, s: number, ms: number, o: Partial<TraceStep> = {}): TraceStep => ({
  seq,
  parentSeq: null,
  kind: "model",
  label: "research",
  startedAt: at(s),
  endedAt: at(s + ms / 1000),
  ms,
  model: null,
  host: null,
  tokens: null,
  usd: 0,
  input: null,
  output: null,
  ...o,
});

const entry = (seq: number, o: Partial<LedgerEntry> & Pick<LedgerEntry, "tool" | "outcome">) =>
  ({
    seq,
    what: o.tool,
    ids: {},
    landed: o.outcome === "done",
    pass: "first",
    ...o,
  }) as LedgerEntry;

const boxOf = (roundId: string, ask: string): BenchTurnBoxResponse => ({
  runId: CHAT,
  roundId,
  box: {
    v: 1,
    content: { version: 12, draft: false },
    ask,
    knew: {
      texts: [
        {
          id: "reach",
          key: "prompt:agent.MOE_REACH",
          text: "WHAT YOU CAN DO\n- search: the web",
          fills: [
            {
              start: 16,
              end: 33,
              name: "tools",
              key: "prompt:reach.TOOL.search",
              source: "reach.offered: search",
              exact: true,
            },
          ],
        },
      ],
      situation: {
        self: { agent: "moe", tier: "casual", model: "m", depth: "quick" },
        workspace: { id: WS, chatAnswers: 1 },
        screen: {
          canvasOpen: false,
          docPanelOpen: false,
          activeDocumentId: null,
          openTabs: 0,
          selection: { canvasBlocks: [], passages: 0 },
        },
        inventory: {
          files: [],
          simpledoc: null,
          filesMade: [],
          openOffers: [],
          canvas: { blocks: [], board: "" },
          images: [
            { id: "img-a", alt: "A", onCanvas: false, turn: 1 },
            { id: "img-b", alt: "B", onCanvas: false, turn: 1 },
          ],
        },
        reach: { offered: ["search"], absent: [] },
        history: { turnsKept: 0, earlier: [] },
        turn: { pass: "first" },
        limits: null,
      },
    },
    did: { ended: "answered", entries: [], receipt: [] },
  },
  did: {
    ended: "answered",
    entries: [
      entry(1, { tool: "place_on_canvas", outcome: "done", kind: "image", ids: { block: "b1" } }),
      entry(2, { tool: "place_on_canvas", outcome: "refused", kind: "image" }),
      entry(3, { tool: "generate_image", outcome: "failed" }),
      entry(4, { tool: "change_on_canvas", outcome: "skipped", reason: "gone" }),
      entry(5, { tool: "change_on_canvas", outcome: "pending" }),
    ],
    receipt: [{ kind: "canvas", text: "Placed on the canvas: image" }],
    mismatches: [
      { seq: 2, kind: "claims_done", quote: "I've placed both pictures on the canvas." },
    ],
  },
});

beforeEach(() => {
  apiFetchImpl.mockReset();
  apiFetchImpl.mockImplementation((path: string) => {
    if (path === `/admin/moe/bench/chats/${CHAT}`) return Promise.reject({ status: 404 });
    if (path === `/admin/moe/bench/chats/${CHAT}/boxes`)
      return Promise.resolve({
        chatId: CHAT,
        turns: [
          {
            roundId: FIRST,
            workspaceId: WS,
            ask: "Draw two pictures",
            startedAt: at(0),
            ms: 9000,
            ended: "answered",
          },
          {
            roundId: SECOND,
            workspaceId: WS,
            ask: "Put both on the canvas",
            startedAt: at(60),
            ms: 171000,
            ended: "answered",
          },
        ],
      });
    if (path.startsWith(`/admin/moe/bench/runs/${CHAT}/steps`)) {
      if (path.includes(SECOND)) return Promise.reject({ status: 404 });
      return Promise.resolve({
        steps: [
          step(1, 0, 200, { kind: "gate", label: "gate" }),
          step(2, 1, 90_000, {
            model: "deepseek",
            host: "fireworks",
            output: { hostFailed: { why: "first_byte_timeout" } },
          }),
          step(3, 91, 5_000, { model: "deepseek", host: "together" }),
          step(4, 120, 1_000, { kind: "check", label: "answer check" }),
          step(5, 0, 121_000, { kind: "done", label: "Done" }),
        ],
        rounds: [FIRST],
        done: true,
        scope: "turn",
        linked: [],
      });
    }
    if (path === `/admin/moe/bench/runs/${CHAT}/turns/${FIRST}/box`)
      return Promise.resolve(boxOf(FIRST, "Draw two pictures"));
    if (path === `/admin/moe/bench/runs/${CHAT}/turns/${SECOND}/box`)
      return Promise.resolve(boxOf(SECOND, "Put both on the canvas"));
    if (path.endsWith("/eval-draft"))
      return Promise.resolve({
        key: "rule:evalset.golden-conversations",
        setId: "golden-conversations",
        caseId: "turn-00000000",
      });
    return Promise.reject(new Error(`unexpected ${path}`));
  });
});
afterEach(cleanup);

const run = boxRun(CHAT, {
  roundId: SECOND,
  workspaceId: WS,
  ask: "Put both on the canvas",
  startedAt: at(60),
  ms: 171_000,
  ended: "answered",
});

/** The page's part: a picked turn becomes the run shown (runs-screen.tsx). */
function Panels({ onPick }: { onPick?: (turn: Run) => void }) {
  const [shown, setShown] = useState(run);
  return (
    <TurnPanels
      run={shown}
      onPick={(turn) => {
        setShown(turn);
        onPick?.(turn);
      }}
    />
  );
}

describe("Check a run's turn panels", () => {
  it("opens on the run's turn; a live turn with no steps says so, and what Moe did shows every outcome", async () => {
    render(<Panels />);
    expect(await screen.findByText(/No steps are recorded for this turn/)).toBeTruthy();
    const did = await screen.findByTestId("what-moe-did");
    const rows = within(did).getAllByTestId("did-row");
    expect(rows.map((r) => r.getAttribute("data-outcome"))).toEqual([
      "done",
      "refused",
      "failed",
      "skipped",
      "pending",
    ]);
    // The warning sits on the refused row, nowhere else.
    expect(within(rows[1]!).getByTestId("claim-mismatch").textContent).toContain(
      "I've placed both pictures on the canvas."
    );
    expect(within(rows[0]!).queryByTestId("claim-mismatch")).toBeNull();
    expect(within(did).getByTestId("receipt-line").textContent).toBe("Placed on the canvas: image");
  });

  it("shows what Moe knew with each fill marked and its key on hover", async () => {
    render(<Panels />);
    const knew = await screen.findByTestId("what-moe-knew");
    expect(knew.textContent).toContain("Ran on content version 12");
    expect(knew.textContent).toContain("Canvas closed, 0 blocks");
    expect(knew.textContent).toContain("2 pictures in the chat");
    const mark = knew.querySelector('[data-fill="prompt:reach.TOOL.search"]')!;
    expect(mark.textContent).toBe("- search: the web");
    expect(mark.getAttribute("title")).toBe(
      "prompt:reach.TOOL.search · {{tools}} · reach.offered: search"
    );
  });

  it("picks an earlier turn: its steps as a timeline, a failed host marked, a pause shown as a gap", async () => {
    render(<Panels />);
    const picker = (await screen.findByLabelText("Turn")) as HTMLSelectElement;
    await waitFor(() => expect(picker.options).toHaveLength(2));
    expect(picker.value).toBe(SECOND);
    fireEvent.change(picker, { target: { value: FIRST } });
    const timeline = await screen.findByTestId("steps-timeline");
    const rows = within(timeline).getAllByRole("listitem");
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "step-row",
      "step-row",
      "step-row",
      "step-gap",
      "step-row",
      "step-row",
    ]);
    expect(rows[1]!.getAttribute("data-host-failed")).toBe("1");
    expect(rows[1]!.textContent).toContain("host gave up (first_byte_timeout)");
    expect(rows[1]!.textContent).toContain("deepseek · fireworks");
    expect(rows[3]!.textContent).toContain("with nothing running");
    expect(apiFetchImpl).toHaveBeenCalledWith(
      `/admin/moe/bench/runs/${CHAT}/turns/${FIRST}/box`,
      undefined
    );
  });

  it("a picked turn is handed up whole, so the page's heading and reply can follow it", async () => {
    const picks: Run[] = [];
    render(<Panels onPick={(t) => picks.push(t)} />);
    const picker = (await screen.findByLabelText("Turn")) as HTMLSelectElement;
    await waitFor(() => expect(picker.options).toHaveLength(2));
    fireEvent.change(picker, { target: { value: FIRST } });
    await waitFor(() => expect(picker.value).toBe(FIRST));
    expect(picks.map((t) => [t.id, t.ask])).toEqual([[FIRST, "Draw two pictures"]]);
  });

  it("the eval follows the picked turn", async () => {
    render(<Panels />);
    const picker = (await screen.findByLabelText("Turn")) as HTMLSelectElement;
    await waitFor(() => expect(picker.options).toHaveLength(2));
    fireEvent.change(picker, { target: { value: FIRST } });
    await waitFor(() =>
      expect(apiFetchImpl).toHaveBeenCalledWith(
        `/admin/moe/bench/runs/${CHAT}/turns/${FIRST}/box`,
        undefined
      )
    );
    fireEvent.click(await screen.findByRole("button", { name: "Make an eval from this turn" }));
    await screen.findByRole("status");
    const call = apiFetchImpl.mock.calls.find(([p]) => String(p).endsWith("/eval-draft"))!;
    expect(call[0]).toBe(`/admin/moe/bench/runs/${CHAT}/turns/${FIRST}/eval-draft`);
  });

  it("makes an eval from the picked turn and says where the draft is", async () => {
    render(<Panels />);
    fireEvent.click(await screen.findByRole("button", { name: "Make an eval from this turn" }));
    expect((await screen.findByRole("status")).textContent).toContain('"turn-00000000"');
    const call = apiFetchImpl.mock.calls.find(([p]) => String(p).endsWith("/eval-draft"))!;
    expect(call[0]).toBe(`/admin/moe/bench/runs/${CHAT}/turns/${SECOND}/eval-draft`);
    expect((call[1] as { method: string }).method).toBe("POST");
  });
});
