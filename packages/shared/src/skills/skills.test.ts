import { describe, expect, it } from "vitest";

import { aboutTokens, findSkillsRoot, loadSkills, parseSkill, type SkillFs } from "./index.js";

const COLUMN = `---
name: block-column
description: Column chart of one measure over time or across a few groups, up to 12 points and 3 series.
metadata:
  level: "block"
  block: "column"
  version: "1.0"
---
# Column: size and growth over time

## When it earns the slide
The claim is about how a quantity moved.
`;

describe("the skill loader", () => {
  it("reads the frontmatter, the metadata map and the body", () => {
    const s = parseSkill(COLUMN, "block-column");
    expect(s.name).toBe("block-column");
    expect(s.description).toMatch(/^Column chart of one measure/);
    expect(s.metadata).toEqual({ level: "block", block: "column", version: "1.0" });
    expect(s.body.startsWith("# Column: size and growth over time")).toBe(true);
    expect(s.problems).toEqual([]);
    expect(s.bodyTokens).toBe(aboutTokens(s.body));
  });

  it("reads a folded description and names what breaks the format", () => {
    const s = parseSkill(
      `---\nname: Block_Column\ndescription: >\n  Two lines\n  folded into one.\n---\nBody`,
      "block-column"
    );
    expect(s.description).toBe("Two lines folded into one.");
    expect(s.problems.join("; ")).toContain("lowercase");
    expect(s.problems.join("; ")).toContain("does not match its folder");
  });

  it("loads every folder's SKILL.md through the file system it is given", async () => {
    const files: Record<string, string> = { "root/block-column/SKILL.md": COLUMN };
    const fs: SkillFs = {
      listDirs: async () => ["notes", "block-column"],
      readText: async (p) => files[p] ?? null,
    };
    const skills = await loadSkills("root", fs);
    expect(skills.map((s) => s.name)).toEqual(["block-column"]);
  });
});

describe("the skills root", () => {
  const has = (paths: string[]) => (p: string) => paths.includes(p.replace(/\\/g, "/"));
  const marker = "design/reading-standard/SKILL.md";

  it("finds the repository's folder walking up from the code", () => {
    const exists = has([`/repo/packages/shared/skills/${marker}`]);
    expect(findSkillsRoot("/repo/apps/api/src/design", exists, marker)).toBe(
      "/repo/packages/shared/skills"
    );
  });

  it("finds the image's copy, an installed package or a copied folder, in that order", () => {
    const all = [
      `/app/packages/shared/skills/${marker}`,
      `/app/node_modules/@simplesurface/shared/skills/${marker}`,
      `/app/skills/${marker}`,
    ];
    expect(findSkillsRoot("/app/dist/design", has(all), marker)).toBe(
      "/app/packages/shared/skills"
    );
    expect(findSkillsRoot("/app/dist/thread", has(all.slice(1)), marker)).toBe(
      "/app/node_modules/@simplesurface/shared/skills"
    );
    expect(findSkillsRoot("/app/dist/thread", has(all.slice(2)), marker)).toBe("/app/skills");
  });

  it("passes over a skills folder without the marker, and gives null when none has it", () => {
    const exists = has(["/app/dist/skills", `/app/skills/${marker}`]);
    expect(findSkillsRoot("/app/dist/design", exists, marker)).toBe("/app/skills");
    expect(findSkillsRoot("C:\\app\\dist", () => false, marker)).toBeNull();
  });
});
