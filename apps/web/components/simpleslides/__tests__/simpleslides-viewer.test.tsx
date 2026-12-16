// @vitest-environment jsdom

/**
 * simpleslides: the deck viewer. Every page sits in a frame sandboxed with no permissions at all (the one security
 * boundary for the server's page HTML), while editing too and with the editing flag on (phase 1 takes fallback (b): the
 * slide is never loosened); the arrow keys move between pages. Editing (phase 1) is on by default (24 Nov: no Edit
 * toggle): in a team the first click into the deck takes the check-out; the slide menu duplicates, moves and deletes
 * (our own dialog) by stable id at the version read; drag reorders; leaving the deck cuts the editing spell's version;
 * someone else holding the deck leaves it read only; a deck made before editing says so with the Bench's line; Versions
 * (on the bar under the deck) lists, previews (read only) and restores (our own dialog). The top bar has Present and
 * Open as PPTX: a new .pptx file made from the deck and opened, or, made before, a choice between that file and a
 * fresh one.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DocHeaderActionsSlot } from "@/components/workspace/doc-header-actions";
import { SLIDES_CHANGE_LINES_DEFAULT, type SimpleDeck } from "@simplesurface/shared";
import { useDocumentStore } from "@/lib/document-store";

const api = vi.hoisted(() => ({
  apiReadDeck: vi.fn(),
  apiSlidesOp: vi.fn(),
  apiSlideWords: vi.fn(),
  apiEndSpell: vi.fn(),
  apiFileVersions: vi.fn(),
  apiRestoreFileVersion: vi.fn(),
  apiVersionDeck: vi.fn(),
  apiDownloadDeck: vi.fn(),
  apiOpenAsPptx: vi.fn(),
  apiSlideBoxes: vi.fn(
    (_d: string, _s: string): Promise<unknown> => Promise.resolve({ slide: "", boxes: null })
  ),
  apiSlideFigures: vi.fn((_d: string): Promise<unknown> => Promise.resolve({ figures: {} })),
}));
vi.mock("@/lib/api-simpleslides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-simpleslides")>()),
  ...api,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: vi.fn(() => Promise.reject(new Error("offline"))),
}));

const collab = vi.hoisted(() => ({
  on: false,
  team: false,
  role: "owner" as "owner" | "edit" | "view",
  lease: null as null | {
    itemId: string;
    holderId: string;
    holderName: string;
    acquiredAt: string;
    expiresAt: string;
  },
  checkOut: vi.fn(),
}));
vi.mock("@/lib/collab/use-collab", () => ({
  useCollabEnabled: () => collab.on,
  useCollab: () => (collab.on ? { t: (id: string) => id } : null),
}));
vi.mock("@/lib/collab/people", () => ({
  useMyCollab: () => ({
    workspaceId: "ws-1",
    team: collab.team,
    role: collab.role,
    wsPays: true,
    ownerName: "",
  }),
}));
vi.mock("@/lib/collab/leases", () => ({
  useWorkspaceLeases: () =>
    collab.team ? { me: "me", leases: collab.lease ? [collab.lease] : [], lockHours: 8 } : null,
  leaseOf: (d: { leases: { itemId: string }[] } | null, id: string) =>
    d?.leases.find((l) => l.itemId === id) ?? null,
  useLeaseStore: () => ({ checkOut: collab.checkOut }),
  clockOf: () => "10:00",
}));

import { SimpleSlidesViewer } from "../simpleslides-viewer";
import { wordRuns } from "../words";
import { SAVE_PAUSE_MS } from "../hand-editor";
import { useFileJobsStore } from "@/lib/file-jobs-store";

const L = SLIDES_CHANGE_LINES_DEFAULT;

const V1: SimpleDeck = {
  kind: "simpleslides",
  v: 1,
  theme: "classic",
  title: "Pods",
  css: ".ss-slide{color:#123456}",
  slides: [
    { id: "p1", html: '<section class="ss-slide">Cover</section>', refs: [], charts: [] },
    { id: "p2", html: '<section class="ss-slide">Market</section>', refs: ["A1:n1"], charts: [] },
    { id: "p3", html: '<section class="ss-slide">Prices</section>', refs: [], charts: [] },
  ],
};

const page = (id: string, words: string) => ({
  id,
  html: `<section class="ss-slide"><header><h1 class="ss-title">${words}</h1></header><main class="ss-body"><p data-part="b1">Costs fell <span class="fig" data-fig="A1:n2">12%</span> a year.</p></main></section>`,
  refs: ["A1:n2"],
  charts: [],
  env: { title: words, html: "<p>Costs fell {A1:n2} a year.</p>" },
  row: { title: words, settled: words, sources: ["A1"] },
});

const V2: SimpleDeck = {
  ...V1,
  v: 2,
  kit: { sha: "a".repeat(64) },
  slides: [
    {
      id: "s_cover",
      html: '<section class="ss-slide">Cover</section>',
      refs: [],
      charts: [],
      cover: { sentence: null, date: "17 November 2026" },
    },
    page("s_aaaa", "Market grows"),
    page("s_bbbb", "Prices fall"),
    page("s_cccc", "What to do"),
  ],
};

const open = async (deck: SimpleDeck, version = 7) => {
  api.apiReadDeck.mockResolvedValue({ version, deck });
  render(<SimpleSlidesViewer fileId="d1" fileName="Pods" workspaceId="ws-1" />);
  return screen.findByTestId("simpleslides-viewer");
};

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  collab.on = false;
  collab.team = false;
  collab.role = "owner";
  collab.lease = null;
  collab.checkOut.mockReset();
  api.apiEndSpell.mockResolvedValue({ n: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("SimpleSlidesViewer: reading", () => {
  it("shows every page in a frame with no permissions, through srcdoc with its CSP", async () => {
    await open(V1);
    const frames = document.querySelectorAll("iframe");
    expect(frames).toHaveLength(4);
    for (const f of frames) {
      expect(f.getAttribute("sandbox")).toBe("");
      const doc = f.getAttribute("srcdoc") ?? "";
      expect(doc).toContain("default-src 'none'");
      expect(doc).toContain(".ss-slide{color:#123456}");
      expect(f.style.pointerEvents).toBe("none");
    }
    expect(screen.getByTestId("simpleslides-current").getAttribute("data-page")).toBe("1");
  });

  it("moves between pages with the arrow keys, Home and End, and by its strip", async () => {
    const viewer = await open(V1);
    const at = () => screen.getByTestId("simpleslides-current").getAttribute("data-page");
    fireEvent.keyDown(viewer, { key: "ArrowRight" });
    expect(at()).toBe("2");
    fireEvent.keyDown(viewer, { key: "End" });
    expect(at()).toBe("3");
    fireEvent.keyDown(viewer, { key: "Home" });
    expect(at()).toBe("1");
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    expect(at()).toBe("2");
  });

  it("the rail numbers every slide, the Sources page too, as the slide itself does", async () => {
    await open({
      ...V1,
      slides: [
        ...V1.slides,
        {
          id: "p4",
          html: '<section class="ss-slide">Sources</section>',
          refs: [],
          charts: [],
          end: "sources",
        },
      ],
    } as SimpleDeck);
    const numbers = screen
      .getAllByTestId("simpleslides-thumb")
      .map((t) => t.previousElementSibling?.textContent);
    expect(numbers).toEqual(["1", "2", "3", "4"]);
  });

  it("a deck made before editing: readable, the Bench's line, no slide menu and no Versions", async () => {
    await open(V1);
    expect(screen.getByTestId("simpleslides-line").textContent).toBe(L.before_editing);
    expect(screen.queryByTestId("simpleslides-slide-menu")).toBeNull();
    expect(screen.queryByTestId("simpleslides-versions-toggle")).toBeNull();
  });

  it("the tab strip has Present and the hero Open as PPTX only (no deck name, no Open as simpledoc); Versions sits under the deck beside the slide count", async () => {
    api.apiReadDeck.mockResolvedValue({ version: 7, deck: V2 });
    render(
      <>
        <DocHeaderActionsSlot />
        <SimpleSlidesViewer fileId="d1" fileName="Pods" workspaceId="ws-1" />
      </>
    );
    await screen.findByTestId("simpleslides-viewer");
    const slot = screen.getByTestId("doc-header-actions");
    expect([...slot.querySelectorAll("button")].map((b) => b.getAttribute("data-testid"))).toEqual([
      "simpleslides-present-open",
      "simpleslides-open-pptx",
    ]);
    // The deck is renamed on its tab, in the files list, on its file card or by asking Moe: not here.
    expect(slot.textContent).not.toContain("Pods");
    expect(screen.getByTestId("simpleslides-open-pptx").textContent).toBe("Open as PPTX");
    // No Edit toggle, no Done, no Download on the deck: Download PDF / PPTX and Share are the file's ⋯ menu.
    expect(screen.queryByTestId("simpleslides-edit")).toBeNull();
    expect(screen.queryByTestId("simpleslides-done")).toBeNull();
    expect(screen.queryByTestId("simpleslides-download")).toBeNull();
    const bar = screen.getByTestId("simpleslides-shortcut-bar");
    expect(bar.contains(screen.getByTestId("simpleslides-versions-toggle"))).toBe(true);
    expect(screen.getByTestId("simpleslides-slide-count").textContent).toBe("Slide 1 of 4");
    expect(slot.contains(screen.getByTestId("simpleslides-versions-toggle"))).toBe(false);
    expect(screen.queryByTestId("simpleslides-toolbar")).toBeNull();
    expect(screen.queryByTestId("doc-header-actions-inline")).toBeNull();
  });

  it("the slide count follows the slide shown", async () => {
    const viewer = await open(V2);
    fireEvent.keyDown(viewer, { key: "ArrowRight" });
    fireEvent.keyDown(viewer, { key: "ArrowRight" });
    expect(screen.getByTestId("simpleslides-slide-count").textContent).toBe("Slide 3 of 4");
  });

  it("a deck made before editing keeps its line on a row of its own", async () => {
    await open(V1);
    expect(screen.getByTestId("simpleslides-toolbar").textContent).toContain(L.before_editing);
  });

  it("a file that is not a deck shows its name, never its bytes", async () => {
    api.apiReadDeck.mockResolvedValue(null);
    render(<SimpleSlidesViewer fileId="d1" fileName="Pods" workspaceId="ws-1" />);
    expect(await screen.findByText("Pods")).toBeTruthy();
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
  });

  it("a deck kept as written (v2) shows its pages' HTML, never their written form", async () => {
    await open(V2);
    const docs = [...document.querySelectorAll("iframe")].map(
      (f) => f.getAttribute("srcdoc") ?? ""
    );
    expect(docs.some((d) => d.includes("Market grows"))).toBe(true);
    expect(docs.some((d) => d.includes("{A1:n2}"))).toBe(false);
  });

  it("the thumbnails take their width from the column, and the column scrolls one way only", async () => {
    await open(V2);
    const strip = screen.getByTestId("simpleslides-strip");
    expect(strip.className).toContain("overflow-x-hidden");
    expect(strip.className).toContain("overflow-y-auto");
    // jsdom lays nothing out (0 wide): the column's own width stands in, less padding, number and gap.
    const thumb = screen
      .getAllByTestId("simpleslides-thumb")[0]!
      .querySelector("iframe")!.parentElement!;
    expect(parseFloat(thumb.style.width)).toBeLessThanOrEqual(
      parseFloat(strip.style.width) - 2 * 8 - 16 - 6
    );
  });

  it("the strip keeps a stable scrollbar gutter, and its thumbnails don't follow its measured inner width", async () => {
    // A column that measures a scrollbar's 17px narrower inside (Windows) must draw the same thumbnails as one that
    // measures none: the flicker loop (a bar appears, thumbnails shrink, the deck fits, the bar goes) has no lever.
    const widths = async (inner: number) => {
      const spy = vi
        .spyOn(HTMLElement.prototype, "clientWidth", "get")
        .mockImplementation(function (this: HTMLElement) {
          return this.dataset.testid === "simpleslides-strip" ? inner : 0;
        });
      const view = render(<SimpleSlidesViewer fileId="d1" fileName="Pods" workspaceId="ws-1" />);
      await screen.findAllByTestId("simpleslides-thumb");
      const strip = screen.getByTestId("simpleslides-strip");
      expect(strip.className).toContain("[scrollbar-gutter:stable]");
      const w = screen
        .getAllByTestId("simpleslides-thumb")
        .map((t) => t.querySelector("iframe")?.parentElement?.style.width);
      view.unmount();
      spy.mockRestore();
      return w;
    };
    api.apiReadDeck.mockResolvedValue({ version: 7, deck: V2 });
    const withBar = await widths(160 - 1 - 17);
    const without = await widths(160 - 1);
    expect(withBar.length).toBeGreaterThan(0);
    expect(withBar).toEqual(without);
  });
});

describe("SimpleSlidesViewer: editing", () => {
  it("in Edit, with the flag on too, every frame stays fully sandboxed (fallback (b)): the slide is never loosened", async () => {
    vi.stubEnv("NEXT_PUBLIC_SIMPLESLIDES_EDIT_FRAME", "1");
    await open(V2);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    await screen.findByTestId("simpleslides-hand-editor");
    for (const f of document.querySelectorAll("iframe")) {
      expect(f.getAttribute("sandbox")).toBe("");
      expect(f.style.pointerEvents).toBe("none");
    }
  });

  it("editing on the slide: the overlay is drawn in a layer beside the frame, never inside it; the frame stays as it was", async () => {
    vi.stubEnv("NEXT_PUBLIC_SIMPLESLIDES_EDIT_FRAME", "1");
    const font = {
      size: 20,
      lineHeight: 28,
      align: "left",
      color: "rgb(0, 0, 0)",
      bg: null,
      family: "Arial",
      weight: 400,
      italic: false,
      letterSpacing: 0,
      transform: "none",
    };
    api.apiSlideBoxes.mockImplementation((_d: string, id: string) => {
      const slide = V2.slides.find((x) => x.id === id)!;
      const rect = { x: 64, y: 80, w: 300, h: 28 };
      return Promise.resolve({
        slide: id,
        boxes: {
          runs: wordRuns(slide.html).map((r) => ({
            ...r,
            box: rect,
            lines: [rect],
            segLines: r.segs.map(() => [rect]),
            font,
          })),
          figs: [],
          charts: [],
        },
      });
    });
    await open(V2);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    const overlay = await screen.findByTestId("simpleslides-overlay");
    const current = screen.getByTestId("simpleslides-current");
    const frame = current.querySelector("iframe")!;
    expect(screen.getByTestId("simpleslides-overlay-layer").contains(overlay)).toBe(true);
    expect(frame.contains(overlay)).toBe(false);
    expect(current.contains(overlay)).toBe(true);
    for (const f of document.querySelectorAll("iframe")) {
      expect(f.getAttribute("sandbox")).toBe("");
      expect(f.style.pointerEvents).toBe("none");
    }
    // Only the large slide gets a layer; thumbnails stay as they were.
    expect(screen.getAllByTestId("simpleslides-overlay-layer")).toHaveLength(1);
    api.apiSlideBoxes.mockImplementation(() => Promise.resolve({ slide: "", boxes: null }));
  });

  it("the cover is typed on like any slide (staging walk, 26 Nov): its title and sentence in the words editor", async () => {
    vi.stubEnv("NEXT_PUBLIC_SIMPLESLIDES_EDIT_FRAME", "1");
    api.apiSlideBoxes.mockImplementation(() => Promise.resolve({ slide: "", boxes: null }));
    const cover = {
      ...V2.slides[0]!,
      html:
        '<section class="ss-slide ss-cover"><div class="ss-cover-main"><div class="ss-kicker">For the board</div>' +
        '<h1 class="ss-title">Pods outlook</h1><div class="ss-sub">Demand keeps rising.</div>' +
        '<div class="ss-date">17 November 2026</div></div></section>',
      cover: { sentence: "Demand keeps rising.", date: "17 November 2026" },
    };
    await open({ ...V2, slides: [cover, ...V2.slides.slice(1)] });
    // The cover is the slide shown when the deck opens.
    await screen.findByTestId("simpleslides-hand-editor");
    const runs = screen.getAllByTestId("simpleslides-run");
    expect(runs.map((r) => [...r.querySelectorAll("input")].map((i) => i.value))).toEqual([
      ["Pods outlook"],
      ["Demand keeps rising."],
    ]);
  });

  it("typing on a slide is on with no build switch (3.5.13, 28 Nov): the words open, and every frame stays sandboxed", async () => {
    await open(V2);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    await screen.findByTestId("simpleslides-hand-editor");
    for (const f of document.querySelectorAll("iframe")) expect(f.getAttribute("sandbox")).toBe("");
  });

  it("the words box is behind its kill switch: NEXT_PUBLIC_SIMPLESLIDES_HAND_WORDS=0, Edit has the slide menu and no words box", async () => {
    vi.stubEnv("NEXT_PUBLIC_SIMPLESLIDES_HAND_WORDS", "0");
    await open(V2);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    expect(await screen.findAllByTestId("simpleslides-slide-menu")).toHaveLength(3);
    expect(screen.queryByTestId("simpleslides-hand-editor")).toBeNull();
    // A blank slide is there to be typed on: with the flag off there is no Add slide.
    fireEvent.click(screen.getAllByTestId("simpleslides-slide-menu")[0]!);
    expect(screen.queryByText(L.add_after)).toBeNull();
    expect(screen.queryByTestId("simpleslides-add-slide")).toBeNull();
  });

  it("Add slide: after a slide from its menu, or after the last page from the strip; the new slide is shown", async () => {
    vi.stubEnv("NEXT_PUBLIC_SIMPLESLIDES_EDIT_FRAME", "1");
    await open(V2, 7);
    const added = {
      ...V2,
      slides: [V2.slides[0]!, V2.slides[1]!, page("s_new1", "New slide"), ...V2.slides.slice(2)],
    };
    api.apiSlidesOp.mockResolvedValue({
      version: 8,
      n: 3,
      slide: "s_new1",
      line: "Slide 3 added.",
      deck: added,
    });
    fireEvent.click((await screen.findAllByTestId("simpleslides-slide-menu"))[0]!);
    fireEvent.click(screen.getByText(L.add_after));
    await waitFor(() =>
      expect(api.apiSlidesOp).toHaveBeenCalledWith("d1", {
        op: "add",
        slide: "s_aaaa",
        version: 7,
      })
    );
    expect(await screen.findByText("Slide 3 added.")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("simpleslides-current").getAttribute("data-page")).toBe("3")
    );
    // The strip's Add slide sits under the last page and adds after it.
    fireEvent.click(screen.getByTestId("simpleslides-add-slide"));
    await waitFor(() =>
      expect(api.apiSlidesOp).toHaveBeenLastCalledWith("d1", {
        op: "add",
        slide: "s_cccc",
        version: 8,
      })
    );
  });

  it("the slide menu: Duplicate, Move up, Move down by id at the version read; the line and the new deck shown", async () => {
    await open(V2, 7);
    const moved = { ...V2, slides: [V2.slides[0]!, V2.slides[2]!, V2.slides[1]!, V2.slides[3]!] };
    api.apiSlidesOp.mockResolvedValue({ version: 8, n: 3, line: "Slide 3 moved.", deck: moved });
    const menus = await screen.findAllByTestId("simpleslides-slide-menu");
    // Slide 2 has no Move up (the cover stays first); slide 3 has both.
    fireEvent.click(menus[0]!);
    expect(screen.queryByText(L.move_up)).toBeNull();
    fireEvent.click(menus[1]!);
    fireEvent.click(screen.getByText(L.move_up));
    await waitFor(() =>
      expect(api.apiSlidesOp).toHaveBeenCalledWith("d1", {
        op: "move",
        slide: "s_bbbb",
        to: 2,
        version: 7,
      })
    );
    expect(await screen.findByText("Slide 3 moved.")).toBeTruthy();
    // The next change sends the version the last one returned.
    api.apiSlidesOp.mockResolvedValue({ version: 9, n: 4, line: "Slide 2 copied.", deck: moved });
    fireEvent.click(screen.getAllByTestId("simpleslides-slide-menu")[0]!);
    fireEvent.click(screen.getByText(L.duplicate));
    await waitFor(() =>
      expect(api.apiSlidesOp).toHaveBeenLastCalledWith("d1", {
        op: "duplicate",
        slide: "s_bbbb",
        version: 8,
      })
    );
    fireEvent.click(screen.getAllByTestId("simpleslides-slide-menu")[1]!);
    fireEvent.click(screen.getByText(L.move_down));
    await waitFor(() =>
      expect(api.apiSlidesOp).toHaveBeenLastCalledWith("d1", {
        op: "move",
        slide: "s_aaaa",
        to: 4,
        version: 9,
      })
    );
  });

  it("Delete asks in our own dialog first; Cancel changes nothing", async () => {
    await open(V2);
    fireEvent.click((await screen.findAllByTestId("simpleslides-slide-menu"))[2]!);
    fireEvent.click(screen.getByText(L.delete));
    expect(await screen.findByText("Delete slide 4?")).toBeTruthy();
    fireEvent.click(screen.getByTestId("simpleslides-delete-confirm-cancel"));
    expect(api.apiSlidesOp).not.toHaveBeenCalled();
    api.apiSlidesOp.mockResolvedValue({
      version: 8,
      n: 2,
      line: "Slide 4 removed.",
      deck: { ...V2, slides: V2.slides.slice(0, 3) },
    });
    fireEvent.click(screen.getAllByTestId("simpleslides-slide-menu")[2]!);
    fireEvent.click(screen.getByText(L.delete));
    fireEvent.click(await screen.findByTestId("simpleslides-delete-confirm-confirm"));
    await waitFor(() =>
      expect(api.apiSlidesOp).toHaveBeenCalledWith("d1", {
        op: "delete",
        slide: "s_cccc",
        version: 7,
      })
    );
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-thumb")).toHaveLength(3));
  });

  it("drag a thumbnail onto another: a move to that place; the cover is not a place", async () => {
    await open(V2);
    await screen.findAllByTestId("simpleslides-slide-menu");
    api.apiSlidesOp.mockResolvedValue({ version: 8, n: 2, line: "Slide 4 moved.", deck: V2 });
    const rows = screen.getAllByTestId("simpleslides-thumb-row");
    expect(rows[0]!.getAttribute("draggable")).toBe("false");
    fireEvent.dragStart(rows[3]!);
    fireEvent.dragOver(rows[0]!);
    fireEvent.drop(rows[0]!);
    expect(api.apiSlidesOp).not.toHaveBeenCalled();
    fireEvent.dragStart(rows[3]!);
    fireEvent.dragOver(rows[1]!);
    fireEvent.drop(rows[1]!);
    await waitFor(() =>
      expect(api.apiSlidesOp).toHaveBeenCalledWith("d1", {
        op: "move",
        slide: "s_cccc",
        to: 2,
        version: 7,
      })
    );
  });

  it("a refusal says why in the deck's words and changes nothing on screen", async () => {
    await open(V2);
    api.apiSlidesOp.mockRejectedValue({ status: 409, body: { line: "stale", message: L.stale } });
    fireEvent.click((await screen.findAllByTestId("simpleslides-slide-menu"))[0]!);
    fireEvent.click(screen.getByText(L.duplicate));
    expect(await screen.findByText(L.stale)).toBeTruthy();
    expect(screen.getAllByTestId("simpleslides-thumb")).toHaveLength(4);
  });

  it("editing is on from the start: the slide menu is there, no Edit toggle; the numbers stay on every slide", async () => {
    await open(V2);
    expect(await screen.findAllByTestId("simpleslides-slide-menu")).toHaveLength(3);
    expect(screen.queryByTestId("simpleslides-edit")).toBeNull();
    const numbers = screen
      .getAllByTestId("simpleslides-thumb")
      .map((t) => t.previousElementSibling?.textContent);
    expect(numbers).toEqual(["1", "2", "3", "4"]);
    expect(api.apiEndSpell).not.toHaveBeenCalled();
  });

  it("leaving the deck (its tab hidden) ends the editing spell: its version is cut once", async () => {
    api.apiReadDeck.mockResolvedValue({ version: 7, deck: V2 });
    const r = render(<SimpleSlidesViewer fileId="d1" fileName="Pods" workspaceId="ws-1" />);
    await screen.findAllByTestId("simpleslides-slide-menu");
    r.rerender(<SimpleSlidesViewer fileId="d1" fileName="Pods" workspaceId="ws-1" isHidden />);
    await waitFor(() => expect(api.apiEndSpell).toHaveBeenCalledWith("d1"));
  });
});

describe("SimpleSlidesViewer: check-out", () => {
  it("in a team, opening the deck takes nothing; the first click into it takes the check-out", async () => {
    collab.on = collab.team = true;
    collab.checkOut.mockResolvedValue({ ok: true });
    await open(V2);
    expect(collab.checkOut).not.toHaveBeenCalled();
    expect(screen.queryByTestId("simpleslides-slide-menu")).toBeNull();
    fireEvent.pointerDown(screen.getAllByTestId("simpleslides-thumb")[1]!);
    await waitFor(() => expect(collab.checkOut).toHaveBeenCalledWith("ws-1", "d1"));
    expect(collab.checkOut).toHaveBeenCalledTimes(1);
  });

  it("refused (someone got there first): who holds it, and no Edit mode", async () => {
    collab.on = collab.team = true;
    collab.checkOut.mockResolvedValue({
      ok: false,
      lease: { holderName: "Ana", acquiredAt: "x" },
      line: "holder",
    });
    await open(V2);
    fireEvent.pointerDown(screen.getByTestId("simpleslides-stage"));
    expect(await screen.findByText("holder")).toBeTruthy();
    expect(screen.queryByTestId("simpleslides-slide-menu")).toBeNull();
  });

  it("someone else holds the deck: read only (no menu; a click takes nothing)", async () => {
    collab.on = collab.team = true;
    collab.lease = {
      itemId: "d1",
      holderId: "ana",
      holderName: "Ana",
      acquiredAt: "x",
      expiresAt: "y",
    };
    await open(V2);
    fireEvent.pointerDown(screen.getByTestId("simpleslides-stage"));
    expect(collab.checkOut).not.toHaveBeenCalled();
    expect(screen.queryByTestId("simpleslides-slide-menu")).toBeNull();
  });

  it("a member who can only view: no editing, and no Open as PPTX (they can't add files)", async () => {
    collab.on = collab.team = true;
    collab.role = "view";
    await open(V2);
    fireEvent.pointerDown(screen.getByTestId("simpleslides-stage"));
    expect(collab.checkOut).not.toHaveBeenCalled();
    expect(screen.queryByTestId("simpleslides-slide-menu")).toBeNull();
    expect(screen.queryByTestId("simpleslides-open-pptx")).toBeNull();
    expect(screen.getByTestId("simpleslides-present-open")).toBeTruthy();
  });
});

describe("SimpleSlidesViewer: Versions", () => {
  const rows = [
    {
      n: 3,
      reason: "edit",
      note: "Edited by hand.",
      createdAt: new Date().toISOString(),
      by: { id: "u", name: "Ana" },
      sizeBytes: 1,
      current: true,
    },
    {
      n: 2,
      reason: "checkin",
      note: "First pass",
      createdAt: new Date().toISOString(),
      by: { id: "u", name: "Olu" },
      sizeBytes: 1,
      current: false,
    },
    {
      n: 1,
      reason: "save",
      note: null,
      createdAt: new Date().toISOString(),
      by: null,
      sizeBytes: 1,
      current: false,
    },
  ];

  it("lists them newest first, with who and the note; Preview shows that version read only", async () => {
    api.apiFileVersions.mockResolvedValue(rows);
    await open(V2);
    fireEvent.click(screen.getByTestId("simpleslides-versions-toggle"));
    const items = await screen.findAllByTestId("simpleslides-version");
    expect(items.map((i) => i.getAttribute("data-n"))).toEqual(["3", "2", "1"]);
    expect(items[0]!.textContent).toContain("Edited by Ana");
    expect(items[1]!.textContent).toContain("“First pass”");
    // The current one is not restored onto itself.
    expect(
      (screen.getAllByTestId("simpleslides-version-restore")[0] as HTMLButtonElement).disabled
    ).toBe(true);
    api.apiVersionDeck.mockResolvedValue({ ...V2, slides: V2.slides.slice(0, 2) });
    fireEvent.click(screen.getAllByTestId("simpleslides-version-preview")[2]!);
    expect(await screen.findByText("Version 1, read only.")).toBeTruthy();
    expect(screen.getAllByTestId("simpleslides-thumb")).toHaveLength(2);
    expect(screen.queryByTestId("simpleslides-slide-menu")).toBeNull();
    // A Preview ends the editing spell first; back to the latest, editing is on again.
    expect(api.apiEndSpell).toHaveBeenCalledWith("d1");
    fireEvent.click(screen.getByText(L.back_to_latest));
    expect(screen.getAllByTestId("simpleslides-thumb")).toHaveLength(4);
    expect(await screen.findAllByTestId("simpleslides-slide-menu")).toHaveLength(3);
  });

  it("Restore asks in our own dialog, then restores at the version read and reads the deck again", async () => {
    api.apiFileVersions.mockResolvedValue(rows);
    await open(V2, 7);
    fireEvent.click(screen.getByTestId("simpleslides-versions-toggle"));
    await screen.findAllByTestId("simpleslides-version");
    api.apiRestoreFileVersion.mockResolvedValue({ version: 8, n: 4, line: "Version 2 restored." });
    fireEvent.click(screen.getAllByTestId("simpleslides-version-restore")[1]!);
    expect(await screen.findByText("Restore version 2?")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByTestId("simpleslides-restore-confirm-confirm"));
    });
    await waitFor(() => expect(api.apiRestoreFileVersion).toHaveBeenCalledWith("d1", 2, 7));
    expect(await screen.findByText("Version 2 restored.")).toBeTruthy();
    await waitFor(() => expect(api.apiReadDeck).toHaveBeenCalledTimes(2));
  });

  it("Restore with words typed and not yet saved: they are saved and the spell cut first; the restore goes at the version that save left", async () => {
    vi.stubEnv("NEXT_PUBLIC_SIMPLESLIDES_EDIT_FRAME", "1");
    api.apiFileVersions.mockResolvedValue(rows);
    api.apiSlideWords.mockResolvedValue({ version: 8, n: null, line: "Saved", deck: null });
    api.apiRestoreFileVersion.mockResolvedValue({ version: 9, n: 4, line: "Version 2 restored." });
    await open(V2, 7);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    // The slide's boxes can't be measured here: the words list is shown; type into it (the pause has not passed).
    const run = (await screen.findAllByTestId("simpleslides-run"))[1]!;
    fireEvent.change(run.querySelector("input")!, { target: { value: "Unit costs fell " } });
    expect(api.apiSlideWords).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("simpleslides-versions-toggle"));
    await screen.findAllByTestId("simpleslides-version");
    fireEvent.click(screen.getAllByTestId("simpleslides-version-restore")[1]!);
    await act(async () => {
      fireEvent.click(screen.getByTestId("simpleslides-restore-confirm-confirm"));
    });
    await waitFor(() => expect(api.apiRestoreFileVersion).toHaveBeenCalledWith("d1", 2, 8));
    expect(api.apiSlideWords).toHaveBeenCalledTimes(1);
    expect(api.apiSlideWords.mock.calls[0]![1]).toMatchObject({ slide: "s_aaaa", version: 7 });
    // Words saved, then the spell's version cut, then the restore.
    const order = (f: { mock: { invocationCallOrder: number[] } }) =>
      f.mock.invocationCallOrder[0]!;
    expect(order(api.apiSlideWords)).toBeLessThan(order(api.apiEndSpell));
    expect(order(api.apiEndSpell)).toBeLessThan(order(api.apiRestoreFileVersion));
  });
});

describe("SimpleSlidesViewer: many open decks (staging walk, 17 Nov)", () => {
  /** An IntersectionObserver that reports the first `n` observed boxes as near the view. */
  function nearFirst(n: number) {
    let seen = 0;
    class IO {
      constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {}
      observe() {
        const near = seen++ < n;
        this.cb([{ isIntersecting: near }]);
      }
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", IO);
  }
  afterEach(() => vi.unstubAllGlobals());

  const long: SimpleDeck = {
    ...V2,
    slides: [
      V2.slides[0]!,
      ...Array.from({ length: 30 }, (_, i) => page(`s_${String(i).padStart(4, "0")}`, `Page ${i}`)),
    ],
  };

  it("only the thumbnails near the strip's view are drawn; the rest are plain boxes of the same size", async () => {
    nearFirst(5);
    await open(long);
    const boxes = screen.getAllByTestId("simpleslides-thumb-box");
    expect(boxes).toHaveLength(31);
    expect(boxes.filter((b) => b.getAttribute("data-drawn") === "true")).toHaveLength(5);
    // Five thumbnails and the large slide: 6 frames, not 32.
    expect(document.querySelectorAll("iframe")).toHaveLength(6);
  });

  it("a deck whose tab is not shown mounts no frame; shown again, it draws without reading the deck again", async () => {
    api.apiReadDeck.mockResolvedValue({ version: 7, deck: long });
    const view = (hidden: boolean) => (
      <>
        {["d1", "d2", "d3", "d4", "d5"].map((id, k) => (
          <SimpleSlidesViewer
            key={id}
            fileId={id}
            fileName={id}
            workspaceId="ws-1"
            isHidden={hidden || k > 0}
          />
        ))}
      </>
    );
    const r = render(view(false));
    await screen.findByTestId("simpleslides-viewer");
    // Five decks of 31 slides open: only the shown one's frames (31 thumbnails here, with no observer, and its slide).
    expect(document.querySelectorAll("iframe")).toHaveLength(32);
    expect(screen.getAllByTestId("simpleslides-viewer-hidden")).toHaveLength(4);
    r.rerender(view(true));
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
    r.rerender(view(false));
    expect(document.querySelectorAll("iframe")).toHaveLength(32);
    expect(api.apiReadDeck).toHaveBeenCalledTimes(5);
  });
});

