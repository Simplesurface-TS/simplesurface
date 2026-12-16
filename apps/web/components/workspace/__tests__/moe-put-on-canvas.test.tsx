// @vitest-environment jsdom

/**
 * "Put on canvas" under a finished answer: the prose becomes a text block and each markdown table a table block,
 * with the answer's citations kept; a second click shows the blocks instead of adding them again; a hidden canvas is
 * shown. Same mounting idiom as moe-byline.test.tsx — the whole MoePrompt with `runMoe` mocked, the SSE
 * handlers driven against the options it was called with. The canvas store is the real one.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RunMoeOptions } from "@/lib/moe-run";
import { saveCanvasSchema, type CanvasBlock } from "@simplesurface/shared";

vi.mock("@/lib/agents/use-agents", () => ({
  useAgents: () => ({
    agents: [],
    isLoading: false,
    error: null,
    refetch: () => {},
    deleteAgent: async () => {},
  }),
}));

const runMoeMock = vi.hoisted(() => vi.fn<(options: RunMoeOptions) => () => void>(() => () => {}));
vi.mock("@/lib/moe-run", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/moe-run")>();
  return { ...actual, runMoe: runMoeMock };
});

/** The saved chat, as the run's detail returns it: the answer is saved before its run says it completed. */
const saved = vi.hoisted(() => ({
  messages: [] as { id: string; role: "user" | "assistant"; sequence_num: number }[],
  fail: false,
}));
const apiFetchMock = vi.hoisted(() =>
  vi.fn(async (path: string, init?: { method?: string }) => {
    if (path === "/workspaces/ws-1/moe/runs/r1" && !init?.method) {
      if (saved.fail) throw new Error("offline");
      return { messages: saved.messages.map((m) => ({ segments: [], tool_calls: [], ...m })) };
    }
    return {};
  })
);
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return { ...actual, apiFetch: apiFetchMock };
});

import { MoePrompt } from "../moe-prompt";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useCanvasStore } from "@/lib/canvas-store";
import { useSourcesStore } from "@/lib/sources-store";
import { useSessionsStore } from "@/lib/sessions-store";
import { findAnswerBlocks, putChatAnswerOnCanvas } from "@/lib/moe-canvas";
import { MoePutOnCanvasButton } from "../moe-put-on-canvas-button";

const RUN_ID = "r1";
const RUN_COMPLETED = {
  runId: RUN_ID,
  stopReason: null,
  sources: [],
  fallbackUsed: false,
  assistantMessageId: "m2",
};
const saveCanvas = vi.fn(async () => {});

beforeEach(() => {
  useWorkspaceStore.setState({ moePanelOpen: true, docPanelOpen: false, canvasVisible: true });
  useCanvasStore.setState({
    blocks: [],
    blockCount: 0,
    fetchStatus: "ok",
    isDirty: false,
    pendingFocusBlockId: null,
    saveCanvas,
  });
  useSourcesStore.setState({ sessions: {} });
  // Each test starts a new chat (the last one's run would otherwise be opened from the saved chat on mount).
  useSessionsStore.setState({ currentRunId: null, currentRunWorkspaceId: null });
  Element.prototype.scrollIntoView = vi.fn();
  runMoeMock.mockClear();
  saveCanvas.mockClear();
  apiFetchMock.mockClear();
  saved.messages = [
    { id: "m1", role: "user", sequence_num: 1 },
    { id: "m2", role: "assistant", sequence_num: 2 },
  ];
  saved.fail = false;
});

