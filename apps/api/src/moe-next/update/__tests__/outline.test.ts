/**
 * Live walk, 2026-10-07: the working doc plans "Part 2 — Supplier landscape and sourcing options (not yet written)"
 * with 2.1 Supplier map … 2.4 Risks and mitigations. Moe's answer was about suppliers and the planner added
 * "1.5 Inference capacity suppliers" under Part 1. A new section that fits a planned one takes its title, number and
 * place, and brings the planned parent heading when that is missing.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import {
  applyMarkdownEdit,
  applySectionOps,
  deriveSnapshot,
  docToMarkdown,
  documentMap,
  emptyStateUpdate,
  type SectionOp,
  type SimpleDocJSON,
} from "@simplesurface/simpledoc";
import { planUpdate } from "../engine.js";
import { buildMaterial } from "../material.js";
import { matchPlanned, plannedOutline, plannedText, samePart } from "../outline.js";
import { mapText, plannerSystem, plannerUserMessage } from "../prompts.js";
import { SOURCES, THREAD, scriptedModel } from "./fixtures.js";

const DOC_ID = "00000000-0000-4000-8000-0000000000d4";
const WORKING_DOC = readFileSync(
  fileURLToPath(new URL("../__fixtures__/working-doc.md", import.meta.url)),
  "utf8"
);

/** A live document, as the app stores it: a Y.Doc whose headings carry ids. */
function liveDoc(md: string) {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, applyMarkdownEdit(emptyStateUpdate(), "replace", md));
  const json = deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json as SimpleDocJSON;
  return { ydoc, json, map: documentMap(json) };
}
const markdownOf = (ydoc: Y.Doc) =>
  docToMarkdown(deriveSnapshot(Y.encodeStateAsUpdate(ydoc)).json as SimpleDocJSON);
