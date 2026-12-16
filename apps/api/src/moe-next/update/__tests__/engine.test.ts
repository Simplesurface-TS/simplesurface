import { describe, expect, it } from "vitest";
import { planUpdate, runPlanner, UpdatePlanError } from "../engine.js";
import { buildMaterial } from "../material.js";
import { SOURCES, THREAD, reportDoc, scriptedModel } from "./fixtures.js";

const DOC_ID = "00000000-0000-4000-8000-0000000000d1";
const material = () => buildMaterial({ messages: THREAD, sources: SOURCES, documentId: DOC_ID });

const plan = (changes: unknown[]) => JSON.stringify({ changes });
const REPLACE_MARKET = {
  kind: "replace_section",
  targetSid: "market0001",
  label: "Update market size with the 2025 figure",
  uses: ["A1"],
};

async function run(
  model: ReturnType<typeof scriptedModel>,
  opts: { analystEdited?: string[]; documentId?: string | null; instructions?: string } = {}
) {
  const documentId = opts.documentId === undefined ? DOC_ID : opts.documentId;
  const { json, map } = reportDoc();
  return planUpdate({
    proposalId: "upd-x",
    threadId: "t1",
    documentId,
    instructions: opts.instructions ?? "",
    material: buildMaterial({ messages: THREAD, sources: SOURCES, documentId }),
    doc: documentId ? { json, map, analystEdited: opts.analystEdited ?? [] } : null,
    call: model,
    now: () => new Date("2026-10-07T00:00:00Z"),
  });
}

describe("planUpdate — planner", () => {
  it("sends the planner the map and the material, never the whole document", async () => {
    const model = scriptedModel({ planner: [plan([])] });
    const out = await run(model);
    expect(out.proposal.changes).toEqual([]);
    const user = String(model.calls[0]!.messages[1]!.content);
    expect(user).toContain("market0001 | 1 | ## Market size");
    expect(user).toContain("figures: $16.1B");
    expect(user).not.toContain("The global EV market was worth"); // section text stays out
    expect(user).toContain("$18.2B in 2025 [1]");
    expect(model.calls[0]!.model).toBe("glm-5.3-flash");
  });

  it("retries once when the reply is not valid JSON", async () => {
    const model = scriptedModel({ planner: ["not json", plan([])] });
    const out = await run(model);
    expect(model.calls).toHaveLength(2);
    expect(String(model.calls[1]!.messages.at(-1)!.content)).toMatch(/problems/);
    expect(out.calls).toHaveLength(2);
  });

  it("retries with the problems when a change points at an unknown section, then keeps the valid ones", async () => {
    const bad = plan([
      { ...REPLACE_MARKET, targetSid: "nope" },
      { kind: "add_section", afterSid: "players001", label: "Add outlook", uses: ["A1"] },
    ]);
    const model = scriptedModel({
      planner: [bad, bad],
      writer: () => JSON.stringify({ markdown: "Text [1].", conflicts: [] }),
    });
    const out = await run(model);
    const retry = String(model.calls[1]!.messages.at(-1)!.content);
    expect(retry).toContain('targetSid from the map (got "nope")');
    expect(retry).toContain('needs a "title"');
    expect(out.proposal.changes).toEqual([]);
  });

  it("fails after a second unusable reply, carrying the calls so they are still metered", async () => {
    const model = scriptedModel({ planner: ["nope", "still nope"] });
    await expect(run(model)).rejects.toSatisfy(
      (e: unknown) => e instanceof UpdatePlanError && e.calls.length === 2
    );
  });
});

