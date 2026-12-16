// @vitest-environment jsdom

/**
 * K4 — shared blocks on personal canvases, on real data: other people's shared blocks join my canvas from my
 * placements, render locked with only Note, Make a copy and Remove from my canvas, never save with my canvas, and
 * move or leave through the placement routes; Clear (Ctrl+A, Delete) sends them back to the list and leaves the list
 * and everyone else's canvas alone. The Shared list panel on real data, and its close button.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { COLLAB_LINES_DEFAULT } from "@simplesurface/shared";

const apiFetch = vi.fn();
vi.mock("@/lib/api", () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));

import { mayChange, useCanvasStore } from "@/lib/canvas-store";
import { connectCanvas, useSharedStore } from "@/lib/collab/shared";
import { useCanvasLiveStore } from "@/lib/collab/live";
import { __resetCollabLinesForTests, fillLine, useCollab } from "@/lib/collab/use-collab";
import {
  ME,
  PRIYA,
  collabSwitch,
  entry,
  realBlock,
  seedShared,
} from "@/lib/collab/__tests__/collab-test-utils";
import { CollabCanvasOverlay, sharedPopoverBox } from "../canvas-overlay";
import { OwnBlockMark } from "../own-block-mark";
import { OwnBlockMenuItems, SharedBlockMenu } from "../block-menu-items";

const L = COLLAB_LINES_DEFAULT;

function Overlay() {
  const collab = useCollab();
  return collab ? <CollabCanvasOverlay collab={collab} /> : null;
}

/** The list the API answers with: the seeded one, unless a test says otherwise. */
const listBody = () => {
  const s = useSharedStore.getState();
  return {
    blocks: s.blocks,
    notes: s.notes,
    takenBack: s.takenBack,
    placements: s.placements,
    me: s.me,
  };
};

beforeEach(() => {
  vi.useRealTimers();
  __resetCollabLinesForTests();
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string) =>
    url.endsWith("/canvas/shared") ? listBody() : url.endsWith("collab-lines") ? { lines: {} } : {}
  );
  collabSwitch(true);
  seedShared();
});
afterEach(() => {
  cleanup();
  collabSwitch(false);
  useCanvasStore.getState().reset();
});

const calls = (pattern: string, method?: string) =>
  apiFetch.mock.calls.filter(
    ([url, init]) =>
      String(url).includes(pattern) &&
      (!method || (init as { method?: string } | undefined)?.method === method)
  );

