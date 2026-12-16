import { describe, expect, it } from "vitest";
import { MOE_CONTENT_KEYS, contentKeyMeta } from "./content.js";
import { CONTENT_GROUPS } from "./key-place.js";

describe("where each key shows up (the Bench's key list)", () => {
  it("gives every listed key a group and one plain sentence", () => {
    const missing = MOE_CONTENT_KEYS.filter((m) => !m.group || !m.where).map((m) => m.key);
    expect(missing).toEqual([]);
    for (const m of MOE_CONTENT_KEYS) {
      expect(CONTENT_GROUPS).toContain(m.group);
      expect(m.where).toMatch(/^[A-Z].*[.?]$/);
    }
  });

  it("says simpledoc, never report, in what the Bench shows", () => {
    const said = MOE_CONTENT_KEYS.filter((m) => /\breports?\b/i.test(`${m.label} ${m.where}`));
    expect(said.map((m) => m.key)).toEqual([]);
    expect(contentKeyMeta("setting:budget.report_ceiling_cents")).toMatchObject({
      label: "Simpledoc ceiling: what one simpledoc may cost us",
      group: "Simpledocs",
    });
    expect(contentKeyMeta("skill:report/writing-standard/SKILL.md")?.label).toBe(
      "Simpledoc writing standard"
    );
  });

  it("groups dynamic workflow and library keys by kind", () => {
    expect(contentKeyMeta("workflow:market-sizing")).toMatchObject({ group: "Workflows" });
    expect(contentKeyMeta("library:segment-sizer")).toMatchObject({ group: "Workflows" });
    expect(contentKeyMeta("workflow:market-sizing")?.where).toBeTruthy();
  });

  it("puts the slides catalogue, the kit included, with the decks", () => {
    for (const k of ["slides:kit", "slides:deck/board-paper", "slides:piece/bars"])
      expect(contentKeyMeta(k)).toMatchObject({ group: "Decks" });
  });

  it("puts the looks under Decks › Looks", () => {
    const m = contentKeyMeta("slides:look/harbour");
    expect(m).toMatchObject({ group: "Decks", kind: "slides", label: "Deck look: harbour" });
    expect(m?.where).toMatch(/^Looks: /);
    expect(contentKeyMeta("slides:look/Not_A_Slug")).toBeUndefined();
  });

  it("puts every model pick with the models, and the slide layout menu read-only", () => {
    for (const m of MOE_CONTENT_KEYS.filter((x) => x.kind === "model"))
      expect(m.group).toBe("Models");
    expect(contentKeyMeta("prompt:slides.SKELETONS")).toMatchObject({
      readOnly: true,
      group: "Decks",
    });
    expect(MOE_CONTENT_KEYS.filter((m) => m.readOnly).map((m) => m.key)).toEqual([
      "prompt:slides.SKELETONS",
    ]);
  });
});