describe("SimpleSlidesViewer: Open as PPTX", () => {
  const opened = vi.fn(async (_id: string) => true);
  beforeEach(() => {
    opened.mockClear();
    useDocumentStore.setState({ openCreatedDocument: opened });
  });

  it("makes a new .pptx file from the deck (typed words saved first) and opens it in the editor", async () => {
    await open(V2);
    api.apiOpenAsPptx.mockResolvedValue({ made: true, documentId: "pp1", title: "Pods.pptx" });
    fireEvent.click(screen.getByTestId("simpleslides-open-pptx"));
    await waitFor(() => expect(opened).toHaveBeenCalledWith("pp1"));
    expect(api.apiOpenAsPptx).toHaveBeenCalledWith("d1", false);
    // The deck's editing spell is cut first, so the file is the deck as it is on screen.
    expect(api.apiEndSpell).toHaveBeenCalledWith("d1");
    expect(screen.getByTestId("simpleslides-line").textContent).toBe("");
  });

  it("shows progress while the file is made, and can't be asked twice meanwhile", async () => {
    await open(V2);
    let finish: (r: unknown) => void = () => undefined;
    api.apiOpenAsPptx.mockReturnValue(new Promise((r) => (finish = r)));
    fireEvent.click(screen.getByTestId("simpleslides-open-pptx"));
    await waitFor(() =>
      expect(screen.getByTestId("simpleslides-open-pptx").textContent).toBe("Making the PPTX…")
    );
    const button = screen.getByTestId("simpleslides-open-pptx") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(api.apiOpenAsPptx).toHaveBeenCalledTimes(1);
    await act(async () => finish({ made: true, documentId: "pp1", title: "Pods.pptx" }));
    await waitFor(() => expect(opened).toHaveBeenCalledWith("pp1"));
    expect(screen.getByTestId("simpleslides-open-pptx").textContent).toBe("Open as PPTX");
  });

  it("a PPTX made from this deck before: our own dialog offers it, or a fresh one; nothing is overwritten", async () => {
    await open(V2);
    api.apiOpenAsPptx.mockResolvedValue({
      made: false,
      existing: { documentId: "pp1", title: "Pods.pptx" },
    });
    fireEvent.click(screen.getByTestId("simpleslides-open-pptx"));
    const choice = await screen.findByTestId("simpleslides-pptx-choice");
    expect(choice.textContent).toContain("Pods.pptx");
    expect(screen.getByTestId("simpleslides-pptx-existing").textContent).toBe(
      "Open the existing PPTX"
    );
    expect(screen.getByTestId("simpleslides-pptx-fresh").textContent).toBe(
      "Make a fresh PPTX from the current deck"
    );
    expect(opened).not.toHaveBeenCalled();
    // Open the existing one: nothing is made.
    fireEvent.click(screen.getByTestId("simpleslides-pptx-existing"));
    await waitFor(() => expect(opened).toHaveBeenCalledWith("pp1"));
    expect(api.apiOpenAsPptx).toHaveBeenCalledTimes(1);
    // Asked again, the fresh one: a new file, asked for as fresh.
    fireEvent.click(screen.getByTestId("simpleslides-open-pptx"));
    await screen.findByTestId("simpleslides-pptx-choice");
    api.apiOpenAsPptx.mockResolvedValue({ made: true, documentId: "pp2", title: "Pods (2).pptx" });
    fireEvent.click(screen.getByTestId("simpleslides-pptx-fresh"));
    await waitFor(() => expect(opened).toHaveBeenLastCalledWith("pp2"));
    expect(api.apiOpenAsPptx).toHaveBeenLastCalledWith("d1", true);
  });

  it("a file that can't be made: the server's line shows in the viewer, nothing opens", async () => {
    await open(V1);
    api.apiOpenAsPptx.mockRejectedValue(
      new Error("The PPTX couldn't be made just now. Try again in a minute.")
    );
    fireEvent.click(screen.getByTestId("simpleslides-open-pptx"));
    await waitFor(() =>
      expect(screen.getByTestId("simpleslides-line").textContent).toBe(
        "The PPTX couldn't be made just now. Try again in a minute."
      )
    );
    expect(opened).not.toHaveBeenCalled();
  });

  it("is not offered while an earlier version is previewed (it converts the deck as it is now)", async () => {
    await open(V2);
    api.apiFileVersions.mockResolvedValue([
      {
        n: 2,
        reason: "edit",
        note: "x",
        createdAt: new Date().toISOString(),
        by: "A",
        sizeBytes: 1,
        current: true,
      },
      {
        n: 1,
        reason: "created",
        note: null,
        createdAt: new Date().toISOString(),
        by: "A",
        sizeBytes: 1,
        current: false,
      },
    ]);
    api.apiVersionDeck.mockResolvedValue(V2);
    fireEvent.click(screen.getByTestId("simpleslides-versions-toggle"));
    const preview = await screen.findAllByRole("button", { name: /preview/i });
    fireEvent.click(preview[preview.length - 1]!);
    await waitFor(() =>
      expect((screen.getByTestId("simpleslides-open-pptx") as HTMLButtonElement).disabled).toBe(
        true
      )
    );
  });
});

