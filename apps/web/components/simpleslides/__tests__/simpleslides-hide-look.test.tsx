// @vitest-environment jsdom

/**
 * simpleslides (3.5.12, 23 Nov graded walk): hide a slide, and switch the deck's look.
 *   - The slide menu hides and shows a slide by id at the version read; a hidden slide stays in the strip and on the
 *     stage, dimmed and marked; Present skips it (from a hidden slide it starts at the next one shown).
 *   - Look, beside Done in Edit, lists the looks the API gives with the deck's ticked; another one switches the look at
 *     the version read; the deck's own does nothing. Not offered outside Edit.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SLIDES_CHANGE_LINES_DEFAULT, type SimpleDeck } from "@simplesurface/shared";

const api = vi.hoisted(() => ({
  apiReadDeck: vi.fn(),
  apiSlidesOp: vi.fn(),
  apiSlideWords: vi.fn(),
  apiEndSpell: vi.fn(),
  apiFileVersions: vi.fn(),
  apiRestoreFileVersion: vi.fn(),
  apiVersionDeck: vi.fn(),
  apiDownloadDeck: vi.fn(),
  apiSlideLooks: vi.fn(),
  apiSlideBoxes: vi.fn(
    (_d: string, _s: string): Promise<unknown> => Promise.resolve({ slide: "", boxes: null })
  ),
}));
vi.mock("@/lib/api-simpleslides", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-simpleslides")>()),
  ...api,
}));
const wsLooks = vi.hoisted(() => ({
  apiWorkspaceLooks: vi.fn(
    (_ws: string): Promise<{ looks: unknown[] }> => Promise.reject(new Error("offline"))
  ),
}));
vi.mock("@/lib/api-workspace-looks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-workspace-looks")>()),
  ...wsLooks,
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

import { MENU_LOOKS, SimpleSlidesViewer, menuLooks } from "../simpleslides-viewer";
import { useReadLooksStore } from "@/lib/read-looks-store";

const L = SLIDES_CHANGE_LINES_DEFAULT;

const page = (id: string, words: string, hidden = false) => ({
  id,
  html: `<section class="ss-slide"><header><h1 class="ss-title">${words}</h1></header><main class="ss-body"><p data-part="b1">Costs fell <span class="fig" data-fig="A1:n2">12%</span> a year.</p></main></section>`,
  refs: ["A1:n2"],
  charts: [],
  env: { title: words, html: "<p>Costs fell {A1:n2} a year.</p>" },
  row: { title: words, settled: words, sources: ["A1"] },
  ...(hidden ? { hidden: true as const } : {}),
});

const deckOf = (hideB = false): SimpleDeck => ({
  kind: "simpleslides",
  v: 2,
  theme: "classic",
  title: "Pods",
  css: ".ss-slide{color:#123456}",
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
    page("s_bbbb", "Prices fall", hideB),
    page("s_cccc", "What to do"),
  ],
});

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
  api.apiSlideLooks.mockResolvedValue([
    { id: "classic", name: "Classic" },
    { id: "contrast", name: "Contrast" },
  ]);
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("SimpleSlidesViewer: hide a slide", () => {
  it("the slide menu hides a slide by id at the version read; it stays in the strip, dimmed and marked", async () => {
    await open(deckOf(), 7);
    // Editing is on by default (no Edit button since #1229).
    api.apiSlidesOp.mockResolvedValue({
      version: 8,
      n: 3,
      line: "Slide 3 hidden. Present, downloads and share links skip it.",
      deck: deckOf(true),
    });
    const menus = await screen.findAllByTestId("simpleslides-slide-menu");
    fireEvent.click(menus[1]!);
    fireEvent.click(screen.getByText(L.hide));
    await waitFor(() =>
      expect(api.apiSlidesOp).toHaveBeenCalledWith("d1", {
        op: "hide",
        slide: "s_bbbb",
        hidden: true,
        version: 7,
      })
    );
    expect(
      await screen.findByText("Slide 3 hidden. Present, downloads and share links skip it.")
    ).toBeTruthy();
    // Still in the strip, marked; the stage lands on it, dimmed, with its mark.
    const rows = screen.getAllByTestId("simpleslides-thumb-row");
    expect(rows).toHaveLength(4);
    expect(rows[2]!.getAttribute("data-hidden")).toBe("true");
    expect(rows[1]!.getAttribute("data-hidden")).toBeNull();
    expect(screen.getAllByTestId("simpleslides-thumb")[2]!.getAttribute("aria-label")).toBe(
      `Slide 3. ${L.hidden_mark}`
    );
    expect(screen.getByTestId("simpleslides-current").getAttribute("data-hidden")).toBe("true");
    expect(screen.getByTestId("simpleslides-hidden-mark").textContent).toBe(L.hidden_mark);
  });

  it("a hidden slide's menu shows it again", async () => {
    await open(deckOf(true), 9);
    // Editing is on by default (no Edit button since #1229).
    api.apiSlidesOp.mockResolvedValue({
      version: 10,
      n: 4,
      line: "Slide 3 shown again.",
      deck: deckOf(false),
    });
    fireEvent.click((await screen.findAllByTestId("simpleslides-slide-menu"))[1]!);
    expect(screen.queryByText(L.hide)).toBeNull();
    fireEvent.click(screen.getByText(L.unhide));
    await waitFor(() =>
      expect(api.apiSlidesOp).toHaveBeenCalledWith("d1", {
        op: "hide",
        slide: "s_bbbb",
        hidden: false,
        version: 9,
      })
    );
    await waitFor(() =>
      expect(
        screen.getAllByTestId("simpleslides-thumb-row").some((r) => r.getAttribute("data-hidden"))
      ).toBe(false)
    );
  });

  it("Present skips a hidden slide; started from it, it begins at the next one shown and ends there", async () => {
    const proto = HTMLElement.prototype as Omit<HTMLElement, "requestFullscreen"> & {
      requestFullscreen?: () => Promise<void>;
    };
    const real = proto.requestFullscreen;
    proto.requestFullscreen = vi.fn(() => Promise.reject(new Error("denied")));
    try {
      const viewer = await open(deckOf(true));
      fireEvent.keyDown(viewer, { key: "ArrowRight" });
      fireEvent.keyDown(viewer, { key: "ArrowRight" });
      expect(screen.getByTestId("simpleslides-current").getAttribute("data-page")).toBe("3");
      fireEvent.click(screen.getByTestId("simpleslides-present-open"));
      const p = await screen.findByTestId("simpleslides-present");
      expect(screen.getByTestId("simpleslides-present-counter").textContent).toBe("3 / 3");
      fireEvent.keyDown(p, { key: "ArrowLeft" });
      expect(screen.getByTestId("simpleslides-present-counter").textContent).toBe("2 / 3");
      // The page before the one shown is slide 2: slide 3 (hidden) was skipped.
      expect(
        p
          .querySelector('[data-testid="simpleslides-present-current"] iframe')
          ?.getAttribute("title")
      ).toBe("Slide 2");
      fireEvent.keyDown(p, { key: "ArrowRight" });
      fireEvent.click(screen.getByRole("button", { name: L.end_presenting }));
      await waitFor(() => expect(screen.queryByTestId("simpleslides-present")).toBeNull());
      // Back on slide 4 of the deck (the one Present ended on).
      expect(screen.getByTestId("simpleslides-current").getAttribute("data-page")).toBe("4");
    } finally {
      proto.requestFullscreen = real;
    }
  });
});

describe("SimpleSlidesViewer: the deck's look", () => {
  it("Look lists the looks with the deck's ticked; another switches the look at the version read", async () => {
    await open(deckOf(), 7);
    // Editing is on by default (no Edit button since #1229), so Look shows as soon as the looks are read (the old
    // "no Look before Edit" check raced the looks' read and failed about three runs in four).
    fireEvent.click(await screen.findByTestId("simpleslides-look-toggle"));
    const items = screen.getAllByTestId("simpleslides-look-item");
    expect(items.map((i) => [i.textContent, i.getAttribute("aria-checked")])).toEqual([
      ["Classic", "true"],
      ["Contrast", "false"],
    ]);
    // The deck's own look does nothing.
    fireEvent.click(items[0]!);
    expect(api.apiSlidesOp).not.toHaveBeenCalled();
    expect(screen.queryByTestId("simpleslides-look-menu")).toBeNull();

    api.apiSlidesOp.mockResolvedValue({
      version: 8,
      n: 3,
      line: "Style changed to Contrast. Words and figures are unchanged.",
      deck: { ...deckOf(), theme: "contrast" },
    });
    fireEvent.click(screen.getByTestId("simpleslides-look-toggle"));
    fireEvent.click(screen.getAllByTestId("simpleslides-look-item")[1]!);
    await waitFor(() =>
      expect(api.apiSlidesOp).toHaveBeenCalledWith("d1", {
        op: "look",
        look: "contrast",
        version: 7,
      })
    );
    expect(
      await screen.findByText("Style changed to Contrast. Words and figures are unchanged.")
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId("simpleslides-look-toggle"));
    expect(
      screen.getAllByTestId("simpleslides-look-item").map((i) => i.getAttribute("aria-checked"))
    ).toEqual(["false", "true"]);
  });

  it("no looks listed (the API can't be read): no Look button", async () => {
    api.apiSlideLooks.mockResolvedValue([]);
    await open(deckOf());
    // Editing is on by default (no Edit button since #1229).
    await screen.findAllByTestId("simpleslides-slide-menu");
    expect(screen.queryByTestId("simpleslides-look-toggle")).toBeNull();
  });
});

describe("SimpleSlidesViewer: the Look menu with the looks engine (S5)", () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, k) => ({
      id: k === 0 ? "classic" : `look${k}`,
      name: k === 0 ? "Classic" : `Look ${k}`,
      when: `When ${k}`,
      tags: k % 2 ? ["bold"] : ["calm"],
      swatches: ["#112233", "#445566"],
    }));

  it("with 2 looks: both listed with their swatches, and no More styles…", async () => {
    api.apiSlideLooks.mockResolvedValue(many(2));
    await open(deckOf(), 7);
    fireEvent.click(await screen.findByTestId("simpleslides-look-toggle"));
    const items = screen.getAllByTestId("simpleslides-look-item");
    expect(items.map((i) => i.textContent)).toEqual(["Classic", "Look 1"]);
    expect(items[0]!.querySelector("[data-testid=look-swatches]")).toBeTruthy();
    expect(screen.queryByTestId("simpleslides-look-more")).toBeNull();
  });

  it("Looks S7: the workspace's own looks are listed after the default; Use my template… opens the gallery with it", async () => {
    api.apiSlideLooks.mockResolvedValue(many(2));
    wsLooks.apiWorkspaceLooks.mockResolvedValueOnce({
      looks: [
        {
          id: "ws-00000000-0000-4000-8000-000000000001",
          name: "Acme Brand",
          when: "",
          tags: ["your-template"],
          swatches: ["#112233"],
        },
      ],
    });
    await open(deckOf(), 7);
    fireEvent.click(await screen.findByTestId("simpleslides-look-toggle"));
    const items = screen.getAllByTestId("simpleslides-look-item");
    expect(items.map((i) => i.textContent)).toEqual(["Classic", "Acme Brand", "Look 1"]);
    fireEvent.click(screen.getByTestId("simpleslides-look-template"));
    await screen.findByTestId("simpleslides-look-gallery");
    expect(screen.getByTestId("use-my-template")).toBeTruthy();
  });

  // 27 Nov rewalk: a template read and taken in another deck's gallery was missing here until a reload.
  it("Looks S7: a look read from the workspace's template in another picker is in the Look menu without a reload", async () => {
    api.apiSlideLooks.mockResolvedValue(many(2));
    await open(deckOf(), 7);
    fireEvent.click(await screen.findByTestId("simpleslides-look-toggle"));
    expect(screen.getAllByTestId("simpleslides-look-item").map((i) => i.textContent)).toEqual([
      "Classic",
      "Look 1",
    ]);
    fireEvent.click(screen.getByTestId("simpleslides-look-toggle"));
    const plum = {
      id: "ws-00000000-0000-4000-8000-000000000005",
      name: "Plum Street",
      when: "",
      tags: ["your-template"],
      swatches: ["#5b2a86"],
    };
    act(() => useReadLooksStore.getState().noteRead("ws-1", plum));
    // Another workspace's look read meanwhile is not listed here.
    act(() =>
      useReadLooksStore
        .getState()
        .noteRead("ws-2", { ...plum, id: "ws-00000000-0000-4000-8000-000000000006" })
    );
    fireEvent.click(screen.getByTestId("simpleslides-look-toggle"));
    expect(screen.getAllByTestId("simpleslides-look-item").map((i) => i.textContent)).toEqual([
      "Classic",
      "Plum Street",
      "Look 1",
    ]);
    useReadLooksStore.setState({ byWorkspace: {} });
  });

  it("with 30 looks: six in the menu, the deck's own among them; More styles… opens the gallery, whose pick is the same look change", async () => {
    api.apiSlideLooks.mockResolvedValue(many(30));
    await open({ ...deckOf(), theme: "look20" }, 7);
    fireEvent.click(await screen.findByTestId("simpleslides-look-toggle"));
    const items = screen.getAllByTestId("simpleslides-look-item");
    expect(items).toHaveLength(MENU_LOOKS);
    expect(items.at(-1)!.textContent).toBe("Look 20");
    expect(items.at(-1)!.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByTestId("simpleslides-look-more"));
    expect(screen.queryByTestId("simpleslides-look-menu")).toBeNull();
    await screen.findByTestId("simpleslides-look-gallery");
    expect(screen.getAllByTestId("simpleslides-look-gallery-item")).toHaveLength(24);
    fireEvent.change(screen.getByTestId("simpleslides-look-gallery-search"), {
      target: { value: "look 27" },
    });
    api.apiSlidesOp.mockResolvedValue({
      version: 8,
      n: 3,
      line: "Style changed to Look 27. Words and figures are unchanged.",
      deck: { ...deckOf(), theme: "look27" },
    });
    fireEvent.click(screen.getByTestId("simpleslides-look-gallery-item"));
    await waitFor(() =>
      expect(api.apiSlidesOp).toHaveBeenCalledWith("d1", { op: "look", look: "look27", version: 7 })
    );
    expect(
      await screen.findByText("Style changed to Look 27. Words and figures are unchanged.")
    ).toBeTruthy();
  });

  it("menuLooks: all up to six; past that the first six, the deck's own kept in the last place", () => {
    const l = many(10);
    expect(menuLooks(l.slice(0, 4), "classic")).toHaveLength(4);
    expect(menuLooks(l, "look2").map((x) => x.id)).toEqual(l.slice(0, 6).map((x) => x.id));
    expect(menuLooks(l, "look9").map((x) => x.id)).toEqual([
      ...l.slice(0, 5).map((x) => x.id),
      "look9",
    ]);
  });

  it("a deck made before editing (v1): Look shows disabled, with the reason", async () => {
    api.apiSlideLooks.mockResolvedValue(many(3));
    await open({ ...deckOf(), v: 1 } as SimpleDeck, 7);
    const toggle = await screen.findByTestId("simpleslides-look-toggle");
    expect((toggle as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("simpleslides-look-v1").getAttribute("title")).toBe(L.look_v1);
  });
});
