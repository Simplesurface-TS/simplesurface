import { describe, expect, it } from "vitest";
import { keywordsOf, matchWorkspace } from "./workspace-match";

const ws = (id: string, name: string, updatedAt = "2026-10-01T00:00:00Z") => ({
  id,
  name,
  updatedAt,
});

const WORKSPACES = [
  ws("heat", "UK heat pump installers"),
  ws("ev", "EV charging India"),
  ws("coffee", "Coffee prices by origin"),
  ws("amm", "Ammonia sourcing brief"),
];

describe("matchWorkspace", () => {
  it("matches when two meaningful words are shared", () => {
    expect(
      matchWorkspace("How are UK installers pricing heat pumps this year?", WORKSPACES)
    ).toEqual({ id: "heat", name: "UK heat pump installers" });
  });

  it("counts capitalised acronyms such as EV", () => {
    expect(matchWorkspace("Who builds EV chargers on highways?", WORKSPACES)).toEqual({
      id: "ev",
      name: "EV charging India",
    });
  });

  it("one shared word is not enough", () => {
    expect(matchWorkspace("What is driving coffee demand in Japan?", WORKSPACES)).toBeNull();
  });

  it("ignores stop words and generic brief words (market, India, slides, report)", () => {
    expect(matchWorkspace("Slides on the market in India: a report", WORKSPACES)).toBeNull();
  });

  it("returns null for empty or short text", () => {
    expect(matchWorkspace("", WORKSPACES)).toBeNull();
    expect(matchWorkspace("coffee", WORKSPACES)).toBeNull();
  });

  it("prefers the workspace with more shared words, then the most recent", () => {
    const list = [
      ws("a", "Coffee prices Brazil", "2026-10-01T00:00:00Z"),
      ws("b", "Coffee prices Brazil origin", "2026-09-01T00:00:00Z"),
      ws("c", "Coffee prices weekly", "2026-10-10T00:00:00Z"),
    ];
    expect(matchWorkspace("Coffee prices by origin in Brazil", list)?.id).toBe("b");
    expect(matchWorkspace("Coffee prices", list)?.id).toBe("c");
  });

  it("never matches an archived workspace", () => {
    expect(
      matchWorkspace("Coffee prices by origin", [
        { ...ws("x", "Coffee prices by origin"), status: "archived" as const },
      ])
    ).toBeNull();
  });
});

describe("keywordsOf", () => {
  it("stems plurals together and drops numbers", () => {
    expect([...keywordsOf("installers 2026 installer")]).toEqual(["instal"]);
  });
});
