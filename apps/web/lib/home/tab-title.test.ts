import { describe, expect, it } from "vitest";
import { TAB_TITLE } from "./home-copy";

describe("TAB_TITLE (re-walk N3)", () => {
  it("names the workspace, falling back to 'Workspace' before the name is known", () => {
    expect(TAB_TITLE.workspace("EV charging India")).toBe("EV charging India · Simplesurface");
    expect(TAB_TITLE.workspace(null)).toBe("Workspace · Simplesurface");
  });

  it("3.5.11: an open deck names the tab after itself", () => {
    expect(TAB_TITLE.deck("Q3 outlook: Europe – draft")).toBe(
      "Q3 outlook: Europe – draft · Simplesurface"
    );
  });
});
