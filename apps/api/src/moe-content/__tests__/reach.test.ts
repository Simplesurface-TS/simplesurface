/**
 * Every v1 key is wired to a real read site: a sentinel draft of one key, in a bench draft scope, shows up in what Moe
 * composes (compose.ts), and in nothing else's place. Keys read inside a closure or a job runner (the early returns,
 * the quoting note's run.ts choice, the so-far and stale settings) are checked at their getter and
 * by the site's source reading it. The same sentinels as a published snapshot reach the same outputs.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const judged = vi.hoisted(() => {
  for (const k of [
    "MOE_MODEL",
    "VOICE_MODEL",
    "VOICE_CHECK_MODEL",
    "MOE_TIER",
    "MOE_CONTENT_STORE",
  ])
    delete process.env[k];
  return [] as unknown[];
});

vi.mock("../../moe-next/llm.js", async (orig) => ({
  ...((await orig()) as object),
  chatJSON: vi.fn(async (o: { messages: unknown }) => {
    judged.push(o.messages);
    return { data: { results: [] }, calls: [] };
  }),
}));

import {
  BUDGET_TIERS,
  MOE_CONTENT_KEYS,
  MOE_NODES,
  QUICKWIN_KEYS,
  EVAL_SET_KEYS,
  WORKFLOW_KEYS,
  FOUNDER_ALERT_KEYS,
  budgetKeyParts,
  contentKeyMeta,
} from "@simplesurface/shared";
import { sizingFor } from "../../moe-next/plan.js";
// The stored eval sets register their seeds here (rule:evalset.*).
import "../../evals/bench/sets/index.js";

// content/quickwins: the quick wins' keys have their own reach test (quickwins.test.ts).
// Eval sets (golden conversations) are bench content no prompt reads: counted and skipped like the quick wins.
// feat/workflows: the workflow runtime's keys are reach-tested where they act (workflows/__tests__/keys.test.ts), like
// the quick wins'. Founder alerts: the founder's email switches are reach-tested in lib/__tests__/founder-alerts.test.ts.
const QUICKWIN = new Set(
  [...QUICKWIN_KEYS, ...EVAL_SET_KEYS, ...WORKFLOW_KEYS, ...FOUNDER_ALERT_KEYS].map((k) => k.key)
);
import { composeGolden, composeMore } from "./compose.js";
import { marks, sentinelFor, sentinelSnapshot } from "./sentinels.js";
import {
  __clearDeriveMemoForTests,
  content,
  EMPTY_SNAPSHOT,
  registeredDefaults,
  setSnapshot,
  withContentScope,
  type ContentScope,
} from "../store.js";
import {
  budgetFor,
  checkModelFor,
  MODELS,
  modelFor,
  reportBudgetUsd,
  turnAllowanceUsd,
  turnBoundaryUsd,
  type ModelKey,
  type Tier,
  type TierStep,
} from "../../moe-next/models.js";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const source = (rel: string) => fs.readFileSync(path.join(SRC, rel), "utf8");

/** Keys whose site reads them where no fixture reaches: the getter call the site makes, by file. */
const READ_AT_SITE: Record<string, { file: string; reads: string[] }> = {
  "prompt:check.QUOTING_NOTE": { file: "moe-next/run.ts", reads: ["? quotingNote() :"] },
  "setting:voice.sofar_every_ms": {
    file: "routes/moe/orchestrator.ts",
    reads: ["opts.sofarEveryMs ?? sofarEveryMs()", "setInterval(sofarTick, sofarEvery)"],
  },
  "setting:voice.sofar_min_rounds": {
    file: "routes/moe/orchestrator.ts",
    reads: ["const sofarMin = sofarMinRounds();", "latestRound < sofarMin"],
  },
  "setting:jobs.stale_ms": {
    file: "lib/file-jobs.ts",
    reads: [
      "const stale = staleAfterMs();",
      "now - beat <= stale",
      "staleMs = staleAfterMs()",
      "failStaleFileJobs(db, staleAfterMs(), record, charge, releaseHold)",
    ],
  },
};

/** Settings whose effect a test below composes: two voice settings and every budget. */
const BY_BEHAVIOUR = new Set([
  "setting:voice.max_replies",
  "setting:quotes.history_chars",
  ...MOE_CONTENT_KEYS.filter((m) => m.key.startsWith("setting:budget.")).map((m) => m.key),
]);