const headings = (md: string) => md.split("\n").filter((l) => /^#{1,6} /.test(l));

describe("the document's planned outline", () => {
  const { json, map } = liveDoc(WORKING_DOC);
  const outline = plannedOutline(json, map)!;

  it("finds Part 2 and 2.1 to 2.4 as planned, Part 1 and 1.1 to 1.4 as written", () => {
    const planned = outline.entries.filter((e) => e.planned).map((e) => [e.title, e.level]);
    expect(planned).toEqual([
      ["Part 2 — Supplier landscape and sourcing options", 2],
      ["2.1 Supplier map", 3],
      ["2.2 Selection criteria", 3],
      ["2.3 Contract structures", 3],
      ["2.4 Risks and mitigations", 3],
    ]);
    const written = outline.entries.filter((e) => e.inDoc).map((e) => e.title);
    expect(written).toEqual([
      "Part 1 — Demand, supply and price",
      "1.1 Market size and growth",
      "1.2 Demand drivers",
      "1.3 Unit costs and pricing",
      "1.4 Supply constraints",
    ]);
  });

  it("gives the planner a short list beside the map, inside the prompt's size cap", () => {
    const text = plannedText(outline);
    expect(text).toBe(
      [
        "- Part 2 — Supplier landscape and sourcing options",
        "  - 2.1 Supplier map",
        "  - 2.2 Selection criteria",
        "  - 2.3 Contract structures",
        "  - 2.4 Risks and mitigations",
      ].join("\n")
    );
    const material = buildMaterial({ messages: THREAD, sources: SOURCES, documentId: DOC_ID });
    const prompt = plannerUserMessage({
      map,
      analystEdited: new Set(),
      instructions: "",
      material,
      planned: text,
    });
    expect(prompt).toContain(`PLANNED, NOT WRITTEN (from the simpledoc's own contents)\n${text}`);
    expect(prompt.indexOf("PLANNED")).toBeGreaterThan(prompt.indexOf(mapText(map, new Set())));
    expect((plannerSystem("update") + prompt).length).toBeLessThan(20_000);
  });

  it("matches a planned entry by number or by its words, never a written or unplanned one", () => {
    const title = (i: number | null) => (i === null ? null : outline.entries[i]!.title);
    expect(title(matchPlanned(outline, "2.1 Supplier map"))).toBe("2.1 Supplier map");
    expect(title(matchPlanned(outline, "Supplier map"))).toBe("2.1 Supplier map");
    expect(title(matchPlanned(outline, "2.3 Contracts"))).toBe("2.3 Contract structures");
    expect(matchPlanned(outline, "1.5 Inference capacity suppliers")).toBeNull();
    expect(matchPlanned(outline, "1.2 Demand drivers")).toBeNull();
  });

  it("a document with no plan, or a plan fully written, has no outline", () => {
    const none = liveDoc("# R\n\n## A\n\nText.\n\n- a list\n- of things (TBD)\n");
    expect(plannedOutline(none.json, none.map)).toBeNull();
    const done = liveDoc(
      "# R\n\n**Contents**\n\n- 1 Alpha\n- 2 Beta\n\n## 1 Alpha\n\nA.\n\n## 2 Beta\n\nB.\n"
    );
    expect(plannedOutline(done.json, done.map)).toBeNull();
  });

  it("a contents list names planned sections even without a marker; a parent already written takes a first child", () => {
    const d = liveDoc(
      "# R\n\nContents\n\n- Part 1 — A\n  - 1.1 One\n  - 1.2 Two\n\n## Part 1 — A\n\nIntro.\n\n### 1.2 Two\n\nText.\n"
    );
    const o = plannedOutline(d.json, d.map)!;
    expect(o.entries.filter((e) => e.planned).map((e) => e.title)).toEqual(["1.1 One"]);
    expect(plannedText(o)).toBe("- 1.1 One (under Part 1 — A)");
  });
});

/** The fixture case end to end: Moe's supplier answer, a planner that names the planned sections. */
async function planSuppliers(changes: unknown[]) {
  const live = liveDoc(WORKING_DOC);
  const s14 = live.map.sections.find((s) => s.title.startsWith("1.4"))!.sid;
  const model = scriptedModel({
    planner: [
      JSON.stringify({
        changes: (changes as Record<string, unknown>[]).map((c) => ({ afterSid: s14, ...c })),
      }),
    ],
    writer: (user) =>
      JSON.stringify({
        markdown: user.includes("2.2")
          ? "BYD sold 4.3 million cars [2]."
          : "The global EV market reached $18.2B in 2025 [1].",
        conflicts: [],
      }),
  });
  const out = await planUpdate({
    proposalId: "upd-o",
    threadId: "t1",
    documentId: DOC_ID,
    instructions: "",
    material: buildMaterial({ messages: THREAD, sources: SOURCES, documentId: DOC_ID }),
    doc: { json: live.json, map: live.map, analystEdited: [] },
    call: model,
  });
  return { ...out, live, model };
}

const SUPPLIER_MAP = {
  kind: "add_section",
  title: "Supplier map",
  level: 3,
  label: "Add the supplier map",
  uses: ["A1"],
};

describe("a new section that fits the plan takes its planned title, number and place", () => {
  it("the planner sees the plan; '2.1 Supplier map' comes with its 'Part 2 — …' heading, after Part 1", async () => {
    const { proposal, internals, live, model } = await planSuppliers([SUPPLIER_MAP]);
    expect(String(model.calls[0]!.messages[1]!.content)).toContain("  - 2.1 Supplier map");
    const c = proposal.changes[0]!;
    expect(c.kind).toBe("add_section");
    expect(headings(c.after)).toEqual([
      "## Part 2 — Supplier landscape and sourcing options",
      "### 2.1 Supplier map",
    ]);
    expect(c.after).not.toContain("<!--");
    const part1 = live.map.sections.find((s) => s.title.startsWith("Part 1"))!.sid;
    expect(internals.ops.c1).toMatchObject({ kind: "insert_after", afterSid: part1 });
    expect(c.afterSid).toBe(part1);

    // Written into the live document: Part 2 after 1.4 and before Sources.
    applySectionOps(live.ydoc, [internals.ops.c1 as SectionOp]);
    const after = headings(markdownOf(live.ydoc)).map((h) => h.replace(/ <!--.*$/, ""));
    expect(after.slice(-4)).toEqual([
      "### 1.4 Supply constraints",
      "## Part 2 — Supplier landscape and sourcing options",
      "### 2.1 Supplier map",
      "## Sources",
    ]);
  });

  it("a section the plan does not name keeps today's behaviour", async () => {
    const { proposal, internals } = await planSuppliers([
      { ...SUPPLIER_MAP, title: "1.5 Inference capacity suppliers" },
    ]);
    expect(headings(proposal.changes[0]!.after)).toEqual(["### 1.5 Inference capacity suppliers"]);
    expect(internals.planned).toBeUndefined();
  });
});

describe("samePart: a part is reused only when it is the same part", () => {
  it("reuses on the same title, numbered or not", () => {
    expect(samePart("3. Market size", "3. Market size")).toBe(true);
    expect(samePart("Market size", "3. Market size")).toBe(true);
    expect(samePart("3. Market", "3. Market size")).toBe(true);
  });
  it("never reuses on a shared number alone", () => {
    expect(samePart("3. Market size", "3. Pricing")).toBe(false);
    expect(samePart("3. Market size", "3 · Pricing")).toBe(false);
  });
});