describe("the canvas store (mayChange)", () => {
  it("mine, or mine via Moe; a block that names no maker is the canvas owner's", () => {
    expect(mayChange({ author: ME }, ME)).toBe(true);
    expect(mayChange({ author: PRIYA }, ME)).toBe(false);
    expect(mayChange({ ask: { by: ME } }, ME)).toBe(true);
    expect(mayChange({ ask: { by: PRIYA } }, ME)).toBe(false);
    expect(mayChange({}, ME)).toBe(true);
  });

  it("someone else's placed shared block joins my canvas at my placement; stale or hidden ones do not", () => {
    const c = useCanvasStore.getState();
    expect(c.foreignIds).toEqual(["p-table"]);
    expect(c.blocks.find((b) => b.id === "p-table")).toMatchObject({ x: 400, author: PRIYA });
    // Shared again since I placed it: stale until I put it on my canvas again. Hidden: off my canvas view.
    const e = entry("p-table", PRIYA, "Priya", { sharedAt: "2026-10-29T10:00:00.000Z" });
    act(() =>
      c.setForeign(
        [e],
        [{ id: "p-table", x: 1, y: 1, w: 300, h: 120, sharedAt: "2026-10-29T09:00:00.000Z" }]
      )
    );
    expect(useCanvasStore.getState().foreignIds).toEqual([]);
    act(() =>
      useCanvasStore
        .getState()
        .setForeign(
          [e],
          [{ id: "p-table", x: 1, y: 1, w: 300, h: 120, sharedAt: e.sharedAt, hidden: true }]
        )
    );
    expect(useCanvasStore.getState().blocks.map((b) => b.id)).toEqual(["real-1"]);
  });

  it("their words never change; their place moves through my placement; they never save with my canvas", async () => {
    const moved = vi.fn();
    useCanvasStore.setState({ onPlacementChange: moved, version: 3 });
    const c = useCanvasStore.getState();
    act(() =>
      c.updateBlock("p-table", { x: 10, data: { type: "text", content: "<p>hacked</p>" } })
    );
    const b = useCanvasStore.getState().blocks.find((x) => x.id === "p-table")!;
    expect(b.x).toBe(10);
    expect((b.data as { content: string }).content).toBe("<p>p-table</p>");
    expect(moved).toHaveBeenCalledWith({ id: "p-table", x: 10, y: 0, w: 300, h: 120 });
    act(() =>
      useCanvasStore.setState(() => ({
        connections: [
          { id: "e-own", fromBlockId: "real-1", toBlockId: "real-1" },
          { id: "e-cross", fromBlockId: "real-1", toBlockId: "p-table" },
        ],
      }))
    );
    await act(() => useCanvasStore.getState().saveCanvas());
    const put = calls("/workspaces/ws-1/canvas", "PUT")[0]!;
    const body = JSON.parse((put[1] as { body: string }).body) as {
      blocks: { id: string }[];
      connections: { id: string }[];
    };
    expect(body.blocks.map((x) => x.id)).toEqual(["real-1"]);
    expect(body.connections.map((x) => x.id)).toEqual(["e-own"]);
  });

  it("a new block names its maker: me, or for Moe's answer the one who asked", () => {
    const c = useCanvasStore.getState();
    act(() => c.addBlock(realBlock("new-1")));
    act(() => c.addBlock(realBlock("moe-1", { ask: { by: "u-asker" } })));
    const blocks = useCanvasStore.getState().blocks;
    expect(blocks.find((b) => b.id === "new-1")!.author).toBe(ME);
    expect(blocks.find((b) => b.id === "moe-1")!.author).toBe("u-asker");
    // A duplicate or paste of someone else's block is my copy.
    act(() => useCanvasStore.getState().addBlock(realBlock("dup-1", { author: PRIYA })));
    expect(useCanvasStore.getState().blocks.find((b) => b.id === "dup-1")!.author).toBe(ME);
    // Undo, grouping and Moe's changes reach my own blocks only.
    act(() => useCanvasStore.getState().setBlocks([realBlock("real-1")]));
    expect(useCanvasStore.getState().blocks.map((b) => b.id)).toEqual(["real-1", "p-table"]);
    // Grouping a selection that holds someone else's block groups only mine.
    const group = realBlock("g-1", {
      type: "group",
      data: { type: "group", label: "", collapsed: false, childIds: ["real-1", "p-table"] },
    });
    act(() =>
      useCanvasStore
        .getState()
        .setBlocks([...useCanvasStore.getState().blocks.filter((b) => b.id !== "p-table"), group])
    );
    const g = useCanvasStore.getState().blocks.find((b) => b.id === "g-1")!;
    expect((g.data as { childIds: string[] }).childIds).toEqual(["real-1"]);
    expect(useCanvasStore.getState().foreignIds).toEqual(["p-table"]);
  });

  it("Clear (Ctrl+A, Delete): my blocks go as today; others' go back to the list, in one write, list untouched", async () => {
    vi.useFakeTimers();
    connectCanvas();
    const c = useCanvasStore.getState();
    act(() => {
      c.removeBlock("real-1");
      c.removeBlock("p-table");
    });
    const s = useCanvasStore.getState();
    expect(s.blocks).toEqual([]);
    expect(s.deletedBlockIds).toEqual(["real-1"]);
    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    const removes = calls("/canvas/placements/remove", "POST");
    expect(removes).toHaveLength(1);
    expect(JSON.parse((removes[0]![1] as { body: string }).body)).toEqual({ ids: ["p-table"] });
    // Nothing unshared, nothing written to the list.
    expect(calls("/canvas/shared/", "DELETE")).toHaveLength(0);
    expect(useSharedStore.getState().blocks.map((b) => b.blockId)).toContain("p-table");
  });
});

