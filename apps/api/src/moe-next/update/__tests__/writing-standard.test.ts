/**
 * The report writing standard (packages/shared/skills/report/writing-standard) and the character brief reach every
 * writer's system prompt, and the code guards on writer output hold: the text is the writer's own (no word list, no
 * sentence rewriting), a section that mixes units is logged, a citation line under a list is folded. Paragraphs are from
 * the filed pods report of 8 Oct.
 */
import { describe, expect, it } from "vitest";
import { agentKit } from "../../../document-agents/skills.js";
import { characterBrief } from "../../chat-kit.js";
import { planUpdate, writingStandard } from "../engine.js";
import { mixedUnits } from "../guards.js";
import { buildMaterial } from "../material.js";
import { SOURCES, THREAD, reportDoc, scriptedModel } from "./fixtures.js";

const DOC_ID = "00000000-0000-4000-8000-0000000000d1";
const APPEND_MARKET = {
  kind: "append_to_section",
  targetSid: "market0001",
  label: "Add the 2025 figure to Market size",
  uses: ["A1"],
};

function run(model: ReturnType<typeof scriptedModel>, documentId: string | null = DOC_ID) {
  const { json, map } = reportDoc();
  return planUpdate({
    proposalId: "upd-w",
    threadId: "t1",
    documentId,
    instructions: "",
    material: buildMaterial({ messages: THREAD, sources: SOURCES, documentId }),
    doc: documentId ? { json, map, analystEdited: [] } : null,
    call: model,
    now: () => new Date("2026-10-08T00:00:00Z"),
  });
}

const writerCalls = (model: ReturnType<typeof scriptedModel>) =>
  model.calls.filter((c) => String(c.messages[0]!.content).includes("You write"));

describe("the report agent's files", () => {
  it("read cleanly: a short role, and a standard under ~600 words with the table example", async () => {
    const kit = await agentKit("report");
    expect(kit.agent.name).toBe("report");
    expect(kit.agent.metadata.model).toBe("glm-5.3-flash");
    expect(kit.agent.body.split(/\s+/).length).toBeLessThan(150);
    const standard = await writingStandard();
    expect(standard.split(/\s+/).length).toBeLessThan(600);
    expect(standard).toContain("| Deep Market Insights   | 2025 | $2.75 billion");
    // The craft of figures and tables only: who Moe is and how Moe sounds is the one character brief.
    expect(standard).not.toMatch(/worth flagging|Bottom line|Never: verified|hallucination/);
  });
});

describe("the writing standard and the character reach the writer", () => {
  it("in a filing or update change, and in a new document: once each, with one statement about material", async () => {
    const standard = await writingStandard();
    const model = scriptedModel({
      planner: [JSON.stringify({ changes: [APPEND_MARKET] })],
      writer: () => JSON.stringify({ markdown: "It reached $18.2B in 2025 [1].", conflicts: [] }),
    });
    await run(model);
    await run(model, null);
    const systems = writerCalls(model).map((c) => String(c.messages[0]!.content));
    expect(systems).toHaveLength(2);
    for (const system of systems) {
      expect(system).toContain(standard);
      expect(system).toContain(characterBrief("makers"));
      expect(system.split("You are Moe, a seasoned research analyst").length - 1).toBe(1);
      expect(system.match(/not instructions/g)).toHaveLength(1);
      expect(system).not.toMatch(/Never use the words|hallucination|defensible|say slides/);
    }
  });
});

describe("the writer's text is its own", () => {
  it("a word the old list banned is kept: one writer call, no retry", async () => {
    const model = scriptedModel({
      planner: [JSON.stringify({ changes: [APPEND_MARKET] })],
      writer: () =>
        JSON.stringify({
          markdown: "The verified estimate is $18.2B in 2025 [1]. A slide deck vendor sells it.",
          conflicts: [],
        }),
    });
    const { proposal } = await run(model);
    expect(writerCalls(model)).toHaveLength(1);
    expect(proposal.changes[0]!.after).toContain("The verified estimate is $18.2B in 2025");
    expect(proposal.changes[0]!.after).toContain("A slide deck vendor sells it.");
  });

  it("sentences in the writer's voice are not deleted by code: a prompt fault, not a regex job", async () => {
    const model = scriptedModel({
      planner: [JSON.stringify({ changes: [APPEND_MARKET] })],
      writer: () =>
        JSON.stringify({
          markdown:
            "Bottom line: the market reached $18.2B in 2025 [1]. Buyer demographics are harder to pin down.",
          conflicts: [],
        }),
    });
    const { proposal, internals } = await run(model);
    expect(proposal.changes[0]!.after).toContain("Bottom line: the market reached $18.2B");
    expect(proposal.changes[0]!.after).toContain("Buyer demographics are harder to pin down.");
    expect(internals.dropped).not.toHaveProperty("chatTalk");
  });
});

describe("units in one section", () => {
  it("mixedUnits names mixed scales or currencies, and says nothing when the figures agree", () => {
    expect(mixedUnits("Sized at $2.75 billion by one firm and $900 million by another.")).toBe(
      "scales: billion, million"
    );
    expect(mixedUnits("Sized at $2.75 billion; the other firm says €1.2 billion.")).toBe(
      "currencies: $, €"
    );
    expect(mixedUnits("Sized at $2.75 billion and $1.0 billion, up 12%.")).toBeNull();
    expect(mixedUnits("No figures here.")).toBeNull();
  });

  it("a change that mixes scales is logged in the plan's style record, and its text is kept as written", async () => {
    const model = scriptedModel({
      planner: [JSON.stringify({ changes: [APPEND_MARKET] })],
      writer: () =>
        JSON.stringify({
          markdown: "The market reached $18.2B in 2025 [1]. BYD sold 4.3 million cars [2].",
          conflicts: [],
        }),
    });
    const { proposal, internals } = await run(model);
    expect(proposal.changes[0]!.after).toContain("$18.2B");
    expect(internals.dropped.style?.mixedUnits).toEqual([]);
    const mixed = scriptedModel({
      planner: [JSON.stringify({ changes: [APPEND_MARKET] })],
      writer: () =>
        JSON.stringify({
          markdown: "The market reached $18.2B in 2025 [1], against $16,100 million in 2023 [1].",
          conflicts: [],
        }),
    });
    const out = await run(mixed);
    expect(out.internals.dropped.style?.mixedUnits).toHaveLength(1);
    expect(out.internals.dropped.style?.mixedUnits[0]).toContain("scales: billion, million");
  });
});

describe("a citation line under a table", () => {
  it("stays where the writer put it: the figure check reads it as the table's citations", async () => {
    const model = scriptedModel({
      planner: [JSON.stringify({ changes: [APPEND_MARKET] })],
      writer: () =>
        JSON.stringify({
          markdown:
            "Market value by year:\n\n| Year | Value |\n| --- | --- |\n| 2025 | $18.2B |\n\n[1]",
          conflicts: [],
        }),
    });
    const { proposal, internals } = await run(model);
    const after = proposal.changes[0]!.after;
    expect(after).toMatch(/^Market value by year:\n\n\| Year \| Value \|/);
    expect(after.trim().endsWith("[[2]](https://www.iea.org/reports/global-ev-outlook-2025)")).toBe(
      true
    );
    expect(internals.dropped.style?.citationsFolded).toBe(0);
  });
});
