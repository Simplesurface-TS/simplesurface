import { describe, expect, it } from "vitest";
import { MAX_TABS, nextAfterClose, trim, withActive, type ChatTab } from "../moe-chat-tabs";

const tab = (id: string, usedAt: number, title = id): ChatTab => ({ id, title, usedAt });

describe("moe chat tabs", () => {
  it("withActive touches an open tab in place, keeping its title when none is known yet", () => {
    const tabs = [tab("a", 1, "Alpha"), tab("b", 2)];
    expect(withActive(tabs, "a", "", 10)).toEqual([tab("a", 10, "Alpha"), tab("b", 2)]);
  });

  it("withActive adds a new chat at the end", () => {
    expect(withActive([tab("a", 1)], "b", "Beta", 5)).toEqual([tab("a", 1), tab("b", 5, "Beta")]);
  });

  it(`trim drops the least recently used past ${MAX_TABS}, never the one on screen`, () => {
    const tabs = [tab("a", 1), tab("b", 2), tab("c", 3)];
    expect(trim(tabs, null, 2).map((t) => t.id)).toEqual(["b", "c"]);
    expect(trim(tabs, "a", 2).map((t) => t.id)).toEqual(["a", "c"]);
  });

  it("nextAfterClose picks the most recently used other tab, or a new chat", () => {
    const tabs = [tab("a", 3), tab("b", 9), tab("c", 5)];
    expect(nextAfterClose(tabs, "b")).toBe("c");
    expect(nextAfterClose([tab("a", 1)], "a")).toBeNull();
  });
});
