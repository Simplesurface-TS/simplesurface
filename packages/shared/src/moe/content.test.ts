import { describe, expect, it } from "vitest";
import {
  BUDGET_DEPTHS,
  BUDGET_LIMITS,
  BUDGET_TIERS,
  ContentKeySchema,
  MONEY_KEY_LIST,
  MOE_CONTENT_KEYS,
  budgetKey,
  budgetKeyParts,
  evalCostDiff,
  turnBoundaryUsdOf,
  PublishBodySchema,
  SaveDraftBodySchema,
  contentKeyMeta,
  contentKindOf,
  EVAL_SET_KEYS,
} from "./content.js";
import { QUICKWIN_KEYS } from "./quickwins/index.js";
import { WORKFLOW_KEYS } from "./workflow.js";
import { FOUNDER_ALERT_KEYS } from "./founder-alerts.js";

describe("MOE_CONTENT_KEYS", () => {
  it("holds the 150 v1 + budget keys: 54 skills (the slide theme is the 24th, then 30 slide examples), 26 prompts, 1 copy, 26 models, 43 settings", () => {
    // decks S3: prompt:slides.STORYLINE_ROLE retired (a deck is planned from its agreed outline).
    // C4b: prompt:orchestrator.EARLY_RETURNS retired (make_file no longer refuses by word pattern).
    // C6: model:slides_review.casual / .serious added (the design check's pick).
    // 12 Nov: the correction round's eight budget keys retired (setting:budget.<tier>.correction.*) with the round.
    // content/quickwins: the quick wins' keys are counted on their own (quickwins.test.ts), and so are the eval sets';
    // feat/workflows: so are the workflow runtime's (apps/api/src/workflows/__tests__/keys.test.ts).
    // 13 Nov: prompt:help.LINES added (what read_help hands back besides the page).
    // 16 Nov (simpleslides step B): the 21 slide examples and model:slides_plan/slides_write/slides_fix.* added.
    // 16 Nov (simpleslides step D): model:slides_look.* added (the HTML deck's eyes).
    // 17 Nov: model:slides_edit.* added (the HTML deck's editor).
    // 23 Nov: the two picture examples added (example-text-picture, example-cover-picture).
    // Founder alerts (23 Nov): the founder's email switches are counted on their own too.
    // Wave 1 (4 Dec): four examples added (example-hero-number, -section-divider, -statement, -two-column).
    // fix-charter-charts (6 Dec): example-hero-exhibit-rail added (Charter's own hero example).
    // W3-A (w3a-2, 6 Dec): example-hero-exhibit-panel and example-key-figures-panel added (Cobalt's own).
    const qw = new Set(
      [...QUICKWIN_KEYS, ...EVAL_SET_KEYS, ...WORKFLOW_KEYS, ...FOUNDER_ALERT_KEYS].map(
        (k) => k.key
      )
    );
    const v1 = MOE_CONTENT_KEYS.filter((m) => !qw.has(m.key));
    expect(v1).toHaveLength(150);
    const count = (k: string) => v1.filter((m) => m.kind === k).length;
    expect([
      count("skill"),
      count("prompt"),
      count("copy"),
      count("model"),
      count("setting"),
    ]).toEqual([54, 26, 1, 26, 43]);
    expect(count("rule")).toBe(0);
  });

  it("every key is unique, well formed and of its prefix's kind", () => {
    const keys = MOE_CONTENT_KEYS.map((m) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const m of MOE_CONTENT_KEYS) {
      expect(ContentKeySchema.safeParse(m.key).success, m.key).toBe(true);
      expect(contentKindOf(m.key)).toBe(m.kind);
    }
  });

  it("every setting has a range and step that hold its default's place", () => {
    for (const m of MOE_CONTENT_KEYS.filter((x) => x.kind === "setting")) {
      expect(m.value).toBe("number");
      expect(typeof m.min).toBe("number");
      expect(typeof m.max).toBe("number");
      expect(m.step).toBeGreaterThan(0);
    }
  });

  it("the open-offer note keeps its lines and the button's name as placeholders", () => {
    // content/quickwins: the button's name is one key (copy:files.BUTTON_NAME), filled into the note.
    expect(contentKeyMeta("prompt:briefing.OPEN_OFFERS")).toMatchObject({
      placeholders: ["lines", "button"],
    });
    expect(contentKeyMeta("prompt:briefing.OPEN_OFFERS")?.anchors).toBeUndefined();
  });

  it("list and table prompts are typed", () => {
    expect(contentKeyMeta("prompt:slides.SLIDE_RULES")?.value).toBe("list");
    expect(contentKeyMeta("prompt:tools.SPECS")?.value).toBe("table");
    expect(contentKeyMeta("prompt:agent.MOE_ROLE")?.value).toBe("text");
  });
});

