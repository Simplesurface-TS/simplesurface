import { describe, expect, it } from "vitest";
import type { Workspace } from "@simplesurface/shared";
import { recentWorkspaces, withChipText } from "./home-chips";

function ws(
  id: string,
  name: string,
  updatedAt: string,
  status?: "active" | "archived"
): Workspace {
  return {
    id,
    name,
    description: null,
    ownerId: "u1",
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt,
    ...(status ? { status } : {}),
  };
}

describe("recentWorkspaces", () => {
  it("orders by updatedAt, newest first, and keeps the API order on ties", () => {
    const list = recentWorkspaces(
      [
        ws("x", "X", "2026-10-02T00:00:00Z"),
        ws("y", "Y", "2026-10-02T00:00:00Z"),
        ws("z", "Z", "2026-10-03T00:00:00Z"),
      ],
      3
    );
    expect(list.map((w) => w.id)).toEqual(["z", "x", "y"]);
  });
});

describe("Recent follows real activity", () => {
  it("sorts by lastActivityAt (a Moe message or a document save), not the rename time", () => {
    const list = recentWorkspaces(
      [
        {
          ...ws("renamed", "Renamed lately", "2026-10-20T00:00:00Z"),
          lastActivityAt: "2026-10-20T00:00:00Z",
        },
        {
          ...ws("busy", "Moe ran here", "2026-09-01T00:00:00Z"),
          lastActivityAt: "2026-10-21T09:00:00.000Z",
        },
        ws("old-payload", "No activity field", "2026-10-10T00:00:00Z"),
      ],
      3
    );
    expect(list.map((w) => w.id)).toEqual(["busy", "renamed", "old-payload"]);
  });
});

describe("bench workspaces stay out of Home recent", () => {
  it('drops names that start with "bench "', () => {
    const list = recentWorkspaces(
      [
        ws("real", "Coffee pods", "2026-10-02T00:00:00Z"),
        ws("eval", "bench golden-conversations 3", "2026-10-22T00:00:00Z"),
        ws("other", "Benchmark notes", "2026-10-21T00:00:00Z"),
      ],
      5
    );
    expect(list.map((w) => w.id)).toEqual(["other", "real"]);
  });
});

describe("withChipText (review N-11)", () => {
  it("fills an empty (or blank) box", () => {
    expect(withChipText("", "Coffee prices")).toBe("Coffee prices");
    expect(withChipText("  \n ", "Coffee prices")).toBe("Coffee prices");
  });
  it("keeps what was typed and adds the chip on a new line", () => {
    expect(withChipText("For a board.\n\n", "Coffee prices")).toBe("For a board.\nCoffee prices");
  });
  it("adds nothing when the box already ends with the chip's text (the same chip picked twice)", () => {
    const once = withChipText("For a board.", "Coffee prices");
    expect(withChipText(once, "Coffee prices")).toBe(once);
    expect(withChipText(`${once}\n`, "Coffee prices")).toBe(once);
    expect(withChipText("Coffee prices", "Coffee prices")).toBe("Coffee prices");
  });
});
