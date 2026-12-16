// @vitest-environment jsdom

/**
 * Looks (S5): the look gallery, the one picker for every surface. Search, tag chips, Moe's pick pinned first, the
 * current look marked, the keyboard, and a long list shown a page at a time.
 */
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { apiFetch, registerClerkTokenGetter } from "@/lib/api";
import { useReadLooksStore, withReadLooks } from "@/lib/read-looks-store";
import { LOOK_PAGE, LookGallery } from "../look-gallery";
import { YOUR_TEMPLATE_TAG, type LookSummary } from "@/lib/looks";
import type * as SimplesurfaceUi from "@simplesurface/ui";

const toastMock = vi.hoisted(() => vi.fn());
vi.mock("@simplesurface/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof SimplesurfaceUi>()),
  toast: toastMock,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  apiFetch: vi.fn(() => Promise.reject(new Error("offline"))),
}));

const look = (id: string, over: Partial<LookSummary> = {}): LookSummary => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  when: `When to use ${id}`,
  tags: [],
  swatches: ["#112233", "#ddeeff"],
  ...over,
});
const LOOKS = [
  look("classic", { tags: ["calm"] }),
  look("ledger", { tags: ["finance"], when: "Numbers first" }),
  look("monsoon", { tags: ["bold"] }),
  look("graphite", { tags: ["calm", "finance"], draft: true }),
];

const ids = () => screen.getAllByTestId("look-gallery-item").map((b) => b.dataset.look);

afterEach(() => {
  cleanup();
  // The looks read in a test stay out of the next (the list is the session's).
  useReadLooksStore.setState({ byWorkspace: {} });
});