describe("budget keys", () => {
  it("a research limit per tier × depth × limit, and the 6 money keys", () => {
    for (const t of BUDGET_TIERS)
      for (const d of BUDGET_DEPTHS)
        for (const l of BUDGET_LIMITS) {
          const k = budgetKey(t, d, l);
          expect(contentKeyMeta(k)?.kind, k).toBe("setting");
          expect(budgetKeyParts(k)).toEqual({ tier: t, depth: d, limit: l });
        }
    expect(MONEY_KEY_LIST).toHaveLength(6);
    for (const k of MONEY_KEY_LIST) expect(contentKeyMeta(k)?.unslotted, k).toBe(false);
    expect(budgetKeyParts("setting:jobs.stale_ms")).toBeNull();
  });

  it("the turn boundary from its inputs equals today's, to the last bit", () => {
    // models.ts before the store: capUsd / TURNS_PER_REPORT × TURN_BOUNDARY_FACTOR.
    expect(turnBoundaryUsdOf(100, 8, 200)).toBe((1.0 / 8) * 2);
    expect(turnBoundaryUsdOf(400, 12, 200)).toBe((4.0 / 12) * 2);
  });
});

describe("evalCostDiff", () => {
  const plan = [
    {
      sourceRunId: "r",
      tier: "casual",
      messages: ["a", "b"],
      gradeTurns: [0, 1],
      recorded: { "0": { roundId: "x", reply: "", usd: 0.05 }, "1": { roundId: "y", reply: "" } },
    },
  ];
  it("pairs draft and live per turn; totals only over turns both arms ran", () => {
    const d = evalCostDiff("both", plan, [
      { arm: "draft", item: 0, turn: 0, usd: 0.12 },
      { arm: "live", item: 0, turn: 0, usd: 0.1 },
      { arm: "draft", item: 0, turn: 1, usd: 0.3 },
    ]);
    expect(d.against).toBe("live");
    expect(d.turns).toEqual([
      { item: 0, turn: 0, draft: 0.12, live: 0.1, deltaUsd: 0.02 },
      { item: 0, turn: 1, draft: 0.3, live: null, deltaUsd: null },
    ]);
    expect(d).toMatchObject({ paired: 1, draftUsd: 0.12, liveUsd: 0.1, deltaUsd: 0.02 });
  });
  it("leaves out a turn that did not run on its arm's content", () => {
    const d = evalCostDiff("both", plan, [
      { arm: "draft", item: 0, turn: 0, usd: 0.5, draftApplied: false },
      { arm: "live", item: 0, turn: 0, usd: 0.1, draftApplied: false },
      { arm: "draft", item: 0, turn: 1, usd: 0.3, draftApplied: true },
      { arm: "live", item: 0, turn: 1, usd: 0.2, draftApplied: true },
    ]);
    expect(d.turns.map((t) => t.deltaUsd)).toEqual([null, null]);
    expect(d.paired).toBe(0);
  });

  it("vs_recording compares with the recorded turn's cost, when the plan has it", () => {
    const d = evalCostDiff("vs_recording", plan, [
      { arm: "draft", item: 0, turn: 0, usd: 0.03 },
      { arm: "draft", item: 0, turn: 1, usd: 0.04 },
    ]);
    expect(d.against).toBe("recording");
    expect(d.turns.map((t) => t.deltaUsd)).toEqual([-0.02, null]);
    expect(d).toMatchObject({ paired: 1, deltaUsd: -0.02 });
  });
});

describe("bodies", () => {
  it("a draft is a value or a reset", () => {
    expect(SaveDraftBodySchema.safeParse({ value: "x" }).success).toBe(true);
    expect(SaveDraftBodySchema.safeParse({ reset: true }).success).toBe(true);
    expect(SaveDraftBodySchema.safeParse({}).success).toBe(false);
  });
  it("publish defaults the note", () => {
    expect(PublishBodySchema.parse({ expectedVersion: 0 }).note).toBe("");
  });
});