describe("SimpleSlidesViewer: Present", () => {
  const proto = HTMLElement.prototype as Omit<HTMLElement, "requestFullscreen"> & {
    requestFullscreen?: () => Promise<void>;
  };
  const real = proto.requestFullscreen;
  let fsEl: Element | null = null;
  beforeEach(() => {
    fsEl = null;
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => fsEl,
    });
    document.exitFullscreen = vi.fn(async () => {
      fsEl = null;
      document.dispatchEvent(new Event("fullscreenchange"));
    });
  });
  afterEach(() => {
    proto.requestFullscreen = real;
    vi.useRealTimers();
  });

  const present = async () => {
    expect(screen.getByTestId("simpleslides-present-open").textContent).toBe(L.present);
    fireEvent.click(screen.getByTestId("simpleslides-present-open"));
    return screen.findByTestId("simpleslides-present");
  };
  const shownPage = () =>
    screen.getByTestId("simpleslides-present-current").getAttribute("data-page");

  it("starts full screen at the current slide; keys move; Esc returns to the slide shown", async () => {
    proto.requestFullscreen = vi.fn(async () => {
      fsEl = screen.getByTestId("simpleslides-present");
    });
    const viewer = await open(V2);
    fireEvent.keyDown(viewer, { key: "ArrowRight" });
    const p = await present();
    await waitFor(() => expect(p.getAttribute("data-mode")).toBe("fullscreen"));
    expect(shownPage()).toBe("2");
    expect(screen.getByTestId("simpleslides-present-counter").textContent).toBe("2 / 4");
    // Every page drawn as the viewer draws it: sandboxed, through srcdoc.
    for (const f of p.querySelectorAll("iframe")) expect(f.getAttribute("sandbox")).toBe("");
    // The pages either side are already drawn, hidden, so moving is instant.
    expect(
      screen.getAllByTestId("simpleslides-present-next").map((e) => e.getAttribute("data-page"))
    ).toEqual(["1", "3"]);

    fireEvent.keyDown(p, { key: "ArrowRight" });
    fireEvent.keyDown(p, { key: " " });
    expect(shownPage()).toBe("4");
    fireEvent.keyDown(p, { key: "PageDown" }); // the last page stays
    expect(shownPage()).toBe("4");
    fireEvent.keyDown(p, { key: "PageUp" });
    fireEvent.keyDown(p, { key: "ArrowLeft" });
    fireEvent.keyDown(p, { key: "ArrowRight" });
    expect(shownPage()).toBe("3");
    // The viewer's own keys did not move underneath.
    expect(screen.getByTestId("simpleslides-current").getAttribute("data-page")).toBe("2");

    fireEvent.keyDown(p, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("simpleslides-present")).toBeNull());
    expect(document.exitFullscreen).toHaveBeenCalled();
    expect(screen.getByTestId("simpleslides-current").getAttribute("data-page")).toBe("3");
  });

  it("the browser leaving full screen (its own Esc) ends Present on the slide shown", async () => {
    proto.requestFullscreen = vi.fn(async () => {
      fsEl = screen.getByTestId("simpleslides-present");
    });
    await open(V2);
    const p = await present();
    await waitFor(() => expect(p.getAttribute("data-mode")).toBe("fullscreen"));
    fireEvent.keyDown(p, { key: "End" });
    act(() => {
      fsEl = null;
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    await waitFor(() => expect(screen.queryByTestId("simpleslides-present")).toBeNull());
    expect(screen.getByTestId("simpleslides-current").getAttribute("data-page")).toBe("4");
  });

  it("full screen refused: a full-window overlay that works the same; clicks and swipes move; X exits", async () => {
    proto.requestFullscreen = vi.fn(() => Promise.reject(new Error("denied")));
    await open(V2);
    const p = await present();
    await waitFor(() => expect(p.getAttribute("data-mode")).toBe("overlay"));
    expect(p.className).toContain("fixed");
    expect(p.className).toContain("inset-0");
    expect(shownPage()).toBe("1");
    p.getBoundingClientRect = () => ({ left: 0, width: 1000 }) as DOMRect;
    fireEvent.click(p, { clientX: 900 });
    fireEvent.click(p, { clientX: 900 });
    fireEvent.click(p, { clientX: 100 });
    expect(shownPage()).toBe("2");
    fireEvent.touchStart(p, { touches: [{ clientX: 600, clientY: 300 }] });
    fireEvent.touchEnd(p, { changedTouches: [{ clientX: 400, clientY: 310 }] });
    expect(shownPage()).toBe("3");
    expect(p.getAttribute("aria-label")).toBe(L.presenting);
    fireEvent.click(screen.getByRole("button", { name: L.end_presenting }));
    await waitFor(() => expect(screen.queryByTestId("simpleslides-present")).toBeNull());
    expect(screen.getByTestId("simpleslides-current").getAttribute("data-page")).toBe("3");
  });

  it("no Fullscreen API at all (an iPhone): the overlay; the counter fades after 2 s still", async () => {
    proto.requestFullscreen = undefined;
    await open(V2);
    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId("simpleslides-present-open"));
    const p = screen.getByTestId("simpleslides-present");
    expect(p.getAttribute("data-mode")).toBe("overlay");
    const counter = screen.getByTestId("simpleslides-present-counter");
    expect(counter.getAttribute("data-shown")).toBe("true");
    act(() => void vi.advanceTimersByTime(2100));
    expect(counter.getAttribute("data-shown")).toBe("false");
    fireEvent.mouseMove(p);
    expect(counter.getAttribute("data-shown")).toBe("true");
    // No editing controls while presenting.
    expect(p.querySelector("[data-testid=simpleslides-edit], [role=menu]")).toBeNull();
  });
});

