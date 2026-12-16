// workflow:deep-research through L2's real runner, with a scripted model (no network): it parses, it is a bench draft and not a
// seed (Moe does not offer it), the Start card quotes from the bench settings, the sections run with the section brief and gather offered,
// the three checks grade them, and the merge totals the counts. Plus the library case the CEO asked the evals to cover:
// a picked skill changes the outline.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseWorkflowDefinition } from "@simplesurface/shared";

type Call = {
  model: string;
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
};
const calls = vi.hoisted(() => [] as Call[]);
const script = vi.hoisted(() => ({ pick: [] as string[] }));

vi.mock("../../moe-next/llm.js", async (orig) => {
  const real = (await orig()) as object;
  const sys = (c: Call) => String(c.messages[0]?.content ?? "");
  const reply = (c: Call, content: string) => ({
    message: { role: "assistant", content },
    finish: "stop",
    host: "together",
    model: c.model,
    ms: 1,
    inTok: 100,
    cachedTok: 0,
    outTok: 100,
    thinkTok: 0,
    usd: 0.01,
  });
  return {
    ...real,
    chat: vi.fn(async (c: Call) => {
      calls.push(c);
      const s = sys(c);
      if (s.includes("You plan a long research simpledoc")) {
        // The outline follows the guidance it was given: a picked skill that asks for a regulation section gets one.
        const sections = [
          {
            id: "size",
            title: "Market size",
            covers: "units; value",
            figures: ["E2W sales, units, FY2025"],
          },
          { id: "players", title: "Players", covers: "makers; shares" },
          ...(s.includes("ALWAYS-REGULATION")
            ? [{ id: "rules", title: "Regulation", covers: "subsidies" }]
            : []),
        ];
        return reply(
          c,
          JSON.stringify({ title: "India E2W", scope: "India; FY2021-FY2027; INR", sections })
        );
      }
      if (s.includes("You research and write one section")) {
        const item = String(c.messages[1]?.content ?? "");
        const id = /"id": "([a-z-]+)"/.exec(item)?.[1] ?? "x";
        return reply(
          c,
          JSON.stringify({
            id,
            title: id,
            markdown: `Sales were 11.5 lakh units in FY2025 [S1.1]. Exports were 4,200 units [S1.1].\n\n### Not found\n\n- Exports by state`,
            not_found: ["FY2026 forecast"],
          })
        );
      }
      return reply(c, "ok");
    }),
    chatJSON: vi.fn(async (c: Call) => {
      calls.push(c);
      return { data: { skills: script.pick }, calls: [reply(c, "{}")] };
    }),
  };
});

import { runWorkflow } from "../../workflows/runner.js";
import {
  dynamicDefaultsMap,
  EMPTY_SNAPSHOT,
  withContentScope,
  __clearDeriveMemoForTests,
} from "../../moe-content/store.js";
import { addPassage, newEvidence, webSource } from "../../moe-next/evidence.js";
import { DEEP_RESEARCH, DEEP_RESEARCH_ID } from "../workflow.js";
// A bare draft run has no workspace: the eval definition hands the result back to Moe instead of a new document.
import { EVAL_DEFINITION as DRAFT } from "../evals/live.js";
import "../../workflows/keys.js";
import { offeredWorkflows, workflowTools } from "../../workflows/moe-tool.js";
import "../index.js";

const sys = (c: Call) => String(c.messages[0]?.content ?? "");
function evidence() {
  const ev = newEvidence();
  const s = webSource(ev, { url: "https://a.example/e2w", title: "E2W" });
  const page = "Electric two-wheeler sales in FY2025 were 11,50,790 units.";
  ev.setPage(s.id, page, { state: "full", how: "search" });
  addPassage(ev, s, page, { how: "search" });
  return ev;
}

const run = (definition: unknown, more: Partial<Parameters<typeof runWorkflow>[0]> = {}) =>
  runWorkflow({
    workflowId: DEEP_RESEARCH_ID,
    definition,
    input: {
      text: "India's electric two-wheeler market",
      region: "India",
      must_haves: ["E2W sales, units, FY2025"],
    },
    tier: "casual",
    capUsd: 5,
    signal: new AbortController().signal,
    ...more,
  });

beforeEach(() => {
  calls.length = 0;
  script.pick = ["research-coverage"];
});
afterEach(() => __clearDeriveMemoForTests());

