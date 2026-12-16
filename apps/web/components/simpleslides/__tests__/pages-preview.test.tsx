// @vitest-environment jsdom

/**
 * The deck's pages on its chat card: each small page mounts its frame only once it comes near the row's visible part
 * (each frame embeds the deck's faces); until then a box of the same size holds its place. Without
 * IntersectionObserver every page mounts at once.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { SimpleDeck } from "@simplesurface/shared";
import { SimplePagesPreview } from "../pages-preview";

const deck: SimpleDeck = {
  kind: "simpleslides",
  v: 2,
  theme: "classic",
  title: "Deck",
  css: "body{}",
  slides: Array.from({ length: 8 }, (_, i) => ({
    id: `s${i}`,
    html: `<p>Page ${i + 1}</p>`,
    refs: [],
    charts: [],
  })),
};

vi.mock("@/lib/api-files", () => ({ apiGetSimplePages: vi.fn(async () => deck) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const frames = () => document.querySelectorAll("iframe").length;

describe("SimplePagesPreview", () => {
  it("mounts a page's frame only when it comes near the row; a box of its size holds the place", async () => {
    const seen: { cb: IntersectionObserverCallback; el?: Element }[] = [];
    class IO {
      private readonly me: { cb: IntersectionObserverCallback; el?: Element };
      constructor(cb: IntersectionObserverCallback) {
        this.me = { cb };
        seen.push(this.me);
      }
      observe(el: Element) {
        this.me.el = el;
      }
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("IntersectionObserver", IO);
    render(<SimplePagesPreview jobId="j1" made={8} />);
    const later = await screen.findAllByTestId("moe-simpleslides-preview-later");
    expect(later).toHaveLength(8);
    expect(frames()).toBe(0);
    expect(later[0]!.style.width).toBe("176px");
    expect(later[0]!.style.height).toBe("99px");
    // Each box sets up its observer in an effect, which can run after the boxes are on screen (findBy polls outside
    // act). Wait for all eight before firing any, or the callbacks below can find nothing to call (CI, 26 Nov).
    await waitFor(() => expect(seen).toHaveLength(8));
    // The first two come into view.
    act(() => {
      for (const o of seen.slice(0, 2))
        o.cb([{ isIntersecting: true, target: o.el! } as IntersectionObserverEntry], {} as never);
    });
    expect(frames()).toBe(2);
    expect(screen.getAllByTestId("moe-simpleslides-preview-later")).toHaveLength(6);
  });

  it("without IntersectionObserver, every page mounts at once", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    render(<SimplePagesPreview jobId="j1" made={8} />);
    await screen.findAllByTestId("moe-simpleslides-preview-page");
    expect(frames()).toBe(8);
    expect(screen.queryByTestId("moe-simpleslides-preview-later")).toBeNull();
  });
});