describe("SimpleSlidesViewer: click a figure to see the passage it comes from (3.5.14)", () => {
  const PASSAGE = "Unit costs fell 12% a year between 2020 and 2024, as plants scaled up.";
  const figures = {
    "A1:n2": {
      value: "12%",
      passage: PASSAGE,
      period: "2020-2024",
      sources: [{ name: "IEA cost review", url: "https://www.iea.org/costs", year: "2025" }],
    },
  };
  /** Each page's boxes as the renderer measures them: its runs, and its one figure. */
  const measured = (_d: string, id: string) => {
    const slide = V2.slides.find((x) => x.id === id)!;
    const rect = { x: 64, y: 300, w: 80, h: 40 };
    const runs = wordRuns(slide.html);
    const body = runs.find((r) => r.figs.length);
    return Promise.resolve({
      slide: id,
      boxes: {
        runs: runs.map((r) => ({
          ...r,
          box: rect,
          lines: [rect],
          segLines: r.segs.map(() => [rect]),
        })),
        figs: body ? [{ k: body.k, i: 0, text: "12%", box: rect, lines: [rect] }] : [],
        charts: [],
      },
    });
  };
  beforeEach(() => {
    api.apiSlideFigures.mockResolvedValue({ figures });
    api.apiSlideBoxes.mockImplementation(measured);
  });

  it("on the deck: a figure is a button over the picture; clicked, its passage, period and source; the slide stays sandboxed", async () => {
    await open(V2);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    const spot = await screen.findByTestId("simpleslides-figure-spot");
    expect(api.apiSlideFigures).toHaveBeenCalledWith("d1");
    expect(spot.getAttribute("data-ref")).toBe("A1:n2");
    expect(spot.getAttribute("aria-label")).toBe("12%: see where it comes from");
    const current = screen.getByTestId("simpleslides-current");
    expect(current.contains(spot)).toBe(true);
    expect(current.querySelector("iframe")!.contains(spot)).toBe(false);
    for (const f of document.querySelectorAll("iframe")) expect(f.getAttribute("sandbox")).toBe("");

    fireEvent.click(spot);
    const card = await screen.findByTestId("simpleslides-figure-card");
    expect(screen.getByTestId("simpleslides-figure-passage").textContent).toBe(PASSAGE);
    expect(card.textContent).toContain("Period: 2020-2024");
    expect(card.querySelector("a")!.getAttribute("href")).toBe("https://www.iea.org/costs");
    // Its keys stay with it: the arrows don't move the deck under it; Esc closes it.
    fireEvent.keyDown(card, { key: "ArrowRight" });
    expect(current.getAttribute("data-page")).toBe("2");
    fireEvent.keyDown(card, { key: "Escape" });
    expect(screen.queryByTestId("simpleslides-figure-card")).toBeNull();
  });

  it("in Present: a click on a figure opens its card and does not move on; a click outside closes it", async () => {
    const proto = HTMLElement.prototype as Omit<HTMLElement, "requestFullscreen"> & {
      requestFullscreen?: () => Promise<void>;
    };
    const real = proto.requestFullscreen;
    proto.requestFullscreen = undefined;
    try {
      const viewer = await open(V2);
      fireEvent.keyDown(viewer, { key: "ArrowRight" });
      fireEvent.click(screen.getByTestId("simpleslides-present-open"));
      const p = await screen.findByTestId("simpleslides-present");
      const current = screen.getByTestId("simpleslides-present-current");
      const spot = await waitFor(() => {
        const s = current.querySelector<HTMLElement>("[data-testid=simpleslides-figure-spot]");
        expect(s).not.toBeNull();
        return s!;
      });
      p.getBoundingClientRect = () => ({ left: 0, width: 1000 }) as DOMRect;
      fireEvent.click(spot, { clientX: 900 });
      await screen.findByTestId("simpleslides-figure-card");
      expect(screen.getByTestId("simpleslides-present-current").getAttribute("data-page")).toBe(
        "2"
      );
      expect(screen.getByTestId("simpleslides-figure-passage").textContent).toBe(PASSAGE);
      // Enter on the card doesn't move the deck either.
      fireEvent.keyDown(screen.getByTestId("simpleslides-figure-card"), { key: "Enter" });
      fireEvent.click(screen.getByTestId("simpleslides-figure-shade"), { clientX: 900 });
      expect(screen.queryByTestId("simpleslides-figure-card")).toBeNull();
      expect(screen.getByTestId("simpleslides-present-current").getAttribute("data-page")).toBe(
        "2"
      );
      // Away from a figure, a click moves on as before.
      fireEvent.click(p, { clientX: 900 });
      expect(screen.getByTestId("simpleslides-present-current").getAttribute("data-page")).toBe(
        "3"
      );
    } finally {
      proto.requestFullscreen = real;
    }
  });

  it("no boxes (no renderer) or no figures read: no buttons, and the deck reads as before", async () => {
    api.apiSlideBoxes.mockImplementation(() => Promise.resolve({ slide: "", boxes: null }));
    await open(V2);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    await waitFor(() => expect(api.apiSlideBoxes).toHaveBeenCalled());
    expect(screen.queryByTestId("simpleslides-figure-spot")).toBeNull();
  });
});

