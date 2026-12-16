import { describe, expect, it } from "vitest";
import { templateLookFor } from "../template-look-pick.js";
import type { LookSummary } from "../bench/looks.js";
import { offerLine } from "../../document-agents/make-file.js";

const ws = (n: string, name: string): LookSummary => ({
  id: `ws-0000000${n}-0000-4000-8000-000000000000`,
  name,
  when: "w",
  tags: ["your-template"],
  swatches: [],
});
const NEW = ws("1", "Acme Brand");
const OLD = ws("2", "Board 2025");
const CLASSIC: LookSummary = { id: "classic", name: "Classic", when: "w", tags: [], swatches: [] };
const looks = [NEW, OLD, CLASSIC];

describe("templateLookFor", () => {
  it("the look made from the attached template", () => {
    expect(templateLookFor({ attachments: ["Board_2025.potx"], message: "", looks })?.id).toBe(
      OLD.id
    );
  });
  it("a .potx attached, or 'use my template': the newest template look", () => {
    expect(templateLookFor({ attachments: ["x.potx"], message: "", looks })?.id).toBe(NEW.id);
    expect(templateLookFor({ attachments: [], message: "Please use my template", looks })?.id).toBe(
      NEW.id
    );
  });
  it("otherwise none; and never a look that is not the workspace's", () => {
    expect(templateLookFor({ attachments: ["a.pdf"], message: "make slides", looks })).toBeNull();
    expect(templateLookFor({ attachments: ["x.potx"], message: "", looks: [CLASSIC] })).toBeNull();
  });
  it("review of #1314: an old .pptx deck or a passing 'the template' switches nothing", () => {
    expect(
      templateLookFor({ attachments: ["Q2 deck.pptx"], message: "make a deck from this", looks })
    ).toBeNull();
    expect(
      templateLookFor({ attachments: [], message: "follow the template we discussed", looks })
    ).toBeNull();
  });
});

describe("Moe's offer line names a template look", () => {
  const card = (look?: string) =>
    offerLine({
      offerId: "00000000-0000-4000-8000-0000000000f1",
      format: "pptx",
      documentTitle: "Q3",
      title: "Q3",
      outline: [
        { id: "r1", title: "Growth held", from: { answers: [1] }, fromLabel: "From: answer 1" },
      ],
      ...(look ? { look, looks } : {}),
    } as unknown as Parameters<typeof offerLine>[0]);
  it("says the card offers the style read from their template", () => {
    expect(card(NEW.id)).toContain("Acme Brand, the style read from the analyst's own template");
  });
  it("no line for any other look", () => {
    expect(card("classic")).not.toContain("own template");
    expect(card()).not.toContain("own template");
  });
});
