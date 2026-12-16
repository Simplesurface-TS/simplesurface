// The recipe's content: the helper briefs (whole files, no front matter), the library's one starter entry, and gather's
// search writer (skill, task, model per tier), all content-store defaults a draft can change.
import { afterEach, describe, expect, it } from "vitest";
import { LibraryEntrySchema } from "@simplesurface/shared";
import {
  dynamicDefaultsMap,
  EMPTY_SNAPSHOT,
  withContentScope,
  __clearDeriveMemoForTests,
} from "../../moe-content/store.js";
import { TIERS } from "../../moe-next/models.js";
import { COVERAGE_LIBRARY_KEY, deepSkill, libraryEntryOf, queriesModel } from "../content.js";
import { queriesMessages } from "../queries.js";
import { text } from "../../workflows/wires.js";

afterEach(() => __clearDeriveMemoForTests());

describe("the helper briefs", () => {
  it("are whole files with no front matter, read as written by a TextRef", () => {
    for (const k of ["outline", "write"] as const) {
      expect(deepSkill(k).startsWith("---")).toBe(false);
      expect(
        text(`skill:wf/deep-research/${k === "outline" ? "outline" : "section-writer"}/SKILL.md`)
      ).toBe(deepSkill(k));
    }
    expect(deepSkill("write")).toContain("not_found");
    expect(deepSkill("outline")).toContain("there is no fixed structure");
  });
});

describe("the library's starter skill", () => {
  it("is one generic entry, seeded from its file: the description is the when line", () => {
    const entry = dynamicDefaultsMap().get(COVERAGE_LIBRARY_KEY);
    expect(LibraryEntrySchema.safeParse(entry).success).toBe(true);
    const e = entry as { when: string; body: string; tags?: string[] };
    expect(e.when).toMatch(/^What a good research outline and a good research section cover/);
    expect(e.tags).toEqual(["outline", "section"]);
    expect(e.body).toMatch(/^A research document is useful/);
    expect(e.body).toContain("market-research firm");
    expect(text(COVERAGE_LIBRARY_KEY)).toBe(e.body);
    expect([...dynamicDefaultsMap().keys()].filter((k) => k.startsWith("library:"))).toEqual([
      COVERAGE_LIBRARY_KEY,
    ]);
  });

  it("reads any skill file's front matter the same way", () => {
    expect(
      libraryEntryOf(
        '---\nname: x\ndescription: Use for y.\nmetadata:\n  tags: "a, b"\n---\n\nBody.\n'
      )
    ).toEqual({ when: "Use for y.", body: "Body.", tags: ["a", "b"] });
    expect(libraryEntryOf("No front matter.")).toEqual({ when: "", body: "No front matter." });
  });
});

describe("gather's search writer", () => {
  it("defaults to the tier's planner, and a draft changes it", () => {
    expect(queriesModel("casual")).toBe(TIERS.casual.models.planner);
    expect(queriesModel("serious")).toBe(TIERS.serious.models.planner);
    const other = TIERS.serious.models.research;
    expect(
      withContentScope(
        {
          snap: EMPTY_SNAPSHOT,
          drafts: new Map([["model:deep.queries.casual", other]]),
          draftOf: "t",
        },
        () => queriesModel("casual")
      )
    ).toBe(other);
  });

  it("is given its skill's body and its task, filled", () => {
    const [sys, user] = queriesMessages({
      query: "e2w sales",
      focus: "",
      found: ["A page"],
      count: 3,
    });
    expect(sys!.content).toMatch(/^You write web searches for a researcher/);
    expect(user!.content).toContain("<query>e2w sales</query>\n<focus>e2w sales</focus>");
    expect(user!.content).toContain("- A page");
    expect(user!.content).toContain("Write 3 more searches.");
  });
});
