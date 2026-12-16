/**
 * A helper's model per tier: a bench key `model:<role>.<tier>` when one is defined, else a tier role, else a model key,
 * else the tier's research model. And the source-quality lookup is loaded once per run and reaches every helper.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ tiers: [] as unknown[] }));
vi.mock("../../moe-next/run.js", async (orig) => ({
  ...((await orig()) as object),
  runAgentTurn: vi.fn(async (input: { sourceTier?: unknown }) => {
    seen.tiers.push(input.sourceTier);
    return { answer: "done", claims: [], activity: [], trace: [], usd: 0, ms: 0 };
  }),
}));

import { helperModel } from "../helper.js";
import { runWorkflow } from "../runner.js";
import { MODELS, modelFor, type ModelKey } from "../../moe-next/models.js";
import {
  EMPTY_SNAPSHOT,
  __unregisterForTests,
  defineModel,
  withContentScope,
} from "../../moe-content/store.js";
import "../keys.js";

afterEach(() => {
  __unregisterForTests("model:deep.write.casual");
  seen.tiers.length = 0;
});

describe("a helper's model", () => {
  it("takes the bench's per-tier key for its role, then a tier role, a model key, else the research model", () => {
    const other = (Object.keys(MODELS) as ModelKey[]).find(
      (m) => m !== modelFor("casual", "research")
    )!;
    expect(helperModel("casual", "deep.write")).toBe(modelFor("casual", "research"));
    defineModel("model:deep.write.casual", other);
    expect(helperModel("casual", "deep.write")).toBe(other);
    // The serious tier has no key for it: its research model.
    expect(helperModel("serious", "deep.write")).toBe(modelFor("serious", "research"));
    const third = (Object.keys(MODELS) as ModelKey[]).find((m) => m !== other)!;
    const drafted = withContentScope(
      { snap: EMPTY_SNAPSHOT, drafts: new Map([["model:deep.write.casual", third]]), draftOf: "a" },
      () => helperModel("casual", "deep.write")
    );
    expect(drafted).toBe(third);
    expect(helperModel("casual", "planner")).toBe(modelFor("casual", "planner"));
    expect(helperModel("casual", other)).toBe(other);
  });
});

describe("the source-quality lookup", () => {
  it("is loaded once per run and handed to every helper", async () => {
    const lookup = () => "standard" as const;
    const load = vi.fn(async () => lookup);
    const out = await runWorkflow({
      workflowId: "x",
      definition: {
        title: "x",
        tool: { name: "x_tool", description: "x" },
        input: "question",
        mode: "turn",
        steps: [
          { id: "a", block: "helper", helper: { brief: "A" } },
          { id: "b", block: "helper", helper: { brief: "B" } },
        ],
      },
      input: { text: "q" },
      tier: "casual",
      capUsd: 1,
      signal: new AbortController().signal,
      sourceTiers: load,
    });
    expect(out.status).toBe("done");
    expect(load).toHaveBeenCalledTimes(1);
    expect(seen.tiers).toEqual([lookup, lookup]);
  });
});