describe("LookGallery", () => {
  it("shows each look with its swatches, name and when line; Moe's pick first, the current one marked", () => {
    render(
      <LookGallery
        open
        onOpenChange={vi.fn()}
        looks={LOOKS}
        current="ledger"
        suggested="monsoon"
        onPick={vi.fn()}
      />
    );
    expect(ids()).toEqual(["monsoon", "ledger", "classic", "graphite"]);
    const [moe, current] = screen.getAllByTestId("look-gallery-item");
    expect(within(moe!).getByTestId("look-gallery-moe")).toBeTruthy();
    expect(current!.getAttribute("aria-checked")).toBe("true");
    expect(within(current!).getByTestId("look-gallery-current")).toBeTruthy();
    expect(current!.textContent).toContain("Numbers first");
    expect(within(current!).getByTestId("look-swatches").children).toHaveLength(2);
    expect(screen.getAllByTestId("look-gallery-item")[3]!.textContent).toContain("Draft");
  });

  it("27 Nov rewalk: a card keeps its column; a long name clamps to two lines with its whole name on hover; a long when line wraps", () => {
    const name = "08_Industry_Deep_Dive_Template_Final_v3_with_master_logo_and_dark_cover";
    const when =
      "Built_from_08_Industry_Deep_Dive.pptx_light_content_slides_dark_cover_Georgia_and_Calibri";
    render(
      <LookGallery
        open
        onOpenChange={vi.fn()}
        looks={[look("classic"), look("ws-t08", { name, when, tags: [YOUR_TEMPLATE_TAG] })]}
        current="ws-t08"
        onPick={vi.fn()}
      />
    );
    const card = screen
      .getAllByTestId("look-gallery-item")
      .find((b) => b.dataset.look === "ws-t08")!;
    // Under "Your templates", in its three-column grid.
    expect(screen.getAllByTestId("look-gallery-group-heading")[0]!.textContent).toBe(
      "Your templates"
    );
    // A grid item may shrink below its content (min-w-0), and its one column too: it never draws over the next card.
    expect(card.className).toMatch(/(^|\s)min-w-0(\s|$)/);
    expect(card.className).toContain("grid-cols-[minmax(0,1fr)]");
    const shown = within(card).getByTestId("look-gallery-name");
    expect(shown.textContent).toBe(name);
    expect(shown.getAttribute("title")).toBe(name);
    expect(shown.className).toContain("line-clamp-2");
    expect(shown.className).not.toContain("truncate");
    expect(shown.className).toContain("[overflow-wrap:anywhere]");
    const line = within(card).getByTestId("look-gallery-when");
    expect(line.textContent).toBe(when);
    expect(line.className).toContain("[overflow-wrap:anywhere]");
    expect(line.className).toContain("min-w-0");
  });

  it("search filters as typed; a tag chip narrows; nothing matching says so", () => {
    render(<LookGallery open onOpenChange={vi.fn()} looks={LOOKS} onPick={vi.fn()} />);
    fireEvent.change(screen.getByTestId("look-gallery-search"), { target: { value: "numbers" } });
    expect(ids()).toEqual(["ledger"]);
    fireEvent.change(screen.getByTestId("look-gallery-search"), { target: { value: "" } });
    const chips = screen.getAllByTestId("look-gallery-tag");
    expect(chips.map((c) => c.textContent)).toEqual(["All", "calm", "finance", "bold"]);
    fireEvent.click(chips[2]!);
    expect(chips[2]!.getAttribute("aria-pressed")).toBe("true");
    expect(ids()).toEqual(["ledger", "graphite"]);
    fireEvent.change(screen.getByTestId("look-gallery-search"), { target: { value: "warm" } });
    expect(screen.getByTestId("look-gallery-none")).toBeTruthy();
    fireEvent.click(chips[0]!);
    fireEvent.change(screen.getByTestId("look-gallery-search"), { target: { value: "" } });
    expect(ids()).toHaveLength(4);
  });

  it("a pick calls onPick and closes", () => {
    const onPick = vi.fn();
    const onOpenChange = vi.fn();
    render(<LookGallery open onOpenChange={onOpenChange} looks={LOOKS} onPick={onPick} />);
    fireEvent.click(screen.getAllByTestId("look-gallery-item")[2]!);
    expect(onPick).toHaveBeenCalledWith("monsoon");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keyboard: one card is the Tab stop (the current one); the arrows move between cards", () => {
    render(
      <LookGallery open onOpenChange={vi.fn()} looks={LOOKS} current="monsoon" onPick={vi.fn()} />
    );
    const items = screen.getAllByTestId("look-gallery-item");
    expect(items.map((b) => b.tabIndex)).toEqual([0, -1, -1, -1]);
    expect(items[0]!.dataset.look).toBe("monsoon");
    items[0]!.focus();
    fireEvent.keyDown(items[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: "End" });
    expect(document.activeElement).toBe(items[3]);
    fireEvent.keyDown(items[3]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(items[0]);
  });

  it("scales to a long list: a page of cards at a time, Show more for the rest", () => {
    const many = Array.from({ length: 120 }, (_, i) => look(`look${i}`));
    render(<LookGallery open onOpenChange={vi.fn()} looks={many} onPick={vi.fn()} />);
    expect(ids()).toHaveLength(LOOK_PAGE);
    fireEvent.click(screen.getByTestId("look-gallery-more"));
    expect(ids()).toHaveLength(2 * LOOK_PAGE);
    // A search searches all of them, not just the page shown.
    fireEvent.change(screen.getByTestId("look-gallery-search"), { target: { value: "look119" } });
    expect(ids()).toEqual(["look119"]);
  });

  it('Looks S7: with a workspace, "Use my template" reads a template\'s look, lists it and picks it', async () => {
    const WS_LOOK = "ws-00000000-0000-4000-8000-000000000001";
    vi.mocked(apiFetch).mockImplementation((async (path: string) => {
      if (path === "/workspaces/w1/documents")
        return [{ id: "d1", title: "Acme.pptx", format: "pptx" }];
      if (path === "/workspaces/w1/looks/from-template")
        return {
          look: {
            id: WS_LOOK,
            name: "Acme",
            when: "",
            tags: ["your-template"],
            swatches: ["#112233"],
          },
          checks: { contrastFixes: [], fonts: [], logo: false },
        };
      throw new Error(`unexpected ${path}`);
    }) as typeof apiFetch);
    const onPick = vi.fn();
    const onLook = vi.fn();
    const { rerender } = render(
      <LookGallery open onOpenChange={vi.fn()} looks={LOOKS} onPick={onPick} />
    );
    // No workspace look can be taken here: no way in.
    expect(screen.queryByTestId("use-my-template")).toBeNull();
    rerender(
      <LookGallery
        open
        onOpenChange={vi.fn()}
        looks={LOOKS}
        onPick={onPick}
        template={{ workspaceId: "w1", onLook }}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Use my template" }));
    fireEvent.click(await screen.findByRole("button", { name: "Acme.pptx" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use this style" }));
    await waitFor(() => expect(onPick).toHaveBeenCalledWith(WS_LOOK));
    expect(onLook).toHaveBeenCalledWith(expect.objectContaining({ id: WS_LOOK, name: "Acme" }));
  });

  // Staging walk, 26 Nov (defect 6): "Not now" left the new look saved but not listed until a reload.
  it('Looks S7: a template read is listed under Your templates at once, even after "Not now"; nothing is picked', async () => {
    const WS_LOOK = "ws-00000000-0000-4000-8000-000000000002";
    vi.mocked(apiFetch).mockImplementation((async (path: string) => {
      if (path === "/workspaces/w1/documents")
        return [{ id: "d1", title: "Acme.pptx", format: "pptx" }];
      if (path === "/workspaces/w1/looks/from-template")
        return {
          look: { id: WS_LOOK, name: "Acme", tags: ["your-template"], swatches: ["#112233"] },
          checks: { contrastFixes: [], fonts: [], logo: false },
        };
      throw new Error(`unexpected ${path}`);
    }) as typeof apiFetch);
    const onPick = vi.fn();
    const onLook = vi.fn();
    function Harness() {
      const [looks, setLooks] = useState(LOOKS);
      return (
        <LookGallery
          open
          onOpenChange={vi.fn()}
          looks={looks}
          onPick={onPick}
          template={{
            workspaceId: "w1",
            onLook: (l) => {
              onLook(l);
              setLooks((was) => (was.some((x) => x.id === l.id) ? was : [l, ...was]));
            },
          }}
        />
      );
    }
    render(<Harness />);
    expect(screen.queryByText("Your templates")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use my template" }));
    fireEvent.click(await screen.findByRole("button", { name: "Acme.pptx" }));
    await screen.findByRole("button", { name: "Not now" });
    // Listed as soon as it is read, before any choice.
    expect(screen.getByText("Your templates")).toBeTruthy();
    expect(ids()).toContain(WS_LOOK);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(ids()).toContain(WS_LOOK);
    expect(ids()[0]).toBe(WS_LOOK);
    expect(onPick).not.toHaveBeenCalled();
    expect(onLook).toHaveBeenCalledTimes(1);
    expect(onLook).toHaveBeenCalledWith(
      expect.objectContaining({ id: WS_LOOK, when: "", tags: ["your-template"] })
    );
  });

  // 27 Nov rewalk: "Use this style" on a template just read left every other gallery (another deck's Change look, the
  // viewer's More looks) without the new look until a reload.
  it('Looks S7: a template read and taken with "Use this style" is listed in every other gallery of the workspace at once', async () => {
    const WS_LOOK = "ws-00000000-0000-4000-8000-000000000003";
    vi.mocked(apiFetch).mockImplementation((async (path: string) => {
      if (path === "/workspaces/w1/documents")
        return [{ id: "d1", title: "Plum Street.pptx", format: "pptx" }];
      if (path === "/workspaces/w1/looks/from-template")
        return {
          look: {
            id: WS_LOOK,
            name: "Plum Street",
            tags: ["your-template"],
            swatches: ["#5b2a86"],
          },
          checks: { contrastFixes: [], fonts: [], logo: false },
        };
      throw new Error(`unexpected ${path}`);
    }) as typeof apiFetch);
    const onPick = vi.fn();
    // This deck's gallery, where the template is read; another deck's, open later with the looks it read before.
    const here = render(
      <LookGallery
        open
        onOpenChange={vi.fn()}
        looks={LOOKS}
        onPick={onPick}
        template={{ workspaceId: "w1", onLook: vi.fn() }}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Use my template" }));
    fireEvent.click(await screen.findByRole("button", { name: "Plum Street.pptx" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use this style" }));
    expect(onPick).toHaveBeenCalledWith(WS_LOOK);
    here.unmount();
    render(
      <LookGallery
        open
        onOpenChange={vi.fn()}
        looks={LOOKS}
        onPick={vi.fn()}
        template={{ workspaceId: "w1", onLook: vi.fn() }}
        testId="other"
      />
    );
    expect(screen.getAllByTestId("other-item").map((b) => b.dataset.look)).toContain(WS_LOOK);
    expect(screen.getByText("Your templates")).toBeTruthy();
    cleanup();
    // Picked there, its host is handed the look first (so the card names it), then the pick.
    const order: string[] = [];
    render(
      <LookGallery
        open
        onOpenChange={vi.fn()}
        looks={LOOKS}
        onPick={(id) => order.push(`pick ${id}`)}
        template={{ workspaceId: "w1", onLook: (l) => order.push(`look ${l.id} ${l.name}`) }}
        testId="other"
      />
    );
    fireEvent.click(screen.getAllByTestId("other-item").find((b) => b.dataset.look === WS_LOOK)!);
    expect(order).toEqual([`look ${WS_LOOK} Plum Street`, `pick ${WS_LOOK}`]);
    cleanup();
    // Another workspace's gallery, and a gallery that can't take a workspace's look, do not list it.
    render(
      <LookGallery
        open
        onOpenChange={vi.fn()}
        looks={LOOKS}
        onPick={vi.fn()}
        template={{ workspaceId: "w2", onLook: vi.fn() }}
      />
    );
    expect(ids()).not.toContain(WS_LOOK);
    cleanup();
    render(<LookGallery open onOpenChange={vi.fn()} looks={LOOKS} onPick={vi.fn()} />);
    expect(ids()).not.toContain(WS_LOOK);
  });

  it("withReadLooks: a look read replaces the one listed under its id; a new one goes among the workspace's own", () => {
    const mine = look("ws-00000000-0000-4000-8000-000000000004", {
      name: "Acme",
      tags: ["your-template"],
    });
    const again = { ...mine, name: "Acme v2", swatches: ["#000000"] };
    expect(withReadLooks(LOOKS, [])).toBe(LOOKS);
    expect(withReadLooks([LOOKS[0]!, mine, LOOKS[1]!], [again]).map((l) => l.name)).toEqual([
      "Classic",
      "Acme v2",
      "Ledger",
    ]);
    expect(withReadLooks(LOOKS, [mine]).map((l) => l.id)).toEqual([
      "classic",
      mine.id,
      "ledger",
      "monsoon",
      "graphite",
    ]);
  });

  it("Looks S7: the workspace's template looks are grouped first under Your templates, the rest after", () => {
    const WS_LOOK = "ws-00000000-0000-4000-8000-000000000001";
    const onPick = vi.fn();
    render(
      <LookGallery
        open
        onOpenChange={vi.fn()}
        looks={[...LOOKS, look(WS_LOOK, { name: "Acme", tags: ["your-template"] })]}
        current="classic"
        onPick={onPick}
      />
    );
    const groups = screen.getAllByTestId("look-gallery-group");
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual([
      "Your templates",
      "Other styles",
    ]);
    expect(
      within(groups[0]!)
        .getAllByTestId("look-gallery-item")
        .map((b) => b.dataset.look)
    ).toEqual([WS_LOOK]);
    expect(ids()).toEqual([WS_LOOK, "classic", "ledger", "monsoon", "graphite"]);
    fireEvent.click(within(groups[0]!).getByRole("radio", { name: /Acme/ }));
    expect(onPick).toHaveBeenCalledWith(WS_LOOK);
  });

  it("Looks S7: no template look, no headings (the gallery as before)", () => {
    render(<LookGallery open onOpenChange={vi.fn()} looks={LOOKS} onPick={vi.fn()} />);
    expect(screen.queryByTestId("look-gallery-group")).toBeNull();
    expect(screen.queryByTestId("look-gallery-group-heading")).toBeNull();
  });

  describe("the workspace's default look for new decks (opened from a deck)", () => {
    /** GET /workspaces/w1 answers `workspace`; PATCH answers what `patch` gives (or throws). */
    const api = (workspace: Record<string, unknown>, patch: () => unknown = () => ({})) =>
      vi.mocked(apiFetch).mockImplementation((async (path: string, init?: RequestInit) => {
        if (path === "/workspaces/w1" && init?.method === "PATCH") return patch();
        if (path === "/workspaces/w1") return workspace;
        throw new Error(`unexpected ${path}`);
      }) as typeof apiFetch);
    const gallery = (current = "ledger") =>
      render(
        <LookGallery
          open
          onOpenChange={vi.fn()}
          looks={LOOKS}
          current={current}
          onPick={vi.fn()}
          workspaceDefault={{ workspaceId: "w1" }}
        />
      );
    const card = (id: string) =>
      screen.getAllByTestId("look-gallery-item").find((b) => b.dataset.look === id)!;
    afterEach(() => toastMock.mockReset());

    it("marks the default's card; Use as workspace default saves the deck's look and says so", async () => {
      api({ id: "w1", defaultLook: "classic", role: "editor" });
      gallery();
      await waitFor(() =>
        expect(within(card("classic")).getByTestId("look-gallery-workspace-default")).toBeTruthy()
      );
      expect(card("classic").textContent).toContain("Workspace default");
      expect(within(card("ledger")).queryByTestId("look-gallery-workspace-default")).toBeNull();
      expect(screen.getByTestId("look-gallery-default-bar").textContent).toContain(
        "Make Ledger, this deck's style, the style new decks in this workspace start in."
      );
      fireEvent.click(screen.getByRole("button", { name: "Use as workspace default" }));
      await waitFor(() =>
        expect(apiFetch).toHaveBeenCalledWith("/workspaces/w1", {
          method: "PATCH",
          body: JSON.stringify({ defaultLook: "ledger" }),
        })
      );
      await waitFor(() =>
        expect(toastMock).toHaveBeenCalledWith("New decks in this workspace will use Ledger.")
      );
      // The deck's look is the default now: its card says so, and the action goes.
      expect(within(card("ledger")).getByTestId("look-gallery-workspace-default")).toBeTruthy();
      expect(within(card("classic")).queryByTestId("look-gallery-workspace-default")).toBeNull();
      expect(screen.queryByTestId("look-gallery-use-as-default")).toBeNull();
    });

    it("a workspace with no default yet offers it too; a failed save says so and keeps the action", async () => {
      api({ id: "w1", defaultLook: null, role: "owner" }, () => {
        throw new Error("500");
      });
      gallery();
      fireEvent.click(await screen.findByRole("button", { name: "Use as workspace default" }));
      await waitFor(() =>
        expect(toastMock).toHaveBeenCalledWith("Couldn't save the default style. Try again.")
      );
      expect(screen.queryByTestId("look-gallery-workspace-default")).toBeNull();
      await waitFor(() =>
        expect(
          (screen.getByTestId("look-gallery-use-as-default") as HTMLButtonElement).disabled
        ).toBe(false)
      );
    });

    it("hidden for a member who can only view: the gallery says who can change it", async () => {
      api({ id: "w1", defaultLook: "classic", role: "viewer" });
      gallery();
      expect((await screen.findByTestId("look-gallery-default-locked")).textContent).toBe(
        "Only the workspace's owner and editors can change its default style."
      );
      expect(screen.queryByRole("button", { name: "Use as workspace default" })).toBeNull();
      // The default is still shown.
      expect(within(card("classic")).getByTestId("look-gallery-workspace-default")).toBeTruthy();
    });

    it("nothing to do while the deck's look is the default, or the workspace doesn't carry one", async () => {
      api({ id: "w1", defaultLook: "ledger", role: "owner" });
      const { unmount } = gallery();
      await waitFor(() =>
        expect(within(card("ledger")).getByTestId("look-gallery-workspace-default")).toBeTruthy()
      );
      expect(screen.queryByTestId("look-gallery-default-bar")).toBeNull();
      unmount();
      vi.mocked(apiFetch).mockClear();
      api({ id: "w1", role: "owner" });
      gallery();
      await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/workspaces/w1"));
      expect(screen.queryByTestId("look-gallery-default-bar")).toBeNull();
      expect(screen.queryByTestId("look-gallery-workspace-default")).toBeNull();
    });

    it("without a workspace (the offer card, the file card) nothing is read", () => {
      vi.mocked(apiFetch).mockClear();
      render(
        <LookGallery open onOpenChange={vi.fn()} looks={LOOKS} current="ledger" onPick={vi.fn()} />
      );
      expect(
        vi.mocked(apiFetch).mock.calls.some(([p]) => String(p).startsWith("/workspaces/"))
      ).toBe(false);
      expect(screen.queryByTestId("look-gallery-default-bar")).toBeNull();
    });
  });

  describe("W1-E: each Style on three sample slides", () => {
    // Each test its own version: a picture had stays had for the session (api-simpleslides.ts).
    const paths = (id: string, v: string) =>
      [1, 2, 3].map((n) => `/documents/simpleslides/looks/${id}/pictures/${n}?v=${v}`);
    const png = () => ({ ok: true, blob: async () => new Blob(["png"], { type: "image/png" }) });
    const refused = () => ({ ok: false, status: 404, blob: async () => new Blob([]) });
    let made = 0;
    const stub = (answer: (url: string) => Promise<ReturnType<typeof png | typeof refused>>) => {
      const fetchMock = vi.fn((url: string, _init?: RequestInit) => answer(url));
      vi.stubGlobal("fetch", fetchMock);
      // jsdom has no URL.createObjectURL.
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        value: () => `blob:pic-${++made}`,
      });
      return fetchMock;
    };
    registerClerkTokenGetter(async () => "stub-bearer-token");
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("the strip shows first; the three pictures fill in, fetched once each with the user's token", async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const fetchMock = stub(async () => {
        await gate;
        return png();
      });
      render(
        <LookGallery
          open
          onOpenChange={vi.fn()}
          looks={[look("classic", { pictures: paths("classic", "a1") })]}
          onPick={vi.fn()}
        />
      );
      // While the pictures are on their way: the card's place held, its strip and name shown, pickable.
      expect(screen.getByTestId("look-gallery-pictures-loading")).toBeTruthy();
      expect(screen.getByTestId("look-swatches")).toBeTruthy();
      expect(screen.queryByTestId("look-gallery-picture")).toBeNull();
      release();
      await waitFor(() => expect(screen.getAllByTestId("look-gallery-picture")).toHaveLength(3), {
        timeout: 5000,
      });
      const imgs = screen.getAllByTestId("look-gallery-picture") as HTMLImageElement[];
      expect(imgs.map((i) => i.getAttribute("src"))).toEqual(
        imgs.map(() => expect.stringMatching(/^blob:pic-/))
      );
      expect(imgs[0]!.getAttribute("alt")).toBe("Classic, sample slide 1");
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(
        paths("classic", "a1").map((p) => expect.stringContaining(p))
      );
      expect(fetchMock.mock.calls[0]![1]?.headers).toEqual({
        Authorization: "Bearer stub-bearer-token",
      });
    });

    it("fallback: a picture the API can't give leaves the colour strip, and nothing else", async () => {
      stub(async (url) => (url.endsWith("2?v=b1") ? refused() : png()));
      render(
        <LookGallery
          open
          onOpenChange={vi.fn()}
          looks={[look("classic", { pictures: paths("classic", "b1") })]}
          onPick={vi.fn()}
        />
      );
      await waitFor(
        () => expect(screen.queryByTestId("look-gallery-pictures-loading")).toBeNull(),
        {
          timeout: 5000,
        }
      );
      expect(screen.queryByTestId("look-gallery-picture")).toBeNull();
      expect(screen.getByTestId("look-swatches")).toBeTruthy();
      // Pictures offered but none in: the gallery keeps its width, and no card offers V.
      expect(screen.getByTestId("look-gallery").className).toContain("max-w-[720px]");
      expect(screen.queryByTestId("look-gallery-larger-hint")).toBeNull();
      expect(screen.getByTestId("look-gallery-item").getAttribute("aria-describedby")).toBeNull();
    });

    it("widens once a Style's pictures are in", async () => {
      stub(async () => png());
      render(
        <LookGallery
          open
          onOpenChange={vi.fn()}
          looks={[look("classic", { pictures: paths("classic", "w1") })]}
          onPick={vi.fn()}
        />
      );
      expect(screen.getByTestId("look-gallery").className).toContain("max-w-[720px]");
      await waitFor(() => expect(screen.getAllByTestId("look-gallery-picture")).toHaveLength(3), {
        timeout: 5000,
      });
      // The gallery widens one commit after the pictures are in (the card tells it in an effect).
      await waitFor(() =>
        expect(screen.getByTestId("look-gallery").className).not.toContain("max-w-[720px]")
      );
    });

    it("keyboard: V on a card's radio shows its pictures larger, as the line under the grid says; Back returns to it", async () => {
      stub(async () => png());
      const onPick = vi.fn();
      render(
        <LookGallery
          open
          onOpenChange={vi.fn()}
          looks={[
            look("classic", { pictures: paths("classic", "k1") }),
            look("ledger", { pictures: paths("ledger", "k1") }),
          ]}
          onPick={onPick}
        />
      );
      await waitFor(() => expect(screen.getAllByTestId("look-gallery-picture")).toHaveLength(6), {
        timeout: 5000,
      });
      const [classic, ledger] = screen.getAllByTestId("look-gallery-item");
      // Still one radio group, one Tab stop.
      expect(screen.getAllByRole("radiogroup")).toHaveLength(1);
      expect(
        screen.getAllByTestId("look-gallery-item").map((b) => b.getAttribute("tabindex"))
      ).toEqual(["0", "-1"]);
      const hint = await screen.findByTestId("look-gallery-larger-hint");
      expect(hint.textContent).toBe("Press V on a style to see its slides larger.");
      expect(ledger!.getAttribute("aria-describedby")).toBe(hint.id);
      expect(ledger!.getAttribute("aria-keyshortcuts")).toBe("V");

      classic!.focus();
      fireEvent.keyDown(classic!, { key: "ArrowRight" });
      expect(document.activeElement).toBe(ledger);
      // A modified V is the browser's, not ours.
      fireEvent.keyDown(ledger!, { key: "v", ctrlKey: true });
      expect(screen.queryByTestId("look-gallery-larger-view")).toBeNull();
      fireEvent.keyDown(ledger!, { key: "V" });
      expect(onPick).not.toHaveBeenCalled();
      const view = screen.getByTestId("look-gallery-larger-view");
      expect(view.textContent).toContain("Ledger");
      expect(document.activeElement).toBe(within(view).getByTestId("look-gallery-back"));
      fireEvent.click(within(view).getByTestId("look-gallery-back"));
      await waitFor(() =>
        expect((document.activeElement as HTMLElement).dataset.look).toBe("ledger")
      );
    });

    it("keyboard: V does nothing on a card whose pictures are not in", () => {
      render(<LookGallery open onOpenChange={vi.fn()} looks={LOOKS} onPick={vi.fn()} />);
      const card = screen.getAllByTestId("look-gallery-item")[0]!;
      card.focus();
      fireEvent.keyDown(card, { key: "v" });
      expect(screen.queryByTestId("look-gallery-larger-view")).toBeNull();
      expect(card.getAttribute("aria-describedby")).toBeNull();
    });

    it("a Style with no pictures (no renderer) is the card as before: no fetch, no picture button", () => {
      const fetchMock = stub(async () => png());
      render(<LookGallery open onOpenChange={vi.fn()} looks={LOOKS} onPick={vi.fn()} />);
      expect(screen.queryByTestId("look-gallery-larger")).toBeNull();
      expect(screen.queryByTestId("look-gallery-pictures-loading")).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.getByTestId("look-gallery").className).toContain("max-w-[720px]");
    });

    it("pressing the pictures shows them larger; Use this style picks; Back returns to the grid", async () => {
      stub(async () => png());
      const onPick = vi.fn();
      const onOpenChange = vi.fn();
      render(
        <LookGallery
          open
          onOpenChange={onOpenChange}
          looks={[
            look("classic", { pictures: paths("classic", "c1") }),
            look("ledger", { pictures: paths("ledger", "c1") }),
          ]}
          onPick={onPick}
        />
      );
      await waitFor(() => expect(screen.getAllByTestId("look-gallery-picture")).toHaveLength(6), {
        timeout: 5000,
      });
      const larger = screen.getAllByTestId("look-gallery-larger")[1]!;
      expect(larger.getAttribute("aria-label")).toBe("See Ledger larger");
      // Not a Tab stop: the grid stays one Tab stop (its radios), as before.
      expect(larger.getAttribute("tabindex")).toBe("-1");
      fireEvent.click(larger);
      // Nothing picked by looking.
      expect(onPick).not.toHaveBeenCalled();
      const view = screen.getByTestId("look-gallery-larger-view");
      expect(view.textContent).toContain("Ledger");
      expect(within(view).getAllByTestId("look-gallery-picture")).toHaveLength(3);
      expect(screen.queryByTestId("look-gallery-grid")).toBeNull();
      fireEvent.click(within(view).getByTestId("look-gallery-back"));
      expect(screen.getByTestId("look-gallery-grid")).toBeTruthy();
      // Back where it came from: the card looked at.
      await waitFor(() =>
        expect((document.activeElement as HTMLElement).dataset.look).toBe("ledger")
      );
      fireEvent.click(screen.getAllByTestId("look-gallery-larger")[1]!);
      fireEvent.click(screen.getByTestId("look-gallery-use"));
      expect(onPick).toHaveBeenCalledWith("ledger");
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });
});
