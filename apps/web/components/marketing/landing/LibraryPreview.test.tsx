// @vitest-environment jsdom
/**
 * The landing's Library preview stays light: nothing is fetched until the section nears the screen; then the featured
 * publication's title, finding and its /library link show with the reader. With no featured publication, nothing shows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

const featured = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/library", async (orig) => ({
  ...(await orig<object>()),
  fetchFeaturedPublication: () => featured.fn(),
}));
vi.mock("next/dynamic", () => ({
  default: () => (props: { compact?: boolean }) => (
    <div data-testid="reader" data-compact={String(props.compact)} />
  ),
}));

import { LibraryPreview } from "./LibraryPreview";

let seen: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
beforeEach(() => {
  featured.fn.mockReset();
  seen = null;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
        seen = cb;
      }
      observe() {}
      disconnect() {}
    }
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PUB = {
  slug: "uk-housing-rents",
  title: "UK housing: rents outran pay",
  finding: "Private rents rose faster than pay in every region.",
  summary: "",
  topic: "Housing",
  edition: 1,
  featured: true,
  firstPublishedAt: "2026-11-26T09:00:00.000Z",
  publishedAt: "2026-11-26T09:00:00.000Z",
  items: [
    { id: "d", role: "deck", title: "Deck", format: "simpleslides" },
    { id: "w", role: "workbook", title: "Model.xlsx", format: "xlsx" },
  ],
};

describe("LibraryPreview", () => {
  it("fetches nothing until it nears the screen, then shows the featured publication and its link", async () => {
    featured.fn.mockResolvedValue(PUB);
    render(<LibraryPreview />);
    expect(featured.fn).not.toHaveBeenCalled();
    expect(screen.queryByTestId("reader")).toBeNull();

    act(() => seen?.([{ isIntersecting: true }]));
    expect(await screen.findByText(PUB.finding)).toBeTruthy();
    expect(screen.getByText(/Deck \+ Workbook/)).toBeTruthy();
    expect(screen.getByTestId("reader").getAttribute("data-compact")).toBe("true");
    for (const a of screen.getAllByRole("link"))
      expect(a.getAttribute("href")).toBe("/library/uk-housing-rents");
  });

  it("shows nothing when there is no featured publication", async () => {
    featured.fn.mockResolvedValue(null);
    const { container } = render(<LibraryPreview />);
    act(() => seen?.([{ isIntersecting: true }]));
    await waitFor(() =>
      expect(container.querySelector("[data-testid=landing-library]")).toBeNull()
    );
  });
});