/** Where a turn reads its budgets: each site must call the store-backed getter, never TIERS or the constant. */
const BUDGET_SITES: Record<string, string[]> = {
  "moe-next/run.ts": [
    "const tierBudget = budgetFor(tier, input.depth);",
    "const boundaryUsd = turnBoundaryUsd(tier);",
    "const reportCeilingUsd = reportBudgetUsd();",
    "reportSpent + spentUsd() >= reportCeilingUsd",
  ],
  "moe-next/plan.ts": ["const b = budgetFor(tier, d);", "const allowed = budgetFor(tier, depth);"],
  "routes/moe/orchestrator.ts": ["tierBudget: budgetFor(tier, plan.depth),"],
  "routes/moe/tiers.ts": ['budgetFor(tier, "deep").minutes'],
  "evals/bench/grade.ts": ["turnAllowanceUsd(input.tier)"],
};

const draftScope = (key: string, value: unknown): ContentScope => ({
  snap: EMPTY_SNAPSHOT,
  drafts: new Map([[key, value]]),
  draftOf: "00000000-0000-4000-8000-000000000001",
});

async function composeAll(): Promise<string> {
  const a = await composeGolden(judged);
  const b = await composeMore();
  return [...Object.values(a), ...Object.values(b)].join("\n");
}

let baseline = "";