describe("someone else's shared block on my canvas", () => {
  it("names its author and offers Note, Make a copy, Remove from my canvas; trying to edit says whose it is", () => {
    render(<OwnBlockMark blockId="p-table" />);
    expect(screen.getByTestId("collab-author").textContent).toBe("Priya");
    expect(screen.getByTestId("collab-block-note")).toBeTruthy();
    expect(screen.getByTestId("collab-block-copy")).toBeTruthy();
    expect(screen.getByTestId("collab-block-remove")).toBeTruthy();
    expect(screen.queryByTestId("collab-block-owner-unshare")).toBeNull();
    act(() => useSharedStore.getState().setRefused("p-table"));
    expect(screen.getByTestId("collab-edit-refused").textContent).toBe(
      fillLine(L.edit_refused, { name: "Priya" })
    );
  });

  it("K5: when its author changes it, it says 'Priya edited' where the author chip sits, with a ring, then not", () => {
    render(<OwnBlockMark blockId="p-table" />);
    act(() => useCanvasLiveStore.setState({ flash: { "p-table": "Priya" } }));
    expect(screen.getByTestId("collab-edited-tag").textContent).toBe(
      fillLine(L.edited_flash, { name: "Priya" })
    );
    expect(screen.getByTestId("collab-edited-ring")).toBeTruthy();
    expect(screen.queryByTestId("collab-author-mark")).toBeNull();
    act(() => useCanvasLiveStore.setState({ flash: {} }));
    expect(screen.queryByTestId("collab-edited-tag")).toBeNull();
    expect(screen.getByTestId("collab-author").textContent).toBe("Priya");
  });

  it("Make a copy asks the API for my copy and puts it on my canvas as my block", async () => {
    apiFetch.mockImplementation(async (url: string) =>
      url.endsWith("/copy")
        ? { block: realBlock("copy-1", { author: ME }) }
        : url.endsWith("/canvas/shared")
          ? listBody()
          : {}
    );
    render(<OwnBlockMark blockId="p-table" />);
    fireEvent.click(screen.getByTestId("collab-block-copy"));
    await waitFor(() =>
      expect(useCanvasStore.getState().blocks.some((b) => b.id === "copy-1")).toBe(true)
    );
    expect(useCanvasStore.getState().foreignIds).not.toContain("copy-1");
  });

  it("a note goes to the block for everyone (Can view too); Can view makes no copy", async () => {
    seedShared({ role: "viewer" });
    render(<OwnBlockMark blockId="p-table" />);
    expect(screen.queryByTestId("collab-block-copy")).toBeNull();
    fireEvent.click(screen.getByTestId("collab-block-note"));
    const box = screen.getByPlaceholderText(L.note_shared);
    fireEvent.change(box, { target: { value: "Source year?" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(calls("/canvas/shared/p-table/notes", "POST")).toHaveLength(1));
  });

  it("the owner may unshare it; the menu has nothing that changes its words", () => {
    seedShared({ role: "owner" });
    render(<SharedBlockMenu x={0} y={0} blockId="p-table" onClose={() => {}} />);
    const items = within(screen.getByTestId("collab-shared-block-menu"))
      .getAllByRole("menuitem")
      .map((el) => el.getAttribute("data-testid"));
    expect(items).toEqual([
      "collab-menu-note",
      "collab-menu-copy",
      "collab-menu-remove",
      "collab-menu-owner-unshare",
    ]);
  });
});

describe("my own block", () => {
  it("says Only you, and Share sends it (and what it stands on) to the Shared list", async () => {
    render(
      <>
        <OwnBlockMark blockId="real-1" />
        <OwnBlockMenuItems blockId="real-1" itemStyle={{}} onClose={() => {}} />
      </>
    );
    expect(within(screen.getByTestId("collab-own-mark")).getByText(L.only_you)).toBeTruthy();
    apiFetch.mockImplementation(async (url: string) =>
      url.endsWith("/canvas/shared")
        ? {
            ...listBody(),
            blocks: [entry("real-1", ME, "Arjun"), ...useSharedStore.getState().blocks],
          }
        : {}
    );
    fireEvent.click(screen.getByTestId("collab-menu-share"));
    await waitFor(() =>
      expect(within(screen.getByTestId("collab-own-mark")).getByText(L.shared)).toBeTruthy()
    );
    const post = calls("/workspaces/ws-1/canvas/shared", "POST")[0]!;
    expect(JSON.parse((post[1] as { body: string }).body)).toEqual({ blockIds: ["real-1"] });
  });
});

describe("the Shared list", () => {
  const open = () => {
    render(<Overlay />);
    act(() => useSharedStore.getState().setOpen(true));
  };

  it("newest first, by person, On my canvas or Put on canvas", async () => {
    open();
    const rows = screen.getAllByTestId("collab-shared-row");
    expect(rows.map((r) => r.getAttribute("data-block"))).toEqual(["p-table", "r-note"]);
    expect(within(rows[0]!).getByText(L.on_my_canvas)).toBeTruthy();
    expect(screen.getAllByTestId("collab-new-dot")).toHaveLength(2);
    fireEvent.click(within(rows[1]!).getByTestId("collab-put-on-canvas"));
    await waitFor(() => expect(calls("/canvas/shared/r-note/pull", "POST")).toHaveLength(1));
  });

  it("Unshare shows for the author and the owner only", () => {
    open();
    expect(screen.queryAllByTestId("collab-list-unshare")).toHaveLength(0);
    cleanup();
    seedShared({ role: "owner" });
    open();
    expect(screen.getAllByTestId("collab-list-unshare")).toHaveLength(2);
  });

  it("its own close button closes it, and so does Escape", () => {
    open();
    expect(screen.getByTestId("collab-shared-panel")).toBeTruthy();
    fireEvent.click(screen.getByTestId("collab-shared-close"));
    expect(screen.queryByTestId("collab-shared-panel")).toBeNull();
    expect(useSharedStore.getState().open).toBe(false);
    act(() => useSharedStore.getState().setOpen(true));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("collab-shared-panel")).toBeNull();
  });

  it("S3: a popover over the page, not inside the canvas, and reachable on a 360 px phone", () => {
    // Under its button, right edges together, inside the 16 px gutters; never under min(320, 100vw - 32).
    expect(sharedPopoverBox({ bottom: 48, right: 300 }, { width: 360, height: 700 })).toEqual({
      top: 54,
      left: 16,
      width: 328,
      maxHeight: 630,
    });
    expect(sharedPopoverBox({ bottom: 48, right: 1200 }, { width: 1440, height: 900 })).toEqual({
      top: 54,
      left: 840,
      width: 360,
      maxHeight: 830,
    });
    // A button near the left edge: the popover still fits on screen.
    expect(sharedPopoverBox({ bottom: 48, right: 60 }, { width: 1024, height: 700 }).left).toBe(16);

    const host = document.createElement("div");
    host.style.overflow = "hidden";
    host.style.width = "120px";
    document.body.appendChild(host);
    render(<Overlay />, { container: host });
    act(() => useSharedStore.getState().setOpen(true));
    const panel = screen.getByTestId("collab-shared-panel");
    // Drawn on the page, so a narrow (clipping) canvas cannot hide it.
    expect(host.contains(panel)).toBe(false);
    expect(panel.parentElement).toBe(document.body);
    expect(panel.className).toContain("fixed");
    host.remove();
  });

  it("hide by avatar hides that person's blocks on my canvas (my placements)", async () => {
    render(<Overlay />);
    fireEvent.click(screen.getByTestId("collab-show-toggle"));
    await waitFor(() => expect(calls("/canvas/placements", "PATCH")).toHaveLength(1));
    const body = JSON.parse((calls("/canvas/placements", "PATCH")[0]![1] as { body: string }).body);
    expect(body).toEqual({ placements: [{ id: "p-table", hidden: true }] });
  });
});