describe("SimpleSlidesViewer: Undo (3.5.13)", () => {
  const rows = (current: number, ns: number[]) =>
    ns.map((n) => ({
      n,
      reason: "edit",
      note: null,
      createdAt: "2026-11-28T10:00:00Z",
      by: null,
      sizeBytes: 1,
      current: n === current,
    }));

  it("goes back a version, as an undo: words typed are saved first; the line says so; Undo again goes further back", async () => {
    await open(V2, 7);
    api.apiFileVersions.mockResolvedValueOnce(rows(5, [5, 4, 3]));
    api.apiRestoreFileVersion.mockResolvedValueOnce({
      version: 8,
      n: 6,
      line: "Undone: back to 4.",
    });
    api.apiReadDeck.mockResolvedValue({ version: 8, deck: V2 });
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    fireEvent.click(await screen.findByTestId("simpleslides-undo"));
    await screen.findByText("Undone: back to 4.");
    expect(api.apiEndSpell).toHaveBeenCalled();
    expect(api.apiRestoreFileVersion).toHaveBeenCalledWith("d1", 4, 7, true);
    // The undo is version 6 now: Undo again goes below 4, not back to 5.
    api.apiFileVersions.mockResolvedValueOnce(rows(6, [6, 5, 4, 3]));
    api.apiRestoreFileVersion.mockResolvedValueOnce({
      version: 9,
      n: 7,
      line: "Undone: back to 3.",
    });
    fireEvent.click(screen.getByTestId("simpleslides-undo"));
    await screen.findByText("Undone: back to 3.");
    expect(api.apiRestoreFileVersion).toHaveBeenLastCalledWith("d1", 3, 8, true);
  });

  it("with no earlier version, says so and restores nothing", async () => {
    await open(V2, 7);
    api.apiFileVersions.mockResolvedValueOnce(rows(1, [1]));
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    fireEvent.click(await screen.findByTestId("simpleslides-undo"));
    await screen.findByText(L.nothing_to_undo);
    expect(api.apiRestoreFileVersion).not.toHaveBeenCalled();
  });
});

