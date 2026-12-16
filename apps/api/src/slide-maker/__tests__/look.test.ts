/**
 * Decks S5: one look carried through. A deck carries the id of its look (SlidePlan.look) from the offer to the plan to
 * every later edit; there is one look, "classic" (the theme skill, theme.test pins it), and an id nothing knows draws
 * classic. No model, no cost beyond the fake one.
 */
import { describe, expect, it } from "vitest";
import { changeSlides } from "../../document-agents/pptx.js";
import type { AgentDeps } from "../../document-agents/types.js";
import { readFacts } from "../facts.js";
import { pagesOf } from "../make.js";
import { planOf, withPlan } from "../plan-file.js";
import { lookOf, slideTheme } from "../theme.js";
import type { SlidePlan } from "../types.js";
import { fakeModel, makeDeck, sampleFacts } from "./fake-model.js";

const DATE = "13 October 2026";
const FILE = "00000000-0000-4000-8000-00000000f11e";
const deps = () => ({ model: fakeModel().model, signal: new AbortController().signal });

describe("the look a deck is drawn in", () => {
  it("is classic when none is named, and an id nothing knows draws classic", () => {
    expect(lookOf(undefined)).toBe("classic");
    expect(lookOf(null)).toBe("classic");
    expect(lookOf("classic")).toBe("classic");
    expect(lookOf("zzz")).toBe("classic");
    expect(lookOf("toString")).toBe("classic");
    expect(slideTheme("zzz")).toEqual(slideTheme("classic"));
    expect(slideTheme("classic")).toEqual(slideTheme());
  });

  it("is on the plan when a deck is made, and travels with the plan inside the file", async () => {
    const made = await makeDeck(sampleFacts(), { pages: 4, date: DATE, look: "classic" }, deps());
    expect(made.plan.look).toBe("classic");
    const unnamed = await makeDeck(sampleFacts(), { pages: 4, date: DATE }, deps());
    expect(unnamed.plan.look).toBe("classic");
    const unknown = await makeDeck(sampleFacts(), { pages: 4, date: DATE, look: "zzz" }, deps());
    expect(unknown.plan.look).toBe("classic");
    const file = withPlan(made.pptx, { plan: made.plan, facts: sampleFacts() });
    expect(planOf(file)?.plan.look).toBe("classic");
  });

  it("draws every page the same in an unknown look as in classic", async () => {
    const made = await makeDeck(sampleFacts(), { pages: 4, date: DATE }, deps());
    const facts = readFacts(sampleFacts());
    const strange = { ...made.plan, look: "zzz" } as unknown as SlidePlan;
    const old: SlidePlan = { ...made.plan };
    delete old.look;
    expect(pagesOf(strange, facts)).toEqual(pagesOf(made.plan, facts));
    expect(pagesOf(old, facts)).toEqual(pagesOf(made.plan, facts));
  });

  it("is kept by a change to one slide, and a plan saved before it is classic from then on", async () => {
    const made = await makeDeck(sampleFacts(), { pages: 5, date: DATE }, deps());
    const old: SlidePlan = { ...made.plan };
    delete old.look;
    const moe = withPlan(made.pptx, { plan: old, facts: sampleFacts() });
    expect(planOf(moe)?.plan.look).toBeUndefined();
    const res = await changeSlides(
      { fileId: FILE, changes: [{ slide: 3, change: "Say it more plainly" }] },
      {
        onStep: () => {},
        onSpend: () => {},
        signal: new AbortController().signal,
        model: fakeModel().model,
        readDocument: async () => moe,
        readVersions: async () => [],
      } satisfies Partial<AgentDeps> as AgentDeps
    );
    expect(planOf(res.bytes)?.plan.look).toBe("classic");
  });
});
