/**
 * The hand-off writers: thin adapters over the existing makers (reached through RunPlace.writers), and the markdown a
 * merged result becomes in a document (sections, with passage ids turned into links to their pages).
 */
import { describe, expect, it, vi } from "vitest";
import type { WorkflowDefinition } from "@simplesurface/shared";
import { NOOP_TURN_RECORD } from "../../moe-next/trace.js";
import { newEvidence } from "../../moe-next/evidence.js";
import {
  handoffTarget,
  linkCitations,
  markdownOf,
  type HandoffContext,
} from "../catalogue/handoffs.js";
import "../keys.js";

const ctx = (writers?: NonNullable<HandoffContext["place"]>["writers"]): HandoffContext => ({
  workflowId: "w",
  def: { title: "UK restaurants" } as WorkflowDefinition,
  tier: "casual",
  ...(writers ? { place: { userId: "u", workspaceId: "ws", threadId: "t", writers } } : {}),
  evidence: newEvidence(),
  signal: new AbortController().signal,
  record: NOOP_TURN_RECORD,
});

const MERGED = {
  items: [
    {
      key: "size",
      value: {
        title: "Market size",
        markdown: "Sales were £24bn in 2025 [S1.1].",
        not_found: ["2026 forecast"],
      },
      cited: { "S1.1": { url: "https://ons.gov.uk/x", title: "ONS retail", text: "£24bn" } },
    },
    { key: "players", value: { title: "Players", markdown: "McDonald's leads [S2.1, S1.1]." } },
  ],
};

describe("hand-off writers", () => {
  it("simpledoc_new makes a NEW document through the document maker, named from the result", async () => {
    const newDocument = vi.fn(async (title: string, _md: string) => ({ documentId: "d1", title }));
    const out = await handoffTarget("simpledoc_new")!.run(MERGED, ctx({ newDocument }));
    expect(newDocument).toHaveBeenCalledWith(
      "UK restaurants",
      expect.stringContaining("## Market size")
    );
    expect(out.data).toEqual({ documentId: "d1" });
    expect(out.text).toMatch(/new simpledoc, UK restaurants/);
    // The gap goes to Moe only (its reply), never into the simpledoc.
    expect(out.text).toMatch(/not found: 2026 forecast\./);
    expect(newDocument.mock.calls[0]![1]).not.toMatch(/2026 forecast/);
  });

  it("the step's title wire names the new simpledoc over the result's and the workflow's", async () => {
    const newDocument = vi.fn(async (title: string, _md: string) => ({ documentId: "d1", title }));
    await handoffTarget("simpledoc_new")!.run(MERGED, {
      ...ctx({ newDocument }),
      title: "UK quick-service restaurants",
    });
    expect(newDocument.mock.calls[0]![0]).toBe("UK quick-service restaurants");
  });

  it("the other writers go through their makers; with no chat to write into, the step fails plainly", async () => {
    const intoChatDocument = vi.fn(async () => ({ line: "Put it into the report" }));
    const offerFile = vi.fn(async () => ({ line: "offered" }));
    // The filed line, then what was not found: for Moe's reply only.
    expect(
      (await handoffTarget("simpledoc_current")!.run(MERGED, ctx({ intoChatDocument }))).text
    ).toMatch(/^Put it into the report\n\nLooked for and not found: 2026 forecast\./);
    await handoffTarget("offer_slides")!.run(MERGED, ctx({ offerFile }));
    expect(offerFile).toHaveBeenCalledWith("pptx");
    await expect(handoffTarget("simpledoc_new")!.run(MERGED, ctx())).rejects.toThrow(
      /needs a chat/
    );
    await expect(handoffTarget("canvas")!.run(MERGED, ctx({}))).rejects.toThrow(
      /inside a chat turn/
    );
  });
});

describe("a result as document markdown", () => {
  it("one section per item, passage ids as links to their pages; what was not found never on its face", () => {
    const md = markdownOf(MERGED);
    expect(md).toContain(
      "## Market size\n\nSales were £24bn in 2025 ([ONS retail](https://ons.gov.uk/x))."
    );
    expect(md).not.toMatch(/not found|2026 forecast/i);
    // An id with no page kept stays as written.
    expect(md).toContain("McDonald's leads [S2.1, S1.1].");
    expect(linkCitations("x [S9.9]", {})).toBe("x [S9.9]");
  });
});