describe("reach: every v1 key is read by a site", () => {
  beforeAll(async () => {
    __clearDeriveMemoForTests();
    baseline = await composeAll();
  });
  afterEach(() => {
    setSnapshot(EMPTY_SNAPSHOT);
    __clearDeriveMemoForTests();
  });

  it("the sites define exactly the 150 keys (6 Dec added Cobalt's two panel examples; 6 Dec added Charter's rail hero example; Wave 1 added four slide examples; 23 Nov added the two picture examples; 17 Nov added model:slides_edit.*; 16 Nov D added model:slides_look.*; decks S3 retired prompt:slides.STORYLINE_ROLE; C6 added model:slides_review.*; C4b retired prompt:orchestrator.EARLY_RETURNS; 12 Nov retired the correction round's budgets; 13 Nov added prompt:help.LINES; 16 Nov added the 21 slide examples and model:slides_plan/write/fix.*)", () => {
    expect([...registeredDefaults().keys()].sort()).toEqual(
      MOE_CONTENT_KEYS.map((k) => k.key).sort()
    );
    expect(MOE_CONTENT_KEYS).toHaveLength(150 + QUICKWIN.size);
  });

  it("every key a registry slot reads is defined by a site, and every defined key is a slot's (or unslotted)", () => {
    const defined = new Set(registeredDefaults().keys());
    const slotted = new Set<string>();
    for (const n of MOE_NODES)
      for (const s of n.slots)
        if (s.content)
          for (const k of [s.content.key, ...(s.content.keys ?? [])]) {
            slotted.add(k);
            expect(defined.has(k), `${n.id} slot ${s.id} reads ${k}, which no site defines`).toBe(
              true
            );
          }
    for (const k of defined)
      expect(slotted.has(k) || contentKeyMeta(k)?.unslotted === true, `${k} is in no slot`).toBe(
        true
      );
  });

  for (const meta of MOE_CONTENT_KEYS.filter((m) => !QUICKWIN.has(m.key))) {
    const key = meta.key;
    it(`${key} reaches its output`, async () => {
      const def = registeredDefaults().get(key);
      const value = sentinelFor(key, def);
      const scope = draftScope(key, value);
      await withContentScope(scope, async () => {
        expect(content.get(key)).toEqual(value);
        const text = await composeAll();
        if (meta.value === "model") {
          const [role, tier] = key.slice("model:".length).split(".") as [string, Tier];
          expect(modelFor(tier, role as TierStep)).toBe(value);
          if (role === "check") {
            // The checker reads the pick: against a research model from another lab, it stands.
            const other = (Object.keys(MODELS) as ModelKey[]).find(
              (m) => MODELS[m].lab !== MODELS[value as ModelKey].lab
            )!;
            expect(checkModelFor(tier, other)).toBe(value);
          }
          expect(text).not.toBe(baseline);
          return;
        }
        if (meta.value === "number") {
          // A setting is read where it acts: checked by its behaviour below, or at its site.
          expect(
            BY_BEHAVIOUR.has(key) || !!READ_AT_SITE[key],
            `${key}: no behaviour or site check`
          ).toBe(true);
          return;
        }
        const wanted = marks(key, def);
        expect(wanted.length).toBeGreaterThan(0);
        for (const m of wanted) expect(text, `${key}: ${m} is in no composed output`).toContain(m);
      });
      const site = READ_AT_SITE[key];
      if (site) {
        const code = source(site.file);
        for (const r of site.reads) expect(code, `${site.file} reads ${key} by ${r}`).toContain(r);
      }
    });
  }

  it("the settings composed at their sites follow the store", async () => {
    await withContentScope(draftScope("setting:voice.max_replies", 2), async () => {
      expect((await composeMore())["setting/max-replies"]).toBe("2");
    });
    // 0 turns the replies off.
    await withContentScope(draftScope("setting:voice.max_replies", 0), async () => {
      expect((await composeMore())["setting/max-replies"]).toBe("0");
    });
    await withContentScope(draftScope("setting:quotes.history_chars", 500), async () => {
      expect((await composeMore())["setting/history-quote"]).toBe("499");
    });
  });

  it("every budget key moves what a turn is held to", async () => {
    for (const meta of MOE_CONTENT_KEYS.filter((m) => m.key.startsWith("setting:budget."))) {
      const key = meta.key;
      const def = registeredDefaults().get(key) as number;
      const before = {
        allowance: BUDGET_TIERS.map(turnAllowanceUsd),
        boundary: BUDGET_TIERS.map(turnBoundaryUsd),
        sizing: sizingFor("serious"),
      };
      await withContentScope(draftScope(key, def + 1), async () => {
        const parts = budgetKeyParts(key);
        if (parts) {
          expect(budgetFor(parts.tier, parts.depth)[parts.limit], key).toBe(def + 1);
          // The serious planner states its quick, standard and deep limits (minutes aside).
          if (
            parts.tier === "serious" &&
            ["quick", "standard", "deep"].includes(parts.depth) &&
            parts.limit !== "minutes"
          )
            expect(sizingFor("serious"), key).not.toBe(before.sizing);
          return;
        }
        if (key === "setting:budget.report_ceiling_cents") {
          expect(reportBudgetUsd()).toBe((def + 1) / 100);
          return;
        }
        expect(BUDGET_TIERS.map(turnBoundaryUsd), key).not.toEqual(before.boundary);
        if (!key.endsWith("turn_boundary_pct"))
          expect(BUDGET_TIERS.map(turnAllowanceUsd), key).not.toEqual(before.allowance);
      });
    }
    for (const [file, reads] of Object.entries(BUDGET_SITES)) {
      const code = source(file);
      for (const r of reads) expect(code, `${file} reads its budget by ${r}`).toContain(r);
    }
    for (const file of ["moe-next/run.ts", "moe-next/plan.ts", "routes/moe/tiers.ts"])
      expect(source(file), `${file} reads no budget from TIERS`).not.toMatch(/\.budgets\b/);
    expect(source("moe-next/run.ts")).not.toContain("REPORT_BUDGET_USD)");
  });

  it("a budget read is held to its key's range and a whole number, whatever a draft holds", async () => {
    const drafts = new Map<string, unknown>([
      ["setting:budget.serious.deep.minutes", 600],
      ["setting:budget.serious.deep.rounds", 5_000],
      ["setting:budget.casual.quick.searches", 0],
      ["setting:budget.casual.quick.reads", 2.6],
      ["setting:budget.turn_boundary_pct", 100_000],
      ["setting:budget.report_ceiling_cents", 10_000_000],
      ["setting:budget.serious.turns_per_report", 0],
    ]);
    await withContentScope(
      { snap: EMPTY_SNAPSHOT, drafts, draftOf: "00000000-0000-4000-8000-000000000001" },
      async () => {
        expect(budgetFor("serious", "deep")).toMatchObject({ minutes: 30, rounds: 48 });
        expect(budgetFor("casual", "quick")).toMatchObject({ searches: 1, reads: 3 });
        expect(reportBudgetUsd()).toBe(20);
        // serious: $4 / 1 turn × 1000% = $40 at most, never the draft's unbounded figure.
        expect(turnBoundaryUsd("serious")).toBe(40);
      }
    );
  });

  it("a published snapshot reaches the same outputs as a draft", async () => {
    setSnapshot(sentinelSnapshot());
    __clearDeriveMemoForTests();
    const text = await composeAll();
    for (const [key, def] of registeredDefaults()) {
      if (contentKeyMeta(key)?.value !== "text" || QUICKWIN.has(key)) continue;
      for (const m of marks(key, def)) expect(text, key).toContain(m);
    }
  });
});