describe("workflow:deep-research", () => {
  it("parses, under its id", () => {
    expect(parseWorkflowDefinition(DEEP_RESEARCH)).toMatchObject({ ok: true });
  });

  it("stops at the Start card with the quote from the bench settings, then runs, checks and merges every section", async () => {
    const ev = evidence();
    const offer = await run(DRAFT, { evidence: ev });
    expect(offer.status).toBe("waiting");
    expect(offer.state.offer).toMatchObject({ items: 2, estimateUsd: 0.44, seconds: 240 });
    // The outline helper picked from the library and was given the starter skill's body.
    const outlineCall = calls.find((c) => sys(c).includes("You plan a long research simpledoc"))!;
    expect(sys(outlineCall)).toContain("A research document is useful");
    expect(outlineCall.tools ?? []).toEqual([]);

    const done = await run(DRAFT, { evidence: ev, state: offer.state, phase: "run" });
    expect(done.status).toBe("done");
    const sectionCalls = calls.filter((c) => sys(c).includes("You research and write one section"));
    expect(sectionCalls).toHaveLength(2);
    expect(new Set(sectionCalls[0]!.tools!.map((t) => t.function.name))).toEqual(
      new Set(["gather", "read", "calculate"])
    );
    const merged = done.state.steps.merged!.output as {
      items: { key: string; value: { markdown: string; not_found: string[] } }[];
      totals: Record<string, number>;
    };
    expect(merged.items.map((i) => i.key)).toEqual(["size", "players"]);
    expect(merged.items[0]!.value.markdown).not.toContain("Not found");
    expect(merged.items[0]!.value.not_found).toEqual(["FY2026 forecast", "Exports by state"]);
    // Per section: two numbers (one on its page, one not), two not found, one source; summed over the two.
    expect(merged.totals).toEqual({
      numbers: 4,
      found: 2,
      check_this: 2,
      not_found: 4,
      sources: 2,
    });
  });

  it("the new simpledoc is named after the outline; what was not found goes to Moe, never on its face", async () => {
    const ev = evidence();
    const newDocument = vi.fn(async (title: string, _md: string) => ({ documentId: "d1", title }));
    const place = { userId: "u", workspaceId: "w", threadId: "t", writers: { newDocument } };
    const offer = await run(DEEP_RESEARCH, { evidence: ev, place });
    const done = await run(DEEP_RESEARCH, {
      evidence: ev,
      place,
      state: offer.state,
      phase: "run",
    });
    expect(done.status).toBe("done");
    expect(newDocument).toHaveBeenCalledTimes(1);
    const [title, markdown] = newDocument.mock.calls[0]!;
    expect(title).toBe("India E2W");
    expect(markdown).not.toMatch(/not found|FY2026 forecast|Exports by state/i);
    expect((done.result as { text: string }).text).toMatch(/FY2026 forecast; Exports by state/);
  });

  it("is not offered to Moe by default (a bench draft, not a seed); a draft of it offers it, and the run does not need it published", async () => {
    const tools = () =>
      workflowTools({ tier: "casual" })({ trace: [], leftUsd: () => 5 }).specs.map(
        (t) => t.function.name
      );
    // Nothing published and no draft: deep research is not in Moe's tool list, in either tier.
    expect(dynamicDefaultsMap().has("workflow:deep-research")).toBe(false);
    expect(tools()).not.toContain("research_deeply");
    expect(offeredWorkflows("serious").map((w) => w.id)).not.toContain("deep-research");
    // The admin's draft of it (the bench chat) is offered; the coordinator publishes the same definition.
    const draft = new Map<string, unknown>([["workflow:deep-research", DEEP_RESEARCH]]);
    withContentScope({ snap: EMPTY_SNAPSHOT, drafts: draft, draftOf: "admin" }, () =>
      expect(tools()).toContain("research_deeply")
    );
    // The bench's evals and the CLI run the definition directly, published or not.
    expect((await run(DEEP_RESEARCH, { evidence: evidence() })).status).toBe("waiting");
  });

  it("a picked library skill changes the outline", async () => {
    const custom = new Map<string, unknown>([
      [
        "library:regulation-first",
        {
          when: "Questions where regulation drives the market",
          body: "ALWAYS-REGULATION: give regulation its own section.",
          tags: ["outline"],
        },
      ],
    ]);
    const scoped = <T>(fn: () => Promise<T>) =>
      withContentScope({ snap: EMPTY_SNAPSHOT, drafts: custom, draftOf: "admin" }, fn);
    script.pick = ["research-coverage"];
    const plain = await scoped(() => run(DRAFT, { evidence: evidence() }));
    script.pick = ["regulation-first"];
    const picked = await scoped(() => run(DRAFT, { evidence: evidence() }));
    expect(plain.state.offer?.items).toBe(2);
    expect(picked.state.offer?.items).toBe(3);
    expect(
      (picked.state.steps.outline!.output as { sections: { id: string }[] }).sections.map(
        (s) => s.id
      )
    ).toContain("rules");
    expect(picked.state.steps.outline!.skills).toEqual(["regulation-first"]);
  });
});