describe("SimpleSlidesViewer: the deck renamed elsewhere while it is open (3.5.11)", () => {
  afterEach(() => useDocumentStore.setState({ docsById: {} } as never));
  const listed = (title: string) =>
    act(() =>
      useDocumentStore.setState({
        docsById: {
          d1: { id: "d1", title, format: "simpleslides", version: 3, isDirty: false },
        },
      } as never)
    );

  it("a save refused as stale because the rename landed first goes again, at the renamed version, once the deck is read again", async () => {
    listed("Pods");
    await open(V2);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    await screen.findByTestId("simpleslides-hand-editor");
    api.apiSlideWords
      .mockRejectedValueOnce({ status: 409, body: { line: "stale", message: L.stale } })
      .mockResolvedValue({ version: 9, n: null, line: "Saved", deck: null });
    const titleBox = () =>
      screen.getAllByTestId("simpleslides-run")[0]!.querySelector("input") as HTMLInputElement;
    fireEvent.change(titleBox(), { target: { value: "Market grows fast" } });
    await waitFor(() => expect(screen.getByTestId("simpleslides-save-refused")).toBeTruthy(), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(api.apiSlideWords.mock.calls[0]![1].version).toBe(7);

    // Renamed on its tab: the server drew the cover again as version 8, and the deck is read again in place.
    api.apiReadDeck.mockResolvedValue({ version: 8, deck: V2 });
    listed("Pods 2030");
    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(2), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(api.apiSlideWords.mock.calls[1]![1]).toEqual({
      slide: "s_aaaa",
      pieces: [{ k: 0, was: ["Market grows"], now: ["Market grows fast"] }],
      version: 8,
    });
    await waitFor(() => expect(screen.queryByTestId("simpleslides-save-refused")).toBeNull());
  });
});

describe("SimpleSlidesViewer: the deck polished while it is open (deck latency PR 2)", () => {
  /** The job's polish saved a new version: the body of slide s_aaaa reworded, its title as it was. */
  const POLISHED: SimpleDeck = {
    ...V2,
    slides: V2.slides.map((s) =>
      s.id === "s_aaaa" ? { ...s, html: s.html.replace("Costs fell ", "Costs fell sharply, ") } : s
    ),
  };
  const polish = () =>
    act(() =>
      useFileJobsStore.setState((s) => ({
        polished: { ...s.polished, d1: (s.polished.d1 ?? 0) + 1 },
      }))
    );
  const titleBox = () =>
    screen.getAllByTestId("simpleslides-run")[0]!.querySelector("input") as HTMLInputElement;

  it("a word typed and not yet saved survives the job turning done: the deck is read in place, the word saves at the polished version", async () => {
    await open(V2);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    await screen.findByTestId("simpleslides-hand-editor");
    const viewer = screen.getByTestId("simpleslides-viewer");
    fireEvent.change(titleBox(), { target: { value: "Market grows fast" } });

    // The polish lands before the pause: the job turns done and the open deck reads its finished slides.
    api.apiReadDeck.mockResolvedValue({ version: 8, deck: POLISHED });
    api.apiSlideWords.mockResolvedValue({ version: 9, n: null, line: "Saved", deck: null });
    polish();
    await waitFor(() =>
      expect(screen.getAllByTestId("simpleslides-run")[1]!.querySelector("input")!.value).toBe(
        "Costs fell sharply, "
      )
    );
    // Not mounted again: the same viewer, the typed word still in its box.
    expect(screen.getByTestId("simpleslides-viewer")).toBe(viewer);
    expect(titleBox().value).toBe("Market grows fast");

    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(1), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(api.apiSlideWords).toHaveBeenCalledWith("d1", {
      slide: "s_aaaa",
      pieces: [{ k: 0, was: ["Market grows"], now: ["Market grows fast"] }],
      version: 8,
    });
    expect(screen.queryByTestId("simpleslides-save-refused")).toBeNull();
  });

  it("a save refused as stale because the polish landed first goes again, at the polished version, once the deck is read again", async () => {
    await open(V2);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    await screen.findByTestId("simpleslides-hand-editor");
    api.apiSlideWords
      .mockRejectedValueOnce({ status: 409, body: { line: "stale", message: L.stale } })
      .mockResolvedValue({ version: 9, n: null, line: "Saved", deck: null });
    fireEvent.change(titleBox(), { target: { value: "Market grows fast" } });
    await waitFor(() => expect(screen.getByTestId("simpleslides-save-refused")).toBeTruthy(), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(api.apiSlideWords.mock.calls[0]![1].version).toBe(7);

    api.apiReadDeck.mockResolvedValue({ version: 8, deck: POLISHED });
    polish();
    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(2), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(api.apiSlideWords.mock.calls[1]![1]).toEqual({
      slide: "s_aaaa",
      pieces: [{ k: 0, was: ["Market grows"], now: ["Market grows fast"] }],
      version: 8,
    });
    await waitFor(() => expect(screen.queryByTestId("simpleslides-save-refused")).toBeNull());
    expect(screen.getByTestId("simpleslides-save-status").textContent).toBe(L.saved);
  });
});

describe("SimpleSlidesViewer: the polish cuts a line while words are typed (review-1379 S1-a)", () => {
  /** Slide s_aaaa as a title and three paragraphs: runs 0 (title), 1 Alpha, 2 Beta, 3 Gamma. */
  const D: SimpleDeck = {
    ...V2,
    slides: V2.slides.map((s) =>
      s.id === "s_aaaa"
        ? {
            ...s,
            html: '<section class="ss-slide"><header><h1 class="ss-title">Market grows</h1></header><main class="ss-body"><p data-part="b1">Alpha one.</p><p data-part="b2">Beta two.</p><p data-part="b3">Gamma three.</p></main></section>',
            refs: [],
            env: {
              title: "Market grows",
              html: "<p>Alpha one.</p><p>Beta two.</p><p>Gamma three.</p>",
            },
          }
        : s
    ),
  };
  /** The deck as the polish saved it: its fix round cut one paragraph of slide s_aaaa. */
  const cut = (words: string): SimpleDeck => ({
    ...D,
    slides: D.slides.map((s) =>
      s.id === "s_aaaa"
        ? { ...s, html: s.html.replace(new RegExp(`<p data-part="b\\d">${words}</p>`), "") }
        : s
    ),
  });
  const polish = () =>
    act(() =>
      useFileJobsStore.setState((s) => ({
        polished: { ...s.polished, d1: (s.polished.d1 ?? 0) + 1 },
      }))
    );
  const box = (i: number) =>
    screen.getAllByTestId("simpleslides-run")[i]!.querySelector("input") as HTMLInputElement;
  const boxes = () =>
    screen.getAllByTestId("simpleslides-run").map((r) => r.querySelector("input")!.value);
  const openSlide = async () => {
    await open(D);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    await screen.findByTestId("simpleslides-hand-editor");
    expect(boxes()).toEqual(["Market grows", "Alpha one.", "Beta two.", "Gamma three."]);
  };
  const saved = { version: 9, n: null, line: "Saved", deck: null };

  it("a line cut before the typed one: the typed words move with their line and save there, at the polished version", async () => {
    await openSlide();
    fireEvent.change(box(3), { target: { value: "Gamma three, typed." } });
    api.apiReadDeck.mockResolvedValue({ version: 8, deck: cut("Beta two.") });
    api.apiSlideWords.mockResolvedValue(saved);
    polish();
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-run")).toHaveLength(3));
    expect(boxes()).toEqual(["Market grows", "Alpha one.", "Gamma three, typed."]);

    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(1), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(api.apiSlideWords).toHaveBeenCalledWith("d1", {
      slide: "s_aaaa",
      pieces: [{ k: 2, was: ["Gamma three."], now: ["Gamma three, typed."] }],
      version: 8,
    });
    await waitFor(() =>
      expect(screen.getByTestId("simpleslides-save-status").textContent).toBe(L.saved)
    );
    expect(screen.queryByTestId("simpleslides-save-refused")).toBeNull();
  });

  it("a line cut before the typed one while its save is out: refused as stale, it goes again at its new place, never stuck on Saving", async () => {
    await openSlide();
    let reject!: (e: unknown) => void;
    api.apiSlideWords
      .mockImplementationOnce(() => new Promise((_r, j) => (reject = j)))
      .mockResolvedValue(saved);
    fireEvent.change(box(3), { target: { value: "Gamma three, typed." } });
    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(1), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(screen.getByTestId("simpleslides-save-status").textContent).toBe(L.saving);

    api.apiReadDeck.mockResolvedValue({ version: 8, deck: cut("Beta two.") });
    polish();
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-run")).toHaveLength(3));
    expect(boxes()).toEqual(["Market grows", "Alpha one.", "Gamma three, typed."]);
    // The refusal comes back after a whole pause: the re-read words wait for it, never a second save beside it.
    await act(() => new Promise((r) => setTimeout(r, SAVE_PAUSE_MS + 300)));
    expect(api.apiSlideWords).toHaveBeenCalledTimes(1);
    await act(async () => reject({ status: 409, body: { line: "stale", message: L.stale } }));

    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(2));
    expect(api.apiSlideWords.mock.calls[1]![1]).toEqual({
      slide: "s_aaaa",
      pieces: [{ k: 2, was: ["Gamma three."], now: ["Gamma three, typed."] }],
      version: 8,
    });
    await waitFor(() =>
      expect(screen.getByTestId("simpleslides-save-status").textContent).toBe(L.saved)
    );
    expect(screen.queryByTestId("simpleslides-save-refused")).toBeNull();
    await act(() => new Promise((r) => setTimeout(r, SAVE_PAUSE_MS + 300)));
    expect(api.apiSlideWords).toHaveBeenCalledTimes(2);
  }, 10_000);

  it("the typed line itself cut: its words are never dropped, they are sent after the rest, and the refusal says so", async () => {
    await openSlide();
    fireEvent.change(box(0), { target: { value: "Market grows fast" } });
    fireEvent.change(box(2), { target: { value: "Beta two, typed." } });
    api.apiReadDeck.mockResolvedValue({ version: 8, deck: cut("Beta two.") });
    api.apiSlideWords.mockResolvedValueOnce(saved).mockRejectedValueOnce({
      status: 409,
      body: { line: "words_unmatched", message: L.words_unmatched },
    });
    polish();
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-run")).toHaveLength(3));
    // No other line shows the cut line's words.
    expect(boxes()).toEqual(["Market grows fast", "Alpha one.", "Gamma three."]);

    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(2), {
      timeout: 2 * SAVE_PAUSE_MS + 3000,
    });
    // The words that can be placed first, on their own; then the cut line's, with the place and words it was typed over.
    expect(api.apiSlideWords.mock.calls[0]![1]).toEqual({
      slide: "s_aaaa",
      pieces: [{ k: 0, was: ["Market grows"], now: ["Market grows fast"] }],
      version: 8,
    });
    const cutLine = {
      slide: "s_aaaa",
      pieces: [{ k: 2, was: ["Beta two."], now: ["Beta two, typed."] }],
      // At the version the save before it left.
      version: 9,
    };
    expect(api.apiSlideWords.mock.calls[1]![1]).toEqual(cutLine);
    await waitFor(() =>
      expect(screen.getByTestId("simpleslides-save-refused").textContent).toContain(
        L.words_unmatched
      )
    );
    // The typed words are in the refusal line, to copy (review-1379-r2 N1).
    expect(screen.getByTestId("simpleslides-typed-words").textContent).toBe(
      "Your words: “Beta two, typed.” "
    );
    expect(screen.getByTestId("simpleslides-save-status").textContent).toBe("");

    // Words typed later save on their own; the refused line is not sent again on every pause.
    api.apiSlideWords.mockResolvedValueOnce(saved);
    fireEvent.change(box(1), { target: { value: "Alpha one, typed." } });
    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(3), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(api.apiSlideWords.mock.calls[2]![1].pieces).toEqual([
      { k: 1, was: ["Alpha one."], now: ["Alpha one, typed."] },
    ]);
    await act(() => new Promise((r) => setTimeout(r, SAVE_PAUSE_MS + 300)));
    expect(api.apiSlideWords).toHaveBeenCalledTimes(3);
    // Its refusal, with the typed words, stays up while they are left.
    expect(screen.getByTestId("simpleslides-typed-words").textContent).toContain(
      "“Beta two, typed.”"
    );

    // Try again sends it again, and the refusal says so again.
    api.apiSlideWords.mockRejectedValueOnce({
      status: 409,
      body: { line: "words_unmatched", message: L.words_unmatched },
    });
    fireEvent.click(screen.getByRole("button", { name: L.try_again }));
    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(4));
    expect(api.apiSlideWords.mock.calls[3]![1].pieces).toEqual(cutLine.pieces);
    await waitFor(() =>
      expect(screen.getByTestId("simpleslides-save-refused").textContent).toContain(
        L.words_unmatched
      )
    );
  }, 15_000);

  it("a line added above the typed one: the typed words move down with their line and save there", async () => {
    await openSlide();
    fireEvent.change(box(2), { target: { value: "Beta two, typed." } });
    const ADDED: SimpleDeck = {
      ...D,
      slides: D.slides.map((s) =>
        s.id === "s_aaaa"
          ? {
              ...s,
              html: s.html.replace(
                '<p data-part="b1">',
                '<p data-part="b0">Zero first.</p><p data-part="b1">'
              ),
            }
          : s
      ),
    };
    api.apiReadDeck.mockResolvedValue({ version: 8, deck: ADDED });
    api.apiSlideWords.mockResolvedValue(saved);
    polish();
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-run")).toHaveLength(5));
    expect(boxes()).toEqual([
      "Market grows",
      "Zero first.",
      "Alpha one.",
      "Beta two, typed.",
      "Gamma three.",
    ]);

    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(1), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(api.apiSlideWords).toHaveBeenCalledWith("d1", {
      slide: "s_aaaa",
      pieces: [{ k: 3, was: ["Beta two."], now: ["Beta two, typed."] }],
      version: 8,
    });
  });

  it("a line cut after the typed one: the typed words stay in their own box and save at their own place", async () => {
    await openSlide();
    fireEvent.change(box(2), { target: { value: "Beta two, typed." } });
    api.apiReadDeck.mockResolvedValue({ version: 8, deck: cut("Gamma three.") });
    api.apiSlideWords.mockResolvedValue(saved);
    polish();
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-run")).toHaveLength(3));
    expect(boxes()).toEqual(["Market grows", "Alpha one.", "Beta two, typed."]);

    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(1), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(api.apiSlideWords).toHaveBeenCalledWith("d1", {
      slide: "s_aaaa",
      pieces: [{ k: 2, was: ["Beta two."], now: ["Beta two, typed."] }],
      version: 8,
    });
    await waitFor(() =>
      expect(screen.getByTestId("simpleslides-save-status").textContent).toBe(L.saved)
    );
  });
});

