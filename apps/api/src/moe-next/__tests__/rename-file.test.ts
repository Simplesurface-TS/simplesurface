/**
 * 3.5.11 Name the deck: Moe's rename_file (moe-next/rename-file.ts). "Call this deck X" renames it now with the
 * analyst's exact words, Moe hears back the name as saved (and is told to read it back), the page hears the same name,
 * and nothing is renamed when the file, the name or the analyst's role says no.
 */
import { describe, expect, it } from "vitest";
import { MOE } from "../agent.js";
import { runTool, toolSpecs, type ToolCtx } from "../tools.js";
import { newEvidence } from "../evidence.js";
import {
  RENAME_FILE_SPEC,
  askedName,
  renameFileTool,
  type RenameFileDeps,
} from "../rename-file.js";
import type { RenameOutcome } from "../../lib/documents/rename.js";

const DECK = "11111111-2222-4333-8444-555555555555";

function harness(outcome?: (id: string, name: string) => RenameOutcome) {
  const renames: { id: string; name: string }[] = [];
  const heard: unknown[] = [];
  const deps: RenameFileDeps = {
    find: async (ref) =>
      ref === `document://${DECK}`
        ? { documentId: DECK, name: "Slides from the chat", format: "simpleslides" }
        : null,
    rename: async (id, name) => {
      renames.push({ id, name });
      return (
        outcome?.(id, name) ?? { ok: true, documentId: id, title: name, format: "simpleslides" }
      );
    },
    renamed: (r) => {
      heard.push(r);
    },
  };
  return { tool: renameFileTool(deps), renames, heard };
}

describe("askedName: the analyst's exact words", () => {
  it("keeps capitals, punctuation and dashes exactly as written", () => {
    expect(askedName("Q3 outlook: Europe – draft (v2)")).toBe("Q3 outlook: Europe – draft (v2)");
    expect(askedName("iPhone vs. EV demand")).toBe("iPhone vs. EV demand");
  });
  it("drops only one pair of quotes around the whole name, and extra spaces", () => {
    expect(askedName("“Board pre-read”")).toBe("Board pre-read");
    expect(askedName('"Heat pumps 2030"')).toBe("Heat pumps 2030");
    expect(askedName("  Heat   pumps\n2030 ")).toBe("Heat pumps 2030");
    // Quotes inside the name are part of it.
    expect(askedName('The "new" plan')).toBe('The "new" plan');
  });
});

describe("rename_file", () => {
  it("renames with the exact words and hands back the name as saved, to Moe and to the page", async () => {
    const h = harness();
    const out = await h.tool({ file: `document://${DECK}`, name: "Q3 outlook: Europe – draft" });
    expect(h.renames).toEqual([{ id: DECK, name: "Q3 outlook: Europe – draft" }]);
    expect(out.renamed).toEqual({
      documentId: DECK,
      title: "Q3 outlook: Europe – draft",
      format: "simpleslides",
    });
    expect(out.text).toContain("“Q3 outlook: Europe – draft”");
    expect(out.text).toMatch(/word for word/);
    expect(h.heard).toEqual([out.renamed]);
  });

  it("reads back the name the server saved, not the one asked", async () => {
    const h = harness((id) => ({
      ok: true,
      documentId: id,
      title: "Board deck.pptx",
      format: "pptx",
    }));
    const out = await h.tool({ file: `document://${DECK}`, name: "Board deck" });
    expect(out.text).toContain("“Board deck.pptx”");
    expect(out.renamed?.title).toBe("Board deck.pptx");
  });

  it("renames nothing with no name, no file, or the name it already has", async () => {
    const h = harness();
    expect((await h.tool({ file: `document://${DECK}`, name: "  " })).renamed).toBeUndefined();
    expect((await h.tool({ file: "document://nope", name: "X" })).text).toMatch(/no file/);
    expect(
      (await h.tool({ file: `document://${DECK}`, name: "Slides from the chat" })).text
    ).toMatch(/already called/);
    expect(h.renames).toEqual([]);
    expect(h.heard).toEqual([]);
  });

  it("says why when the rename is held: view only, Moe changing it, someone else editing it", async () => {
    for (const why of ["view_only", "moe_changing", "checked_out"] as const) {
      const h = harness(() => ({ ok: false, why }));
      const out = await h.tool({ file: `document://${DECK}`, name: "New name" });
      expect(out.renamed).toBeUndefined();
      expect(out.text).toMatch(/^Nothing was renamed/);
      expect(h.heard).toEqual([]);
    }
  });

  it("is one of Moe's tools, with its spec, and spends nothing", () => {
    expect(MOE.tools).toContain("rename_file");
    const [spec] = toolSpecs(["rename_file"]);
    expect(spec?.function.name).toBe("rename_file");
    expect(RENAME_FILE_SPEC.function.parameters).toMatchObject({ required: ["file", "name"] });
  });

  it("a done rename is a ledger entry naming the file as saved; a refused one lands nothing", async () => {
    const h = harness();
    const ctx = {
      ev: newEvidence(),
      spend: () => {},
      budget: { searches: 1, reads: 1 },
      used: { searches: 0, reads: 0 },
      activity: () => {},
      renameFile: h.tool,
    } as unknown as ToolCtx;
    const done = await runTool(
      "rename_file",
      JSON.stringify({ file: `document://${DECK}`, name: "Battery outlook" }),
      ctx
    );
    expect(done.entry).toMatchObject({
      tool: "rename_file",
      outcome: "done",
      what: "Battery outlook",
      ids: { doc: DECK },
      landed: true,
    });
    const refused = await runTool(
      "rename_file",
      JSON.stringify({ file: "document://nope", name: "X" }),
      ctx
    );
    expect(refused.entry).toMatchObject({ outcome: "refused", landed: false });
  });
});