describe("planUpdate — writers and guards", () => {
  it("replaces a section: drops invented figures, links citations; another year is no conflict", async () => {
    const model = scriptedModel({
      planner: [plan([REPLACE_MARKET])],
      writer: (user) => {
        // The writer sees only the target section, with the document's [1] renumbered into the update's numbers.
        expect(user).toContain("CURRENT SECTION\nThe global EV market was worth $16.1B in 2023");
        expect(user).not.toContain("BYD and Tesla lead");
        return JSON.stringify({
          markdown:
            "## Market size\n\nThe global EV market reached $18.2B in 2025 [1]. It may hit $40B by 2030 [1]. In 2023 it was $16.1B [4].",
          conflicts: [
            { existing: "$16.1B", incoming: "$18.2B" },
            { existing: "$99B", incoming: "$18.2B" },
          ],
        });
      },
    });
    const { proposal, internals } = await run(model);
    expect(proposal.changes).toHaveLength(1);
    const c = proposal.changes[0]!;
    // $16.1B is for 2023 and $18.2B for 2025: two years of one series, not two values for one measure.
    expect(c.kind).toBe("replace_section");
    expect(c.conflict).toBeNull();
    expect(c.defaultAccept).toBe(true);
    expect(c.before).toContain("## Market size");
    // The preview shows the numbers the document will give: the doc's own IEA 2024 stays [1], the new IEA 2025
    // takes the next free number [2]. The op keeps the update's local numbers for the foundation to map at apply.
    expect(c.after).toBe(
      "The global EV market reached $18.2B in 2025 [[2]](https://www.iea.org/reports/global-ev-outlook-2025). In 2023 it was $16.1B [[1]](https://www.iea.org/reports/global-ev-outlook-2024)."
    );
    expect((internals.ops.c1 as { markdown: string }).markdown).toContain(
      "2025 [[1]](https://www.iea.org"
    );
    expect(c.sourceNs).toEqual([1, 4]);
    // The invented figure is left out, visibly.
    expect(c.leftOut).toEqual([
      "Left out: It may hit $40B by 2030 [2]. (this figure isn't in the sources)",
    ]);
    // The document's own source (doc [1]) joined the update's numbering as local 4 (after the chat's three).
    expect(internals.sources.map((s) => s.localN)).toEqual([1, 2, 3, 4]);
    expect(internals.ops.c1).toMatchObject({ kind: "replace_section", sid: "market0001" });
    expect((internals.ops.c1 as { expectHash: string }).expectHash).toBe(
      reportDoc().map.sections.find((s) => s.sid === "market0001")!.hash
    );
    expect(internals.dropped).toMatchObject({ unsupportedNumbers: 1 });
    expect(proposal.estCostUsd).toBeCloseTo(0.002);
  });

  it("protects a section the analyst edited (not pre-ticked)", async () => {
    const model = scriptedModel({
      planner: [
        plan([
          {
            kind: "append_to_section",
            targetSid: "players001",
            label: "Add BYD's 2025 sales",
            uses: ["A1"],
          },
        ]),
      ],
      writer: () => JSON.stringify({ markdown: "BYD sold 4.3 million cars [2].", conflicts: [] }),
    });
    const { proposal } = await run(model, { analystEdited: ["players001"] });
    const c = proposal.changes[0]!;
    expect(c).toMatchObject({
      kind: "append_to_section",
      analystEdited: true,
      defaultAccept: false,
    });
    expect(c.label).toBe("Add BYD's 2025 sales");
  });

  it("adds a section with its heading at the sibling's level; an empty write drops the change", async () => {
    const model = scriptedModel({
      planner: [
        plan([
          {
            kind: "add_section",
            afterSid: "players001",
            title: "2025 sales",
            label: "Add 2025 sales",
            uses: ["A1"],
          },
          {
            kind: "append_to_section",
            targetSid: "outlook001",
            label: "Fill the outlook",
            uses: ["A1"],
          },
        ]),
      ],
      writer: (_u, system) =>
        JSON.stringify({
          markdown: system.includes("new section") ? "BYD sold 4.3 million cars [2]." : "",
          conflicts: [],
        }),
    });
    const { proposal, internals } = await run(model);
    expect(proposal.changes).toHaveLength(1);
    expect(proposal.changes[0]).toMatchObject({
      kind: "add_section",
      afterSid: "players001",
      defaultAccept: true,
    });
    expect(proposal.changes[0]!.after).toBe(
      "## 2025 sales\n\nBYD sold 4.3 million cars [[3]](https://example.com/byd-results)."
    );
    expect(internals.ops.c1).toMatchObject({ kind: "insert_after", afterSid: "players001" });
    expect(internals.dropped.changes).toBe(1);
  });

  it("documentId null → one new_document change, no planner call, titled from the material", async () => {
    const model = scriptedModel({
      planner: [],
      writer: () =>
        JSON.stringify({
          markdown: "# EV market 2025\n\nThe market reached $18.2B in 2025 [1].",
          conflicts: [],
        }),
    });
    const { proposal, internals } = await run(model, { documentId: null });
    expect(model.calls).toHaveLength(1);
    expect(proposal.documentId).toBeNull();
    expect(internals.newDocTitle).toBe("EV market 2025");
    expect(proposal.changes[0]).toMatchObject({
      kind: "new_document",
      targetSid: null,
      before: null,
    });
    // The title is the new document's name, never a heading in its body (#60).
    expect(proposal.changes[0]!.after).toBe(
      "The market reached $18.2B in 2025 [[1]](https://www.iea.org/reports/global-ev-outlook-2025)."
    );
    expect(internals.ops.c1).toMatchObject({ kind: "insert_end" });
  });

  it("makes no call when the thread has no answers", async () => {
    const model = scriptedModel({ planner: [plan([])] });
    const out = await planUpdate({
      proposalId: "p",
      threadId: "t",
      documentId: null,
      instructions: "",
      material: buildMaterial({ messages: [], sources: [], documentId: null }),
      doc: null,
      call: model,
    });
    expect(out.proposal.changes).toEqual([]);
    expect(model.calls).toHaveLength(0);
  });

  it("material helper is wired", () => {
    expect(material().answers).toHaveLength(1);
  });
});

describe("the filing lead's nudge never calls the simpledoc a report (walk 11 Nov)", () => {
  const reply = (text: string, subject: string) =>
    JSON.stringify({
      changes: [],
      offPlan: null,
      next: [],
      nudge: { kind: "unseen", text, subject, composer: null },
      foundNothing: false,
    });
  const lead = async (text: string, subject = "simpledoc") => {
    const { map } = reportDoc();
    const out = await runPlanner({
      call: scriptedModel({ planner: [reply(text, subject)] }),
      map,
      analystEdited: new Set(),
      instructions: "",
      material: material(),
      mode: "filing",
    });
    return out.extras.lead.nudge;
  };

  it("a nudge that says 'the report' is not shown", async () => {
    expect(
      await lead(
        "The report has new material across all five existing parts that you have not yet reviewed."
      )
    ).toBeNull();
  });

  it("a nudge that says the simpledoc stays, and one about a file named a report stays", async () => {
    expect(
      await lead("The simpledoc has new material in three parts you have not opened.")
    ).not.toBeNull();
    expect(
      await lead(
        "Your Atlas Copco annual report has segment revenue for 2024; want me to use it?",
        "Atlas Copco annual report 2024.pdf"
      )
    ).not.toBeNull();
  });
});