/**
 * review-1379-r2: a flush or leaving the slide never sends saved words again (the server would type them in twice:
 * "Market grows fast fast"), a re-save never loops, two saves never go at one version, and a cut line is never matched
 * to a longer line that holds its words. Every mocked server stops after a few saves, so a loop fails here rather than
 * running out of memory.
 */
describe("SimpleSlidesViewer: typed words are saved once (review-1379-r2)", () => {
  const para = (ws: string[]) => ws.map((w, i) => `<p data-part="b${i + 1}">${w}</p>`).join("");
  const deckOf = (ws: string[]): SimpleDeck => ({
    ...V2,
    slides: V2.slides.map((s) =>
      s.id === "s_aaaa"
        ? {
            ...s,
            html: `<section class="ss-slide"><header><h1 class="ss-title">Market grows</h1></header><main class="ss-body">${para(ws)}</main></section>`,
            refs: [],
            env: { title: "Market grows", html: ws.map((w) => `<p>${w}</p>`).join("") },
          }
        : s
    ),
  });
  const ABG = deckOf(["Alpha one.", "Beta two.", "Gamma three."]);
  const polish = () =>
    act(() =>
      useFileJobsStore.setState((s) => ({
        polished: { ...s.polished, d1: (s.polished.d1 ?? 0) + 1 },
      }))
    );
  const box = (i: number) =>
    screen.getAllByTestId("simpleslides-run")[i]!.querySelector("input") as HTMLInputElement;
  const boxes = () =>
    screen.getAllByTestId("simpleslides-run").map((r) => r.querySelector("input")!.value);
  const openSlide = async (d: SimpleDeck) => {
    await open(d);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    await screen.findByTestId("simpleslides-hand-editor");
  };
  const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
  const sent = () =>
    api.apiSlideWords.mock.calls.map((c) => c[1] as { version: number; pieces: { k: number }[] });
  const unmatched = { status: 409, body: { line: "words_unmatched", message: L.words_unmatched } };
  const stale = { status: 409, body: { line: "stale", message: L.stale } };
  /** The most saves a case may send before the mocked server stops answering them. */
  const CAP = 6;
  /**
   * A server that takes saves of run 0 at any version (as hand.ts did before the fix: "Market grows" read as inside
   * "Market grows fast"), refuses the cut line, and refuses everything after CAP saves.
   */
  /** A save answered as `ok` says, until CAP saves have gone: then refused, so a loop ends the case. */
  const capped = (ok: () => Promise<unknown>) => (): Promise<unknown> =>
    api.apiSlideWords.mock.calls.length > CAP ? Promise.reject(unmatched) : ok();
  const server = () => {
    let v = 8;
    return (_d: string, body: { pieces: { k: number }[] }) =>
      api.apiSlideWords.mock.calls.length > CAP
        ? Promise.reject({ status: 409, body: { line: "words_unmatched", message: "CAP" } })
        : body.pieces[0]!.k === 2
          ? Promise.reject(unmatched)
          : Promise.resolve({ version: ++v, n: null, line: "Saved", deck: null });
  };
  /** Words typed into the title and into Beta; the polish then cuts Beta. */
  const titleAndCutLine = async () => {
    await openSlide(ABG);
    fireEvent.change(box(0), { target: { value: "Market grows fast" } });
    fireEvent.change(box(2), { target: { value: "Beta two, typed." } });
    api.apiReadDeck.mockResolvedValue({
      version: 8,
      deck: deckOf(["Alpha one.", "Gamma three."]),
    });
    polish();
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-run")).toHaveLength(3));
  };

  it("B1: a flush (Present) with a cut line's words sends the title's words once, then the cut line", async () => {
    api.apiSlideWords.mockImplementation(server());
    await titleAndCutLine();
    fireEvent.click(screen.getByTestId("simpleslides-present-open"));
    await sleep(300);
    expect(sent().map((b) => b.pieces[0]!.k)).toEqual([0, 2]);
  });

  it("B2: leaving the slide while the title's save is out sends the rest once, never in a loop", async () => {
    let resolve!: (x: unknown) => void;
    api.apiSlideWords
      .mockImplementationOnce(() => new Promise((r) => (resolve = r)))
      .mockImplementation(server());
    await titleAndCutLine();
    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(1), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    // The editor unmounts: its flush waits on the save that is out.
    cleanup();
    resolve({ version: 9, n: null, line: "Saved", deck: null });
    await new Promise((r) => setTimeout(r, 300));
    expect(sent().map((b) => b.pieces[0]!.k)).toEqual([0, 2]);
    await new Promise((r) => setTimeout(r, SAVE_PAUSE_MS + 300));
    expect(api.apiSlideWords).toHaveBeenCalledTimes(2);
  });

  it("P1 (staging too): leaving the slide while its save is out does not send the same words again", async () => {
    let resolve!: (x: unknown) => void;
    api.apiSlideWords
      .mockImplementationOnce(() => new Promise((r) => (resolve = r)))
      .mockImplementation(
        capped(() => Promise.resolve({ version: 9, n: null, line: "Saved", deck: null }))
      );
    await openSlide(ABG);
    fireEvent.change(box(0), { target: { value: "Market grows fast" } });
    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(1), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    cleanup();
    resolve({ version: 8, n: null, line: "Saved", deck: null });
    await new Promise((r) => setTimeout(r, SAVE_PAUSE_MS + 300));
    expect(api.apiSlideWords).toHaveBeenCalledTimes(1);
  });

  it("S1: typed again while a save is out, the polish lands, the save comes back stale: one save at the new version, no false refusal", async () => {
    let reject!: (e: unknown) => void;
    let v = 8;
    api.apiSlideWords
      .mockImplementationOnce(() => new Promise((_r, j) => (reject = j)))
      .mockImplementation((_d: string, body: { version: number }) =>
        api.apiSlideWords.mock.calls.length > CAP
          ? Promise.reject(unmatched)
          : body.version === v
            ? Promise.resolve({ version: ++v, n: null, line: "Saved", deck: null })
            : Promise.reject(stale)
      );
    await openSlide(ABG);
    fireEvent.change(box(3), { target: { value: "Gamma three, typed." } });
    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(1), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    // Its pause's save waits on the one out.
    fireEvent.change(box(3), { target: { value: "Gamma three, typed more." } });
    api.apiReadDeck.mockResolvedValue({
      version: 8,
      deck: deckOf(["Alpha one.", "Gamma three."]),
    });
    polish();
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-run")).toHaveLength(3));
    await sleep(SAVE_PAUSE_MS + 300);
    await act(async () => reject(stale));
    await sleep(2 * SAVE_PAUSE_MS + 500);
    expect(sent().filter((b) => b.version === 8)).toHaveLength(1);
    expect(sent()).toHaveLength(2);
    expect(screen.queryByTestId("simpleslides-save-refused")).toBeNull();
    expect(screen.getByTestId("simpleslides-save-status").textContent).toBe(L.saved);
  }, 15_000);

  it("N2: on the slide, a line added above the open one closes its box; the typed words save on their own line", async () => {
    const font = {
      size: 24,
      lineHeight: 28,
      align: "left",
      color: "rgb(0, 0, 0)",
      bg: null,
      family: "Arial",
      weight: 400,
      italic: false,
      letterSpacing: 0,
      transform: "none",
    };
    // The boxes measured on the slide as first drawn; the polished page is not measured yet (the old boxes stay).
    const slide = ABG.slides.find((x) => x.id === "s_aaaa")!;
    api.apiSlideBoxes.mockImplementation((_d: string, id: string) =>
      Promise.resolve({
        slide: id,
        boxes:
          id === "s_aaaa"
            ? {
                runs: wordRuns(slide.html).map((r, n) => {
                  const rect = { x: 64, y: 80 + 40 * n, w: 300, h: 28 };
                  return {
                    ...r,
                    box: rect,
                    lines: [rect],
                    segLines: r.segs.map(() => [rect]),
                    font,
                  };
                }),
                figs: [],
                charts: [],
              }
            : null,
      })
    );
    api.apiSlideWords.mockImplementation(
      capped(() => Promise.resolve({ version: 9, n: null, line: "Saved", deck: null }))
    );
    await open(ABG);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    await screen.findByTestId("simpleslides-overlay");
    const target = await waitFor(() => {
      const t = document.querySelector<HTMLElement>('[data-target-run="2"]');
      expect(t).not.toBeNull();
      return t!;
    });
    fireEvent.click(target);
    const editor = await screen.findByTestId("simpleslides-run-editor");
    const seg = editor.querySelector<HTMLTextAreaElement>("[data-seg]")!;
    expect(seg.value).toBe("Beta two.");
    fireEvent.change(seg, { target: { value: "Beta two, typed." } });

    api.apiReadDeck.mockResolvedValue({
      version: 8,
      deck: deckOf(["Zero first.", "Alpha one.", "Beta two.", "Gamma three."]),
    });
    polish();
    // Run 2 is now Alpha's line: the box over it would type on Alpha, and Esc would put "Beta two." into it.
    await waitFor(() => expect(screen.queryByTestId("simpleslides-run-editor")).toBeNull());
    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(1), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(sent()[0]).toEqual({
      slide: "s_aaaa",
      pieces: [{ k: 3, was: ["Beta two."], now: ["Beta two, typed."] }],
      version: 8,
    });
    await sleep(SAVE_PAUSE_MS + 300);
    expect(api.apiSlideWords).toHaveBeenCalledTimes(1);
    api.apiSlideBoxes.mockImplementation(() => Promise.resolve({ slide: "", boxes: null }));
  });

  it("N2: on the slide, a polish that leaves the open line in its place keeps its box open", async () => {
    const font = {
      size: 24,
      lineHeight: 28,
      align: "left",
      color: "rgb(0, 0, 0)",
      bg: null,
      family: "Arial",
      weight: 400,
      italic: false,
      letterSpacing: 0,
      transform: "none",
    };
    const slide = ABG.slides.find((x) => x.id === "s_aaaa")!;
    api.apiSlideBoxes.mockImplementation((_d: string, id: string) =>
      Promise.resolve({
        slide: id,
        boxes:
          id === "s_aaaa"
            ? {
                runs: wordRuns(slide.html).map((r, n) => {
                  const rect = { x: 64, y: 80 + 40 * n, w: 300, h: 28 };
                  return {
                    ...r,
                    box: rect,
                    lines: [rect],
                    segLines: r.segs.map(() => [rect]),
                    font,
                  };
                }),
                figs: [],
                charts: [],
              }
            : null,
      })
    );
    api.apiSlideWords.mockImplementation(
      capped(() => Promise.resolve({ version: 9, n: null, line: "Saved", deck: null }))
    );
    await open(ABG);
    fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
    await screen.findByTestId("simpleslides-overlay");
    fireEvent.click(
      await waitFor(() => document.querySelector<HTMLElement>('[data-target-run="1"]')!)
    );
    const seg = (
      await screen.findByTestId("simpleslides-run-editor")
    ).querySelector<HTMLTextAreaElement>("[data-seg]")!;
    fireEvent.change(seg, { target: { value: "Alpha one, typed." } });
    // The polish changes a line after it: Alpha keeps its place.
    api.apiReadDeck.mockResolvedValue({
      version: 8,
      deck: deckOf(["Alpha one.", "Beta two.", "Gamma three, polished."]),
    });
    polish();
    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(1), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(screen.getByTestId("simpleslides-run-editor")).toBeTruthy();
    expect(sent()[0]!.pieces).toEqual([{ k: 1, was: ["Alpha one."], now: ["Alpha one, typed."] }]);
    api.apiSlideBoxes.mockImplementation(() => Promise.resolve({ slide: "", boxes: null }));
  });

  it("a cut line typed empty: its refusal stays up after other words save, with no words to show", async () => {
    api.apiSlideWords.mockImplementation(server());
    await openSlide(ABG);
    fireEvent.change(box(2), { target: { value: "" } });
    api.apiReadDeck.mockResolvedValue({
      version: 8,
      deck: deckOf(["Alpha one.", "Gamma three."]),
    });
    polish();
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-run")).toHaveLength(3));
    await waitFor(() => expect(screen.getByTestId("simpleslides-save-refused")).toBeTruthy(), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(sent().map((b) => b.pieces[0]!.k)).toEqual([2]);
    fireEvent.change(box(0), { target: { value: "Market grows fast" } });
    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(2), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    await sleep(300);
    expect(screen.getByTestId("simpleslides-save-refused").textContent).toContain(
      L.words_unmatched
    );
    expect(screen.queryByTestId("simpleslides-typed-words")).toBeNull();
  });

  it("S2: a cut line whose words are inside another line's is refused, never typed over that line", async () => {
    api.apiSlideWords.mockImplementation(capped(() => Promise.reject(unmatched)));
    await openSlide(deckOf(["Beta", "Beta two", "Gamma three"]));
    fireEvent.change(box(1), { target: { value: "Beta typed" } });
    api.apiReadDeck.mockResolvedValue({ version: 8, deck: deckOf(["Beta two", "Gamma three"]) });
    polish();
    await waitFor(() => expect(screen.getAllByTestId("simpleslides-run")).toHaveLength(3));
    expect(boxes()).toEqual(["Market grows", "Beta two", "Gamma three"]);
    // It is sent where it was typed, with the words it was typed over, refused, and its words shown to copy.
    await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(1), {
      timeout: SAVE_PAUSE_MS + 2000,
    });
    expect(sent()[0]!.pieces).toEqual([{ k: 1, was: ["Beta"], now: ["Beta typed"] }]);
    await waitFor(() =>
      expect(screen.getByTestId("simpleslides-typed-words").textContent).toContain("“Beta typed”")
    );
  });
});