/** Presses a link and lets the press finish (a live answer's number is read from the saved chat first). */
async function press(testId: string) {
  fireEvent.click(screen.getByTestId(testId));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

afterEach(() => {
  cleanup();
  useWorkspaceStore.setState({ moePanelOpen: false });
});

function ask(text: string) {
  fireEvent.change(screen.getByTestId("moe-prompt-input"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("moe-prompt-submit"));
}

function optsAt(n: number): RunMoeOptions {
  const call = runMoeMock.mock.calls[n];
  if (!call) throw new Error(`runMoe was not called a ${n + 1}th time`);
  return call[0];
}

function addSource(sourceId: string, title: string, url: string) {
  useSourcesStore.getState().addSources(RUN_ID, [
    {
      id: `row-${sourceId}`,
      source_id: sourceId,
      url,
      title,
      published_at: null,
      excerpt: "",
      created_at: "2026-10-01T00:00:00Z",
    },
  ]);
}

/** A finished answer: a sentence, a two-row table whose first row carries a citation, and a closing sentence. */
function finishAnswerWithTable() {
  ask("Who leads the market?");
  act(() => {
    optsAt(0).onRunStarted?.(RUN_ID);
  });
  addSource("s1", "Acme annual report", "https://example.com/acme");
  act(() => {
    optsAt(0).onText?.("Acme leads the market.\n\n| Company | Share |\n|---|---|\n| Acme | 14% |");
    optsAt(0).onToolCall?.({
      name: "cite",
      tool_use_id: "t1",
      input: { claim: "Acme share", source_ids: ["s1"] },
      output: { cited_source_ids: ["s1"] },
    });
    optsAt(0).onText?.("\n| Beta | 9% |\n\nBeta follows.");
    optsAt(0).onRunCompleted?.(RUN_COMPLETED);
  });
}

describe("MoePrompt — Put on canvas", () => {
  it("is a link on Moe's byline of a finished answer, beside Copy", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the market?");
    act(() => {
      optsAt(0).onText?.("The market grew 14% last year.");
      optsAt(0).onRunCompleted?.(RUN_COMPLETED);
    });

    const links = screen.getByTestId("moe-byline-links");
    const put = screen.getByTestId("moe-put-on-canvas");
    expect(put.textContent).toBe("Put on canvas");
    expect(put.parentElement).toBe(links);
    expect(screen.getByTestId("moe-copy-answer").parentElement).toBe(links);
  });

  it("is not offered while the answer is still streaming", () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    ask("How big is the market?");
    act(() => {
      optsAt(0).onText?.("The market grew");
    });
    expect(screen.queryByTestId("moe-put-on-canvas")).toBeNull();
  });

  it("puts the prose on the canvas as a text block and the table as a table block", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnswerWithTable();

    await press("moe-put-on-canvas");

    const { blocks } = useCanvasStore.getState();
    expect(blocks.map((b) => b.type)).toEqual(["text", "table"]);

    const text = blocks[0]!;
    expect(text.data.type).toBe("text");
    const html = (text.data as { content: string }).content;
    expect(html).toContain("Acme leads the market.");
    expect(html).toContain("Beta follows.");
    // The table is its own block, not prose in the text block.
    expect(html).not.toContain("| Company");
    expect(html).not.toContain("14%");

    const table = blocks[1]!.data as {
      type: "table";
      columns: { id: string; name: string; type: string }[];
      rows: { cells: Record<string, string> }[];
    };
    expect(table.type).toBe("table");
    expect(table.columns.map((c) => c.name)).toEqual(["Company", "Share", "Source"]);
    expect(table.rows.map((r) => [r.cells.c1, r.cells.c2])).toEqual([
      ["Acme", "14%"],
      ["Beta", "9%"],
    ]);

    // Laid out together: no overlap, and not stacked on the canvas origin.
    const [a, b] = blocks as [(typeof blocks)[number], (typeof blocks)[number]];
    const apart =
      a.x + a.width <= b.x ||
      b.x + b.width <= a.x ||
      a.y + a.height <= b.y ||
      b.y + b.height <= a.y;
    expect(apart).toBe(true);

    // Saved like any other block: the store marked itself dirty, which is what schedules the autosave.
    expect(useCanvasStore.getState().isDirty).toBe(true);
    // The canvas centres on what was added.
    expect(useCanvasStore.getState().pendingFocusBlockId).toBe(text.id);
  });

  it("keeps the citations: a row's pill, and the sources listed under the prose", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnswerWithTable();

    await press("moe-put-on-canvas");

    const [text, tableBlock] = useCanvasStore.getState().blocks;
    const table = tableBlock!.data as {
      columns: { id: string; type: string }[];
      rows: {
        citations?: Record<
          string,
          { sourceId: string; sourceUrl: string; sourceTitle: string; rank: number }
        >;
      }[];
    };
    const sourceColumn = table.columns.find((c) => c.type === "citation");
    expect(sourceColumn).toBeTruthy();
    expect(table.rows[0]!.citations?.[sourceColumn!.id]).toEqual({
      sourceId: "s1",
      sourceUrl: "https://example.com/acme",
      sourceTitle: "Acme annual report",
      rank: 1,
    });
    // The second row had no citation and does not borrow the first one's.
    expect(table.rows[1]!.citations).toBeUndefined();

    const html = (text!.data as { content: string }).content;
    expect(html).toContain("Sources");
    expect(html).toContain("Acme annual report");
    expect(html).toContain('href="https://example.com/acme"');
  });

  it("reads On canvas afterwards, and a second click shows the blocks without adding them again", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnswerWithTable();

    await press("moe-put-on-canvas");
    const idsAfterFirst = useCanvasStore.getState().blocks.map((b) => b.id);
    expect(idsAfterFirst).toHaveLength(2);

    expect(screen.queryByTestId("moe-put-on-canvas")).toBeNull();
    const onCanvas = screen.getByTestId("moe-on-canvas");
    expect(onCanvas.textContent).toContain("On canvas");

    // Something else took the focus request since (the canvas consumes it) — a click asks again.
    act(() => useCanvasStore.getState().consumeFocusBlock());
    await press("moe-on-canvas");

    expect(useCanvasStore.getState().blocks.map((b) => b.id)).toEqual(idsAfterFirst);
    expect(useCanvasStore.getState().pendingFocusBlockId).toBe(idsAfterFirst[0]);
  });

  it("offers Put on canvas again once the blocks have been deleted from the canvas", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnswerWithTable();
    await press("moe-put-on-canvas");
    expect(screen.getByTestId("moe-on-canvas")).toBeTruthy();

    act(() => {
      for (const b of [...useCanvasStore.getState().blocks])
        useCanvasStore.getState().removeBlock(b.id);
    });

    expect(screen.queryByTestId("moe-on-canvas")).toBeNull();
    expect(screen.getByTestId("moe-put-on-canvas")).toBeTruthy();
  });

  it("shows the canvas when it was hidden", async () => {
    useWorkspaceStore.setState({ canvasVisible: false, docPanelOpen: true });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnswerWithTable();
    expect(useWorkspaceStore.getState().canvasVisible).toBe(false);

    await press("moe-put-on-canvas");

    expect(useWorkspaceStore.getState().canvasVisible).toBe(true);
    expect(useCanvasStore.getState().blocks).toHaveLength(2);
  });

  it("shows a hidden canvas again on the second click too", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnswerWithTable();
    await press("moe-put-on-canvas");

    act(() => useWorkspaceStore.getState().setCanvasVisible(false));
    useWorkspaceStore.setState({ docPanelOpen: true });
    expect(useWorkspaceStore.getState().canvasVisible).toBe(false);

    await press("moe-on-canvas");
    expect(useWorkspaceStore.getState().canvasVisible).toBe(true);
    expect(useCanvasStore.getState().blocks).toHaveLength(2);
  });

  it("does not touch the canvas while it is still loading", async () => {
    useCanvasStore.setState({ fetchStatus: "loading" });
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnswerWithTable();

    await press("moe-put-on-canvas");

    expect(useCanvasStore.getState().blocks).toHaveLength(0);
    expect(screen.getByTestId("moe-put-on-canvas")).toBeTruthy();
  });

  it("stamps the blocks with the run and the answer's message number, read from the saved chat", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnswerWithTable();

    await press("moe-put-on-canvas");

    const blocks = useCanvasStore.getState().blocks;
    expect(blocks).toHaveLength(2);
    for (const b of blocks) {
      expect(b.data).toMatchObject({ sessionId: RUN_ID, sourceMessageSequenceNum: 2 });
    }
    // The text block is titled with the question, and so is a table with no heading of its own.
    expect((blocks[0]!.data as { title?: string }).title).toBeTruthy();
    expect((blocks[1]!.data as { title?: string }).title).toBe(
      (blocks[0]!.data as { title?: string }).title
    );
    // The answer now knows its number: Find in chat can land on it.
    expect(document.querySelector('[data-msg-seq="2"]')).toBeTruthy();
  });

  it("after a reload (no remembered ids) finds the blocks by run and number: On canvas, no second copy", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnswerWithTable();
    await press("moe-put-on-canvas");
    const ids = useCanvasStore.getState().blocks.map((b) => b.id);
    cleanup();

    // The reloaded chat: the message has its number and no ids remembered.
    expect(
      findAnswerBlocks(useCanvasStore.getState().blocks, { sessionId: RUN_ID, sequenceNum: 2 })
    ).toEqual(ids);
    const onPut = vi.fn();
    const onShow = vi.fn();
    render(
      <MoePutOnCanvasButton
        sessionId={RUN_ID}
        sequenceNum={2}
        onPut={onPut}
        onShow={onShow}
        className=""
      />
    );
    const link = screen.getByTestId("moe-on-canvas");
    expect(link.textContent).toBe("On canvas");
    fireEvent.click(link);
    expect(onShow).toHaveBeenCalledWith(ids);
    expect(onPut).not.toHaveBeenCalled();
  });

  // The test above reads the blocks straight from memory. This one takes them through what a reload really does:
  // the canvas save's validation (the API keeps what this schema hands back) and JSON, then a fresh load.
  it("after a save and a reload the blocks still carry the run and number: On canvas, no second copy", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnswerWithTable();
    await press("moe-put-on-canvas");
    const ids = useCanvasStore.getState().blocks.map((b) => b.id);
    expect(ids).toHaveLength(2);
    cleanup();

    const body = saveCanvasSchema.parse({
      blocks: useCanvasStore.getState().blocks,
      connections: [],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      version: 2,
    });
    const reloaded = JSON.parse(JSON.stringify(body.blocks)) as CanvasBlock[];
    useCanvasStore.setState({ blocks: reloaded, fetchStatus: "ok" });

    for (const b of reloaded) {
      expect(b.data).toMatchObject({ sessionId: RUN_ID, sourceMessageSequenceNum: 2 });
    }
    expect(findAnswerBlocks(reloaded, { sessionId: RUN_ID, sequenceNum: 2 })).toEqual(ids);
    const onPut = vi.fn();
    render(
      <MoePutOnCanvasButton
        sessionId={RUN_ID}
        sequenceNum={2}
        onPut={onPut}
        onShow={() => {}}
        className=""
      />
    );
    expect(screen.getByTestId("moe-on-canvas").textContent).toBe("On canvas");
  });

  it("does not put the answer on a canvas whose saved blocks have not been loaded yet", async () => {
    useCanvasStore.setState({ fetchStatus: "idle" });
    const result = await putChatAnswerOnCanvas(
      { segments: [{ type: "text", text: "Acme leads the market." }], sources: [] },
      { workspaceId: "ws-1", runId: RUN_ID, sequenceNum: 4, newest: false }
    );
    expect(result).toEqual({ ok: false, reason: "loading" });
    expect(useCanvasStore.getState().blocks).toHaveLength(0);
  });

  it("a second press while the first is still reading the saved chat adds nothing more", async () => {
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnswerWithTable();

    fireEvent.click(screen.getByTestId("moe-put-on-canvas"));
    fireEvent.click(screen.getByTestId("moe-put-on-canvas"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(useCanvasStore.getState().blocks).toHaveLength(2);
  });

  it("puts nothing on the canvas while the answer can't be found in the saved chat", async () => {
    saved.fail = true;
    render(<MoePrompt workspaceName="ws-1" workspaceId="ws-1" />);
    finishAnswerWithTable();

    await press("moe-put-on-canvas");

    expect(useCanvasStore.getState().blocks).toHaveLength(0);
    expect(screen.getByTestId("moe-put-on-canvas")).toBeTruthy();
  });

  it("a reloaded answer that carries its number goes on without reading the chat", async () => {
    const result = await putChatAnswerOnCanvas(
      {
        segments: [{ type: "text", text: "Acme leads the market." }],
        sources: [],
        question: "Who leads the market?",
      },
      { workspaceId: "ws-1", runId: RUN_ID, sequenceNum: 4, newest: false }
    );
    expect(result).toMatchObject({ ok: true, sequenceNum: 4 });
    expect(apiFetchMock).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().blocks[0]!.data).toMatchObject({
      sessionId: RUN_ID,
      sourceMessageSequenceNum: 4,
    });
  });

  it("a block Moe placed during the same turn does not stop the answer going on the canvas", async () => {
    useCanvasStore.setState({
      blocks: [
        {
          id: "moe-chart",
          type: "chart",
          x: 0,
          y: 0,
          width: 400,
          height: 300,
          data: { type: "chart", sessionId: RUN_ID, sourceMessageSequenceNum: 4 },
          tags: [],
          locked: false,
          createdAt: "2026-11-11T00:00:00Z",
          updatedAt: "2026-11-11T00:00:00Z",
        } as unknown as CanvasBlock,
      ],
    });
    const result = await putChatAnswerOnCanvas(
      { segments: [{ type: "text", text: "Acme leads the market." }], sources: [] },
      { workspaceId: "ws-1", runId: RUN_ID, sequenceNum: 4, newest: true }
    );
    expect(result.ok).toBe(true);
    expect(useCanvasStore.getState().blocks.map((b) => b.type)).toEqual(["chart", "text"]);
  });

  it("a re-attached answer with no saved id never borrows the number of the answer before it", async () => {
    // The saved chat has only the earlier answer (seq 2): the newest one is not saved yet.
    const result = await putChatAnswerOnCanvas(
      { segments: [{ type: "text", text: "Newest answer." }], sources: [] },
      {
        workspaceId: "ws-1",
        runId: RUN_ID,
        newest: true,
        held: { messageIds: ["m2"], maxSequenceNum: 2 },
      }
    );
    expect(result).toEqual({ ok: false, reason: "unsaved" });
    expect(useCanvasStore.getState().blocks).toHaveLength(0);

    // Once it is saved (seq 4), it takes that number.
    saved.messages.push({ id: "m4", role: "assistant", sequence_num: 4 });
    const later = await putChatAnswerOnCanvas(
      { segments: [{ type: "text", text: "Newest answer." }], sources: [] },
      {
        workspaceId: "ws-1",
        runId: RUN_ID,
        newest: true,
        held: { messageIds: ["m2"], maxSequenceNum: 2 },
      }
    );
    expect(later).toMatchObject({ ok: true, sequenceNum: 4 });
  });

  it("an answer with no saved id that is not the newest is never put on the canvas without its number", async () => {
    const result = await putChatAnswerOnCanvas(
      { segments: [{ type: "text", text: "Old answer." }], sources: [] },
      { workspaceId: "ws-1", runId: RUN_ID, newest: false }
    );
    expect(result).toEqual({ ok: false, reason: "unsaved" });
    expect(useCanvasStore.getState().blocks).toHaveLength(0);
  });
});
