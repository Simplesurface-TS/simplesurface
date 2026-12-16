/**
 * Review of quickwins, finding 4: where two sites hold one value, both read the same key. An edit moves both.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import "../all-sites.js";
import type { FileOffer } from "@simplesurface/shared";
import { makeFileTool } from "../../document-agents/make-file.js";
import { clampSlides } from "../../document-agents/pptx.js";
import { EMPTY_SNAPSHOT, withContentScope, type ContentScope } from "../store.js";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const draft = (key: string, v: unknown): ContentScope => ({
  snap: EMPTY_SNAPSHOT,
  drafts: new Map([[key, v]]),
  draftOf: "00000000-0000-4000-8000-000000000001",
});

describe("one value, one key", () => {
  it("make_file's slide hint and the slide maker both cap at setting:slides.max_slides", async () => {
    const hintsSeen: unknown[] = [];
    const tool = makeFileTool({
      offer: async (_f, _r, hints) => {
        hintsSeen.push(hints);
        return { message: "stop here" } as unknown as FileOffer;
      },
    });
    await withContentScope(draft("setting:slides.max_slides", 40), async () => {
      const outline = Array.from({ length: 49 }, (_, i) => ({
        title: `Point ${i + 2}`,
        from: { answers: [1] },
      }));
      await tool({ format: "pptx", outline });
      expect(clampSlides(50)).toBe(40);
    });
    // 49 rows and the cover asked: held to 39 rows and the cover.
    expect(hintsSeen[0]).toMatchObject({ slidesAsked: 50 });
    expect((hintsSeen[0] as { outline: unknown[] }).outline).toHaveLength(39);
  });

  it("the grader holds every file job, Excel included, to the cap on its row", () => {
    const code = fs.readFileSync(path.join(SRC, "evals/bench/grade.ts"), "utf8");
    expect(code).toContain("const cap = j.capUsd ?? null;");
    expect(code).not.toContain("makerLimitsFor(");
  });
});