/**
 * review-1379-r3 S1: words typed on a line while its save is out, then the slide left (or a flush): the next save goes
 * over the words the first save drew, read from its reply at once, not over the words drawn before it. Sent over the
 * old words, the server refuses them; after leaving no one sees the refusal, and the words are lost.
 */
describe("SimpleSlidesViewer: typed on during a save, then left (review-1379-r3 S1)", () => {
  const para = (ws: string[]) => ws.map((w, i) => `<p data-part="b${i + 1}">${w}</p>`).join("");
  const deckOf = (title: string): SimpleDeck => {
    const ws = ["Alpha one.", "Beta two.", "Gamma three."];
    return {
      ...V2,
      slides: V2.slides.map((s) =>
        s.id === "s_aaaa"
          ? {
              ...s,
              html: `<section class="ss-slide"><header><h1 class="ss-title">${title}</h1></header><main class="ss-body">${para(ws)}</main></section>`,
              refs: [],
              env: { title, html: ws.map((w) => `<p>${w}</p>`).join("") },
            }
          : s
      ),
    };
  };
  const box = (i: number) =>
    screen.getAllByTestId("simpleslides-run")[i]!.querySelector("input") as HTMLInputElement;
  const sent = () =>
    api.apiSlideWords.mock.calls.map(
      (c) => c[1] as { version: number; pieces: { k: number; was: string[]; now: string[] }[] }
    );

  for (const how of ["leave", "present"] as const)
    it(`${how}: the second save goes over the words the first one saved`, async () => {
      let answer!: (x: unknown) => void;
      api.apiSlideWords
        .mockImplementationOnce(() => new Promise((r) => (answer = r)))
        .mockImplementation(() =>
          // Capped, so a loop fails the case rather than running on.
          api.apiSlideWords.mock.calls.length > 6
            ? Promise.reject({ status: 409, body: { line: "words_unmatched", message: "CAP" } })
            : Promise.resolve({
                version: 9,
                n: null,
                line: "Saved",
                deck: deckOf("Market grows fast now"),
              })
        );
      await open(deckOf("Market grows"));
      fireEvent.click(screen.getAllByTestId("simpleslides-thumb")[1]!);
      await screen.findByTestId("simpleslides-hand-editor");
      fireEvent.change(box(0), { target: { value: "Market grows fast" } });
      await waitFor(() => expect(api.apiSlideWords).toHaveBeenCalledTimes(1), {
        timeout: SAVE_PAUSE_MS + 2000,
      });
      fireEvent.change(box(0), { target: { value: "Market grows fast now" } });
      if (how === "leave") cleanup();
      else fireEvent.click(screen.getByTestId("simpleslides-present-open"));
      await act(async () =>
        answer({ version: 8, n: null, line: "Saved", deck: deckOf("Market grows fast") })
      );
      await act(() => new Promise((r) => setTimeout(r, SAVE_PAUSE_MS + 500)));
      expect(sent()[0]!.pieces[0]).toEqual({
        k: 0,
        was: ["Market grows"],
        now: ["Market grows fast"],
      });
      expect(sent()[1]).toMatchObject({
        version: 8,
        pieces: [{ k: 0, was: ["Market grows fast"], now: ["Market grows fast now"] }],
      });
      expect(sent().length).toBeLessThanOrEqual(2);
    }, 15_000);
});
