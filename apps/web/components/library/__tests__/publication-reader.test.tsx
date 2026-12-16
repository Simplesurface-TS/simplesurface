// @vitest-environment jsdom
/**
 * The Library reader in the browser: a view on mount, the figures on the slide shown, a figure's source opened (with
 * its link and the source's own words), the funnel told of a page moved and a source opened, and the workbook's cells
 * with a formula shown when its cell is picked.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type * as LibraryLib from "@/lib/library";

type LibraryModule = typeof LibraryLib;

const events = vi.hoisted(() => [] as { type: string; itemId?: string }[]);

vi.mock("@/lib/library", async (orig) => ({
  ...(await orig<LibraryModule>()),
  sendLibraryEvent: (_slug: string, type: string, extra: { itemId?: string } = {}) =>
    events.push({ type, ...extra }),
  fetchLibraryDeck: async () => ({
    title: "UK housing",
    css: "",
    slides: [
      { id: "a", html: "<h1>Rents</h1>" },
      { id: "b", html: "<h1>Pay</h1>" },
    ],
    reader: {
      slides: [
        { id: "a", title: "Rents", figs: ["S2:n7"] },
        { id: "b", title: "Pay", figs: [] },
      ],
      figures: {
        "S2:n7": {
          value: "8.7%",
          context: "Private rents rose 8.7% in the year to March 2025.",
          period: "2025",
          sources: [
            { name: "Index of Private Housing Rental Prices", url: "https://www.ons.gov.uk/x" },
          ],
        },
      },
    },
  }),
  fetchLibraryWorkbook: async () => ({
    title: "Housing model.xlsx",
    sheets: [
      {
        name: "Model",
        cut: false,
        rows: [
          [{ t: "Rent" }, { t: "1,234", f: "SUM(B2:B3)" }],
          [null, { t: "617" }],
        ],
      },
    ],
  }),
}));
vi.mock("@/components/reader/shared-deck", () => ({
  SharedDeck: ({ onPage }: { onPage?: (n: number) => void }) => (
    <button type="button" onClick={() => onPage?.(1)}>
      next page
    </button>
  ),
}));
vi.mock("../use-library-copy", () => ({
  useLibraryCopy: () => ({
    label: "Open in Simplesurface",
    open: vi.fn(),
    busy: false,
    error: null,
  }),
}));

import { PublicationReader } from "../publication-reader";

const PUB = {
  slug: "uk-housing-rents",
  title: "UK housing",
  finding: "Rents outran pay.",
  summary: "",
  topic: "Housing",
  edition: 1,
  featured: true,
  firstPublishedAt: "2026-11-26T09:00:00.000Z",
  publishedAt: "2026-11-26T09:00:00.000Z",
  items: [
    { id: "deck-1", role: "deck" as const, title: "UK housing", format: "simpleslides" },
    {
      id: "book-1",
      role: "workbook" as const,
      title: "Housing model.xlsx",
      format: "xlsx",
      sheets: ["Model"],
    },
  ],
};

afterEach(() => {
  cleanup();
  events.length = 0;
});

describe("PublicationReader", () => {
  it("counts a view, shows each figure's source, and tells the funnel of a source opened and a page moved", async () => {
    render(<PublicationReader publication={PUB} />);
    expect(events[0]).toEqual({ type: "view" });

    const figure = await screen.findByRole("button", { name: /8\.7%/ });
    fireEvent.click(figure);
    expect(screen.getByText("Private rents rose 8.7% in the year to March 2025.")).toBeTruthy();
    const link = screen.getByRole("link", { name: /Index of Private Housing Rental Prices/ });
    expect(link.getAttribute("href")).toBe("https://www.ons.gov.uk/x");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(events).toContainEqual({ type: "source_opened", itemId: "deck-1" });

    fireEvent.click(screen.getByRole("button", { name: "next page" }));
    expect(events).toContainEqual({ type: "slide_moved", itemId: "deck-1" });
    expect(await screen.findByText(/No figures on this slide/)).toBeTruthy();

    expect(screen.getAllByRole("button", { name: "Open in Simplesurface" })).toHaveLength(2);
  });

  it("shows the workbook's cells and a picked cell's formula", async () => {
    render(<PublicationReader publication={PUB} />);
    const cell = await screen.findByRole("button", { name: "1,234" });
    fireEvent.click(cell);
    await waitFor(() => expect(screen.getByText("= SUM(B2:B3)")).toBeTruthy());
    expect(screen.getByRole("link", { name: /XLSX/ }).getAttribute("href")).toContain(
      "/public/library/uk-housing-rents/items/book-1/download"
    );
  });

  it("in the landing's preview, names the workbook and links to its page instead of drawing it", async () => {
    render(<PublicationReader publication={PUB} compact />);
    expect(await screen.findByRole("link", { name: "See the workbook" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "1,234" })).toBeNull();
  });
});
