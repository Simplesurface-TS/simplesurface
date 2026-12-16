// @vitest-environment jsdom

/**
 * Closeout brief item 2 — Saved, built for real. Exercises the pure
 * presentational list (no network) against the three states: loading,
 * empty, and populated-with-a-working-remove-action.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SavedList } from "../simple-data-pane";
import type { SimpleDataFavourite } from "@/lib/simple-data";

afterEach(() => {
  cleanup();
});

const FAVOURITE: SimpleDataFavourite = {
  id: 1,
  label: "GDP (India)",
  indicatorCode: "NY.GDP.MKTP.CD",
  providerId: "world-bank",
  datasetId: "2",
  iso3List: ["IND"],
  periodStart: "2014",
  periodEnd: "2023",
  createdAt: "2026-08-06T00:00:00.000Z",
};

describe("<SavedList>", () => {
  it("shows the empty state when there are no favourites, with a working search link", async () => {
    const user = userEvent.setup();
    const onOpenDiscover = vi.fn();
    render(
      <SavedList
        favourites={[]}
        loading={false}
        onRemove={vi.fn()}
        onOpenDiscover={onOpenDiscover}
      />
    );
    expect(screen.getByText("No saved indicators yet")).toBeTruthy();
    await user.click(screen.getByText("Search indicators"));
    expect(onOpenDiscover).toHaveBeenCalledTimes(1);
  });

  it("lists a saved indicator with its code and countries", () => {
    render(
      <SavedList
        favourites={[FAVOURITE]}
        loading={false}
        onRemove={vi.fn()}
        onOpenDiscover={vi.fn()}
      />
    );
    expect(screen.getByText("GDP (India)")).toBeTruthy();
    expect(screen.getByText("NY.GDP.MKTP.CD · IND")).toBeTruthy();
  });

  it("removing calls onRemove with the favourite's id", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    render(
      <SavedList
        favourites={[FAVOURITE]}
        loading={false}
        onRemove={onRemove}
        onOpenDiscover={vi.fn()}
      />
    );
    await user.click(screen.getByRole("button", { name: /Remove GDP \(India\) from Saved/ }));
    expect(onRemove).toHaveBeenCalledWith(1);
  });

  it("shows a loading state instead of the empty-state copy while fetching", () => {
    render(
      <SavedList favourites={[]} loading={true} onRemove={vi.fn()} onOpenDiscover={vi.fn()} />
    );
    expect(screen.queryByText("No saved indicators yet")).toBeNull();
  });
});
