// @vitest-environment jsdom

/**
 * Top bar B — "Hide from the bar" is remembered per person, in this browser (localStorage keyed by the account's id,
 * as the Shared list's "seen" list is), and "Show all panels" undoes it.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { useBarPanels } from "./bar-panels";

const KEY = (id: string) => `blitz:bar-hidden-panels-v1:${id}`;

beforeEach(() => {
  localStorage.clear();
  useBarPanels.setState({ userId: null, hidden: [] });
});

describe("bar panels", () => {
  it("hides a panel for this person and keeps it across a reload", () => {
    useBarPanels.getState().load("user_a");
    useBarPanels.getState().hide("sources");
    useBarPanels.getState().hide("canvas");
    // Stored in the bar's order, whatever the order they were hidden in.
    expect(useBarPanels.getState().hidden).toEqual(["canvas", "sources"]);
    expect(JSON.parse(localStorage.getItem(KEY("user_a"))!)).toEqual(["canvas", "sources"]);
    // A reload: the store starts empty and reads the choice back.
    useBarPanels.setState({ userId: null, hidden: [] });
    useBarPanels.getState().load("user_a");
    expect(useBarPanels.getState().hidden).toEqual(["canvas", "sources"]);
  });

  it("is per person: another account in the same browser keeps its own bar", () => {
    useBarPanels.getState().load("user_a");
    useBarPanels.getState().hide("data");
    useBarPanels.getState().load("user_b");
    expect(useBarPanels.getState().hidden).toEqual([]);
    useBarPanels.getState().load("user_a");
    expect(useBarPanels.getState().hidden).toEqual(["data"]);
  });

  it("Show all panels brings everything back and forgets the choice", () => {
    useBarPanels.getState().load("user_a");
    useBarPanels.getState().hide("documents");
    useBarPanels.getState().showAll();
    expect(useBarPanels.getState().hidden).toEqual([]);
    expect(localStorage.getItem(KEY("user_a"))).toBeNull();
  });

  it("ignores anything stored that isn't a panel", () => {
    localStorage.setItem(KEY("user_a"), JSON.stringify(["moe", "bogus", 3]));
    useBarPanels.getState().load("user_a");
    expect(useBarPanels.getState().hidden).toEqual(["moe"]);
    localStorage.setItem(KEY("user_b"), "not json");
    useBarPanels.getState().load("user_b");
    expect(useBarPanels.getState().hidden).toEqual([]);
  });
});
