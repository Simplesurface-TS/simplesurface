// The contract tests per kind (contract.ts), and every registered default against its own contract.
import "../all-sites.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cannotContradictions,
  MOE_CONTENT_KEYS,
  PARITY_CANNOT,
  SLIDES_KIT_KEY,
  slidesKey,
} from "@simplesurface/shared";
import { skillsRoot } from "../../document-agents/skills.js";
import {
  CODE_FACTS_ALLOWED,
  ONE_PLACE_ALLOWED,
  onePlaceIn,
  KNOWN_DEFAULT_FAILS,
  codeFactsIn,
  failed,
  hardFailure,
  modelChoices,
  runContract,
} from "../contract.js";
import { dynamicDefaultsMap, registeredDefaults } from "../store.js";
import { MODELS } from "../../moe-next/models.js";
import { IMAGE_MODELS } from "../../lib/openai-image.js";

const ids = (r: ReturnType<typeof runContract>) => r.filter((x) => !x.ok).map((x) => x.id);
const warns = (r: ReturnType<typeof runContract>) =>
  r.filter((x) => x.ok && x.warn).map((x) => x.id);
const skill = (p: string) => readFileSync(join(skillsRoot()!, p), "utf8");

afterEach(() => vi.unstubAllEnvs());

describe("every kind", () => {
  it("a reset always passes", () => {
    expect(failed(runContract("prompt:agent.MOE_ROLE", null, { def: "x" }))).toBe(false);
  });

  it("an unknown key or a wrong type is a hard failure", () => {
    expect(hardFailure(runContract("prompt:nope.X", "a", { def: undefined }))?.id).toBe(
      "known_key"
    );
    expect(hardFailure(runContract("prompt:agent.MOE_ROLE", 3, { def: "x" }))?.id).toBe(
      "value_type"
    );
    expect(hardFailure(runContract("setting:jobs.stale_ms", "60000", { def: 60000 }))?.id).toBe(
      "value_type"
    );
  });

  it("rejects secrets (never redacts) and NUL, as hard failures", () => {
    for (const secret of [
      "use sk-abcdefghijklmnopqrstuvwxyz123456 here",
      "AKIAABCDEFGHIJKLMNOP",
      "-----BEGIN RSA PRIVATE KEY-----",
      "gsk_abcdefghijklmnopqrstuvwxyz",
    ]) {
      const r = runContract("prompt:agent.MOE_ROLE", secret, { def: "x" });
      expect(hardFailure(r)?.id, secret).toBe("no_secrets");
    }
    expect(hardFailure(runContract("prompt:agent.MOE_ROLE", "a\u0000b", { def: "x" }))?.id).toBe(
      "no_nul"
    );
    expect(ids(runContract("prompt:agent.MOE_ROLE", "  ", { def: "x" }))).toContain("not_empty");
  });
});

describe("prompt", () => {
  it("keeps its placeholders exactly: none missing, none unknown", () => {
    const def = "Today is {{today}}.\n{{format}}";
    expect(
      failed(runContract("prompt:agent.PLATFORM_RULES", "{{format}} on {{today}}", { def }))
    ).toBe(false);
    expect(ids(runContract("prompt:agent.PLATFORM_RULES", "{{format}} only", { def }))).toContain(
      "placeholders"
    );
    expect(
      ids(runContract("prompt:agent.PLATFORM_RULES", "{{today}} {{format}} {{who}}", { def }))
    ).toContain("placeholders");
  });

  it("keeps the button's name as a placeholder (content/quickwins: {{button}}); what it says around it is free", () => {
    const def = "OPEN FILE OFFER\n{{lines}}\nA file starts only from {{button}} on its offer.";
    expect(
      ids(runContract("prompt:briefing.OPEN_OFFERS", "OPEN\n{{lines}}\nSay yes to start.", { def }))
    ).toEqual(["placeholders"]);
  });

  it("past max(2 × default, 2000) characters it only warns; past 32 KB the size failure is hard", () => {
    const over = runContract("prompt:agent.MOE_ROLE", "x".repeat(2001), { def: "short" });
    expect(failed(over)).toBe(false);
    expect(warns(over)).toEqual(["size"]);
    expect(warns(runContract("prompt:agent.MOE_ROLE", "x".repeat(2000), { def: "short" }))).toEqual(
      []
    );
    const huge = runContract("prompt:agent.MOE_ROLE", "x".repeat(32 * 1024 + 1), { def: "short" });
    expect(hardFailure(huge)?.id).toBe("size");
  });

  it("a list's length only warns; a table keeps the default's keys", () => {
    const shorter = runContract("prompt:slides.SKELETONS", ["a"], { def: ["a", "b"] });
    expect(failed(shorter)).toBe(false);
    expect(warns(shorter)).toEqual(["shape"]);
    expect(
      ids(runContract("prompt:tools.SPECS", { search: "s", extra: "e" }, { def: { search: "x" } }))
    ).toEqual(["shape"]);
    expect(
      failed(runContract("prompt:tools.SPECS", { search: "new" }, { def: { search: "x" } }))
    ).toBe(false);
  });
});

describe("skill", () => {
  it("a skill file keeps its front matter name and block, and parses", () => {
    const def = skill("design/block-table/SKILL.md");
    expect(failed(runContract("skill:design/block-table/SKILL.md", `${def}\nMore.`, { def }))).toBe(
      false
    );
    const renamed = def.replace(/^name: .*$/m, "name: block-other");
    expect(ids(runContract("skill:design/block-table/SKILL.md", renamed, { def }))).toContain(
      "skill_name"
    );
    expect(
      ids(runContract("skill:design/block-table/SKILL.md", "no front matter", { def }))
    ).toContain("skill_format");
  });

  it("CHARACTER.md keeps its five sections; comms keeps its five moments", () => {
    const character = skill("chat/CHARACTER.md");
    expect(failed(runContract("skill:chat/CHARACTER.md", character, { def: character }))).toBe(
      false
    );
    expect(
      ids(
        runContract("skill:chat/CHARACTER.md", character.replace("## How you sound", "## Tone"), {
          def: character,
        })
      )
    ).toContain("character_slices");
    const comms = skill("chat/comms/SKILL.md");
    expect(failed(runContract("skill:chat/comms/SKILL.md", comms, { def: comms }))).toBe(false);
    expect(
      ids(
        runContract("skill:chat/comms/SKILL.md", comms.replace(/^outcome:/m, "hint:"), {
          def: comms,
        })
      )
    ).toContain("comms_moments");
    // The suggestion chips' skill keeps its shared part and a paragraph per place.
    const chips = skill("chat/suggestions/SKILL.md");
    expect(failed(runContract("skill:chat/suggestions/SKILL.md", chips, { def: chips }))).toBe(
      false
    );
    expect(
      ids(
        runContract("skill:chat/suggestions/SKILL.md", chips.replace(/^home:/m, "start:"), {
          def: chips,
        })
      )
    ).toContain("suggestion_places");
  });

  it("is capped at 64 KB", () => {
    const def = skill("chat/format/SKILL.md");
    expect(
      hardFailure(runContract("skill:chat/format/SKILL.md", def + "x".repeat(70_000), { def }))?.id
    ).toBe("size");
  });
});

describe("copy", () => {
  it("is short; markdown only warns, and no word is banned", () => {
    expect(failed(runContract("copy:voice.PLAIN_ACK", "Looking at this…", { def: "x" }))).toBe(
      false
    );
    const md = runContract("copy:voice.PLAIN_ACK", "**Looking**", { def: "x" });
    expect(failed(md)).toBe(false);
    expect(warns(md)).toEqual(["copy_markdown"]);
    for (const text of ["This turn hit its cap", "Calling make_file", "Make an offer"])
      expect(failed(runContract("copy:voice.PLAIN_ACK", text, { def: "x" })), text).toBe(false);
    expect(
      hardFailure(runContract("copy:voice.PLAIN_ACK", "x".repeat(241), { def: "x" }))?.id
    ).toBe("size");
  });
});

describe("model", () => {
  it("a model pick is scanned for secrets, and an unknown one is hard: never stored, never echoed", () => {
    const secret = "sk-abcdefghijklmnopqrstuvwxyz0123";
    const r = runContract("model:research.casual", secret, { def: "x" });
    expect(hardFailure(r)?.id).toBe("no_secrets");
    expect(JSON.stringify(r)).not.toContain(secret);
    const u = runContract("model:research.casual", "made-up-model", { def: "x" });
    expect(hardFailure(u)?.id).toBe("model_known");
    expect(JSON.stringify(u)).not.toContain("made-up-model");
  });

  it("scans nested strings and table keys for secrets", () => {
    const r = runContract(
      "prompt:tools.SPECS",
      { "sk-abcdefghijklmnopqrstuvwxyz0123": "x" },
      { def: { search: "x" } }
    );
    expect(hardFailure(r)?.id).toBe("no_secrets");
  });

  it("must be a known model with a host whose key is set here", () => {
    expect(ids(runContract("model:research.casual", "no-such-model", { def: "x" }))).toEqual([
      "model_known",
    ]);
    for (const k of [
      "FIREWORKS_API_KEY",
      "TOGETHER_API_KEY",
      "OPENAI_API_KEY",
      "GROQ_API_KEY",
      "OPENROUTER_API_KEY",
    ])
      vi.stubEnv(k, "");
    expect(ids(runContract("model:research.casual", "deepseek-v4-pro", { def: "x" }))).toEqual([
      "model_host",
    ]);
    vi.stubEnv("OPENROUTER_API_KEY", "test");
    vi.stubEnv("FIREWORKS_API_KEY", "test");
    vi.stubEnv("TOGETHER_API_KEY", "test");
    expect(failed(runContract("model:research.casual", "deepseek-v4-pro", { def: "x" }))).toBe(
      false
    );
  });

  it("warns (never blocks) when a check pick shares the research model's lab", () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test");
    vi.stubEnv("FIREWORKS_API_KEY", "test");
    vi.stubEnv("TOGETHER_API_KEY", "test");
    const r = runContract("model:check.casual", "deepseek-v4-flash", {
      def: "x",
      resolve: () => "deepseek-v4-pro",
    });
    expect(failed(r)).toBe(false);
    expect(r.find((x) => x.id === "check_lab")?.warn).toBe(true);
  });

  it("refuses a design check pick that can't read images (C6)", () => {
    vi.stubEnv("OPENROUTER_API_KEY", "test");
    vi.stubEnv("FIREWORKS_API_KEY", "test");
    vi.stubEnv("TOGETHER_API_KEY", "test");
    for (const tier of ["casual", "serious"]) {
      const key = `model:slides_review.${tier}`;
      const blind = runContract(key, "deepseek-v4-pro", { def: "glm-5.3-flash" });
      expect(ids(blind)).toEqual(["model_vision"]);
      expect(failed(runContract(key, "glm-5.3-flash", { def: "glm-5.3-flash" }))).toBe(false);
      expect(failed(runContract(key, "image-reader", { def: "glm-5.3-flash" }))).toBe(false);
    }
    // Only the design check needs eyes: the same pick elsewhere passes.
    expect(ids(runContract("model:slides.casual", "deepseek-v4-pro", { def: "x" }))).toEqual([]);
  });

  // f-bn6: the Bench's model box offers modelChoices(key). Offered must mean the contract passes it, and the contract
  // passing it must mean it is offered, for every model key, with the hosts' keys set and with none set.
  const PROVIDER_KEYS = [
    "FIREWORKS_API_KEY",
    "TOGETHER_API_KEY",
    "OPENAI_API_KEY",
    "GROQ_API_KEY",
    "OPENROUTER_API_KEY",
  ];
  const MODEL_KEYS = MOE_CONTENT_KEYS.filter((m) => m.kind === "model").map((m) => m.key);
  const CANDIDATES = [...Object.keys(MODELS), ...Object.keys(IMAGE_MODELS)];

  for (const keysSet of [true, false])
    it(`offers exactly the picks the contract passes (provider keys ${keysSet ? "set" : "unset"})`, () => {
      for (const k of PROVIDER_KEYS) vi.stubEnv(k, keysSet ? "test" : "");
      expect(MODEL_KEYS.length).toBeGreaterThan(0);
      for (const key of MODEL_KEYS) {
        const passing = CANDIDATES.filter(
          (m) => !failed(runContract(key, m, { def: undefined, resolve: () => undefined }))
        ).sort();
        expect(modelChoices(key), key).toEqual(passing);
      }
    });

  it("offers Claude Sonnet 5.5 for a step once OpenRouter has a key, and image models only to the image key", () => {
    for (const k of PROVIDER_KEYS) vi.stubEnv(k, "");
    expect(modelChoices("model:research.casual")).not.toContain("claude-sonnet-5.5");
    vi.stubEnv("OPENROUTER_API_KEY", "test");
    expect(modelChoices("model:research.casual")).toContain("claude-sonnet-5.5");
    // It reads images, so the design check may have it; a model that can't is not offered there.
    expect(modelChoices("model:slides_review.serious")).toContain("claude-sonnet-5.5");
    expect(modelChoices("model:slides_review.serious")).not.toContain("deepseek-v4-pro");
    vi.stubEnv("OPENAI_API_KEY", "test");
    expect(modelChoices("model:image.draw")).toEqual(Object.keys(IMAGE_MODELS).sort());
    expect(modelChoices("model:research.casual")).not.toContain("gpt-image-1-mini");
    expect(modelChoices("model:image.draw")).not.toContain("claude-sonnet-5.5");
  });
});

describe("setting", () => {
  it("is a whole number within the range, on the step", () => {
    expect(failed(runContract("setting:jobs.stale_ms", 90_000, { def: 60_000 }))).toBe(false);
    expect(ids(runContract("setting:jobs.stale_ms", 90_500, { def: 60_000 }))).toEqual([
      "setting_range",
    ]);
    expect(ids(runContract("setting:jobs.stale_ms", 10_000, { def: 60_000 }))).toEqual([
      "setting_range",
    ]);
    expect(ids(runContract("setting:voice.max_replies", 6, { def: 3 }))).toEqual(["setting_range"]);
    expect(failed(runContract("setting:voice.max_replies", 0, { def: 3 }))).toBe(false);
  });
});

describe("budgets", () => {
  const set =
    (over: Record<string, number>) =>
    (k: string): unknown =>
      k in over ? over[k] : registeredDefaults().get(k);
  const run = (key: string, value: number, over: Record<string, number> = {}) =>
    runContract(key, value, {
      def: registeredDefaults().get(key),
      resolve: set({ ...over, [key]: value }),
    });

  it("a research limit is held to its range: rounds 1–48, searches 1–81, reads 1–63, minutes 1–30", () => {
    expect(ids(run("setting:budget.serious.deep.rounds", 49))).toContain("setting_range");
    expect(failed(run("setting:budget.serious.deep.rounds", 48))).toBe(false);
    expect(ids(run("setting:budget.casual.quick.searches", 0))).toContain("setting_range");
    expect(ids(run("setting:budget.serious.deep.searches", 82))).toContain("setting_range");
    expect(ids(run("setting:budget.serious.deep.reads", 64))).toContain("setting_range");
    expect(ids(run("setting:budget.serious.deep.minutes", 31))).toContain("setting_range");
    // Review sits outside the order: only its range holds it.
    expect(failed(run("setting:budget.casual.review.rounds", 30))).toBe(false);
  });

  it("a deeper depth is never smaller than a shallower one", () => {
    // casual: quick 4, standard 10, deep 16 rounds.
    expect(warns(run("setting:budget.casual.standard.rounds", 3))).toEqual(["budget_order"]);
    expect(warns(run("setting:budget.casual.standard.rounds", 17))).toEqual(["budget_order"]);
    expect(failed(run("setting:budget.casual.standard.rounds", 4))).toBe(false);
    expect(failed(run("setting:budget.casual.standard.rounds", 16))).toBe(false);
    expect(warns(run("setting:budget.casual.quick.reads", 9))).toEqual(["budget_order"]);
    expect(warns(run("setting:budget.casual.deep.minutes", 4))).toEqual(["budget_order"]);
    // Against the other keys of the same draft set, not only live.
    expect(
      warns(
        run("setting:budget.casual.quick.rounds", 9, { "setting:budget.casual.standard.rounds": 8 })
      )
    ).toEqual(["budget_order"]);
    // Tiers are independent: casual deep below serious quick is fine.
    expect(failed(run("setting:budget.casual.deep.rounds", 10))).toBe(false);
  });

  it("a reset to the default still meets the order and boundary rules (the default stands in)", () => {
    // Live standard 30 / deep 40: resetting deep to its default (16) would put deep below standard.
    const live = {
      "setting:budget.casual.standard.rounds": 30,
      "setting:budget.casual.deep.rounds": 40,
    };
    const reset = runContract("setting:budget.casual.deep.rounds", null, {
      def: registeredDefaults().get("setting:budget.casual.deep.rounds"),
      resolve: set(live),
    });
    expect(warns(reset)).toEqual(["budget_order"]);
    expect(reset.find((r) => r.warn)?.why).toContain("deep rounds (16) is below standard (30)");
    // With today's live values the same reset passes.
    expect(
      failed(
        runContract("setting:budget.casual.deep.rounds", null, {
          def: 16,
          resolve: set({}),
        })
      )
    ).toBe(false);
    // The ceiling reset below a raised serious boundary is blocked too.
    expect(
      ids(
        runContract("setting:budget.report_ceiling_cents", null, {
          def: 400,
          resolve: set({
            "setting:budget.report_ceiling_cents": 2_000,
            "setting:budget.serious.report_allowance_cents": 2_000,
            "setting:budget.turn_boundary_pct": 1_000,
          }),
        })
      )
    ).toEqual(["turn_boundary"]);
    // Other kinds reset as before.
    expect(runContract("setting:jobs.stale_ms", null, { def: 60_000 })).toEqual([
      { id: "reset", ok: true },
    ]);
  });

  it("each tier's turn boundary stays at or under the report ceiling", () => {
    // Today: casual $1 / 8 × 200% = $0.25, serious $4 / 12 × 200% = $0.67, ceiling $4.
    expect(failed(run("setting:budget.report_ceiling_cents", 50))).toBe(true);
    expect(ids(run("setting:budget.report_ceiling_cents", 50))).toEqual(["turn_boundary"]);
    expect(failed(run("setting:budget.report_ceiling_cents", 67))).toBe(false);
    expect(ids(run("setting:budget.serious.turns_per_report", 1))).toEqual(["turn_boundary"]);
    expect(failed(run("setting:budget.casual.turns_per_report", 1))).toBe(false);
    expect(ids(run("setting:budget.turn_boundary_pct", 1_000))).toEqual([]);
    expect(
      ids(
        run("setting:budget.turn_boundary_pct", 1_000, {
          "setting:budget.serious.turns_per_report": 2,
        })
      )
    ).toEqual(["turn_boundary"]);
    expect(ids(run("setting:budget.serious.report_allowance_cents", 2_001))).toContain(
      "setting_range"
    );
    const why = run("setting:budget.report_ceiling_cents", 50).find((r) => !r.ok)?.why ?? "";
    expect(why).toContain("serious turn boundary would be $0.67, over the report ceiling of $0.50");
  });
});

describe("the registered defaults", () => {
  it("every registered key is a v1 key", () => {
    const known = new Set(MOE_CONTENT_KEYS.map((m) => m.key));
    for (const k of registeredDefaults().keys()) expect(known.has(k), k).toBe(true);
  });

  it("every default passes its own contract, or is a known default failure", () => {
    for (const k of [
      "OPENROUTER_API_KEY",
      "FIREWORKS_API_KEY",
      "TOGETHER_API_KEY",
      "OPENAI_API_KEY",
      "GROQ_API_KEY",
    ])
      vi.stubEnv(k, "test");
    const unexpected: string[] = [];
    for (const [key, def] of registeredDefaults()) {
      const r = runContract(key, def, { def });
      if (failed(r) && !(key in KNOWN_DEFAULT_FAILS))
        unexpected.push(
          `${key}: ${r
            .filter((x) => !x.ok)
            .map((x) => `${x.id} (${x.why})`)
            .join(", ")}`
        );
    }
    expect(unexpected).toEqual([]);
  });

  it("a known default failure really fails (so the list never goes stale)", () => {
    for (const key of Object.keys(KNOWN_DEFAULT_FAILS)) {
      const def = registeredDefaults().get(key);
      expect(def, `${key} is registered by a site`).toBeDefined();
      expect(failed(runContract(key, def, { def })), key).toBe(true);
    }
  });
});

describe("content/quickwins review fixes: copy tables and the file button", () => {
  it("every copy table keeps the default's entries: a dropped or added entry fails (finding 5)", () => {
    const tables = MOE_CONTENT_KEYS.filter((m) => m.kind === "copy" && m.value === "table");
    expect(tables.length).toBeGreaterThanOrEqual(24);
    for (const m of tables) {
      const def = registeredDefaults().get(m.key) as Record<string, string>;
      expect(def, `${m.key} is registered`).toBeDefined();
      expect(ids(runContract(m.key, def, { def })), m.key).not.toContain("shape");
      const [first, ...rest] = Object.keys(def);
      const dropped = Object.fromEntries(rest.map((k) => [k, def[k]!]));
      if (first !== undefined && rest.length)
        expect(ids(runContract(m.key, dropped, { def })), `${m.key} without ${first}`).toContain(
          "shape"
        );
      expect(ids(runContract(m.key, { ...def, extra: "x" }, { def })), m.key).toContain("shape");
    }
  });
});

describe("H3: no prompt spells out a code fact (tool names, briefing labels)", () => {
  /** The keys H3 made: clean, no allowance. */
  const H3_KEYS = (k: string) =>
    k.startsWith("prompt:reach.") ||
    [
      "prompt:agent.MOE_REACH",
      "prompt:agent.CANNOT",
      "prompt:briefing.IMAGES",
      "prompt:run.BUDGET_LINE",
      "prompt:run.NO_MORE_TOOLS",
      "prompt:run.FILE_UNREADABLE",
      "prompt:run.IMAGE_UNREADABLE",
      "prompt:quotes.ANSWER_PASSAGE",
    ].includes(k);

  it("every prompt default names only what its allowance lists", () => {
    const bad: string[] = [];
    for (const [key, def] of registeredDefaults()) {
      if (!key.startsWith("prompt:")) continue;
      const r = runContract(key, def, { def }).find((x) => x.id === "no_code_facts");
      expect(r, `${key} runs no_code_facts`).toBeDefined();
      if (!r!.ok) bad.push(`${key}: ${r!.why}`);
    }
    expect(bad).toEqual([]);
  });

  it("each allowance has a reason, names a registered prompt key, is still needed, and is none of H3's keys", () => {
    for (const [key, a] of Object.entries(CODE_FACTS_ALLOWED)) {
      expect(a.why.trim().length, `${key} has a reason`).toBeGreaterThan(10);
      expect(registeredDefaults().has(key), `${key} is registered`).toBe(true);
      expect(key.startsWith("prompt:"), key).toBe(true);
      expect(H3_KEYS(key), `${key} is an H3 key`).toBe(false);
      const found = codeFactsIn(registeredDefaults().get(key));
      for (const t of a.tools ?? []) expect(found.tools, `${key} still names ${t}`).toContain(t);
      for (const h of a.headers ?? [])
        expect(found.headers, `${key} still names ${h}`).toContain(h);
    }
  });

  it("refuses a draft that names a tool or a block, on a clean key and past an allowance", () => {
    const reachDef = registeredDefaults().get("prompt:reach.TOOL.place_on_canvas") as string;
    expect(
      ids(
        runContract("prompt:reach.TOOL.place_on_canvas", `${reachDef} Use place_on_canvas.`, {
          def: reachDef,
        })
      )
    ).toContain("no_code_facts");
    const specDef = registeredDefaults().get("prompt:canvas.SPEC");
    const spec = { ...(specDef as Record<string, string>) };
    const first = Object.keys(spec)[0]!;
    spec[first] = `${spec[first]} Then call make_file.`;
    expect(ids(runContract("prompt:canvas.SPEC", spec, { def: specDef }))).toContain(
      "no_code_facts"
    );
    const r = runContract(
      "prompt:reach.NOTES",
      {
        ...(registeredDefaults().get("prompt:reach.NOTES") as object),
        report_block: "The REPORT block. {{report}}",
      },
      { def: registeredDefaults().get("prompt:reach.NOTES") }
    );
    expect(r.find((x) => x.id === "no_code_facts")?.why).toContain("REPORT");
  });

  it("MOE_REACH keeps its three lists: a draft without {{tools}} is refused", () => {
    const def = registeredDefaults().get("prompt:agent.MOE_REACH") as string;
    expect(failed(runContract("prompt:agent.MOE_REACH", def, { def }))).toBe(false);
    const r = runContract("prompt:agent.MOE_REACH", def.replace("{{tools}}", ""), { def });
    expect(r.find((x) => x.id === "placeholders")).toMatchObject({ ok: false });
    expect(r.find((x) => x.id === "placeholders")?.why).toContain("{{tools}}");
  });
});

describe("C4d: a can't line agrees with the parity table (cannot_agrees)", () => {
  const key = "prompt:agent.CANNOT";
  const def = () => registeredDefaults().get(key) as Record<string, string>;

  it("the defaults name nothing a tool does, and hold one entry per can't row", () => {
    expect(cannotContradictions(def())).toEqual([]);
    expect(Object.keys(def()).sort()).toEqual(
      [...PARITY_CANNOT.map((r) => r.id), "not_yet"].sort()
    );
    expect(runContract(key, def(), { def: def() }).find((r) => r.id === "cannot_agrees")).toEqual({
      id: "cannot_agrees",
      ok: true,
    });
  });

  it("a draft that says a deck can't be changed fails at save", () => {
    const draft = { ...def(), edit_xlsx: "You can't edit an XLSX, or a PPTX beyond one slide." };
    const r = runContract(key, draft, { def: def() });
    expect(ids(r)).toContain("cannot_agrees");
    expect(r.find((x) => x.id === "cannot_agrees")?.why).toMatch(/edit_xlsx says "PPTX"/);
  });
});

describe("C4e: one place per capability (one_place)", () => {
  const kindOf = (key: string): "prompt" | "skill" =>
    key.startsWith("skill:") ? "skill" : "prompt";

  it("every registered prompt and skill passes, or is allowed with a reason", () => {
    const failing: string[] = [];
    for (const [key, def] of registeredDefaults()) {
      if (!key.startsWith("prompt:") && !key.startsWith("skill:")) continue;
      const found = onePlaceIn(key, def, kindOf(key));
      if (found.length) failing.push(`${key}: ${found.map((f) => f.tool).join(", ")}`);
    }
    expect(failing).toEqual([]);
  });

  it("the allow-list: each entry has a reason, is still needed, and no deck key is on it", () => {
    for (const [key, entry] of Object.entries(ONE_PLACE_ALLOWED)) {
      expect(entry.why.length, key).toBeGreaterThan(20);
      expect(entry.tools, key).not.toContain("make_file");
      expect(key, key).not.toMatch(/make-file|slides|deck|reach\.TOOL\.make_file|CHARACTER/);
      const def = registeredDefaults().get(key);
      expect(
        onePlaceIn(key, def, kindOf(key), {}).length,
        `${key} no longer needs its entry`
      ).toBeGreaterThan(0);
    }
  });

  it("a character draft naming make_file (and its outline) fails at save", () => {
    const def = registeredDefaults().get("skill:chat/CHARACTER.md") as string;
    const draft = def.replace(
      "Offer the card first, one row per slide, before any searching, writing or question",
      "For slides, answer the ask with make_file and its outline in that same reply; the outline card comes first"
    );
    expect(draft).not.toBe(def);
    const r = runContract("skill:chat/CHARACTER.md", draft, { def });
    expect(ids(r)).toContain("one_place");
    expect(r.find((x) => x.id === "one_place")?.why).toMatch(/names make_file/);
  });

  it("a reach-line draft describing make_file's edit fails; the fact line alone passes", () => {
    const key = "prompt:reach.TOOL.make_file";
    const def = registeredDefaults().get(key);
    // The line as it was before C4a: capability in the reach line, beside the tool's own description.
    const before =
      "when the analyst asks for a file. Answer a slides ask with {{make_file}} and its outline straight away. One slide of slides made here can be changed on its own with edit.";
    const found = onePlaceIn(key, before, "prompt");
    expect(found.map((f) => f.tool)).toEqual(["make_file"]);
    expect(found[0]!.params).toEqual(expect.arrayContaining(["outline", "edit"]));
    expect(ids(runContract(key, "offered this turn. Use make_file with edit.", { def }))).toContain(
      "one_place"
    );
    expect(ids(runContract(key, def, { def }))).not.toContain("one_place");
    // A fact that only names the tool (the answer check's) is no capability.
    expect(
      onePlaceIn("prompt:turn-facts.NONE_LINES", { x: "make_file: no file offered" }, "prompt")
    ).toEqual([]);
    // The tool's own keys say what it does.
    const spec = registeredDefaults().get("prompt:make-file.SPEC");
    expect(onePlaceIn("prompt:make-file.SPEC", spec, "prompt")).toEqual([]);
  });
});

describe("rule:decks.SCORE_THRESHOLDS", () => {
  const ok = {
    r3: { full: 0.8, partial: 0.4 },
    r7: { minCoverage: 0.4, halfEmptyShare: 0.2 },
    r8: { runFull: 2, runZero: 4, tilesFull: 0.34, tilesZero: 0.5 },
  };
  it("stores a valid edit and refuses one that does not parse", () => {
    expect(failed(runContract("rule:decks.SCORE_THRESHOLDS", ok, { def: ok }))).toBe(false);
    const bad = { ...ok, r3: { full: "high", partial: 0.4 } };
    expect(ids(runContract("rule:decks.SCORE_THRESHOLDS", bad, { def: ok }))).toContain(
      "rule_schema"
    );
  });
});

describe("rule:slides.MESSAGE_BLOCKS", () => {
  const ok = { change: ["line", "table"], ranking: ["bar_ranked"] };
  it("stores a valid edit and refuses a kind or a block that does not exist", () => {
    expect(failed(runContract("rule:slides.MESSAGE_BLOCKS", ok, { def: ok }))).toBe(false);
    for (const bad of [{ trend: ["line"] }, { change: ["sparkline"] }]) {
      expect(ids(runContract("rule:slides.MESSAGE_BLOCKS", bad, { def: ok }))).toContain(
        "rule_schema"
      );
    }
  });
});

// Bench catalogue fix (18 Nov): "Reset to default" on a seeded slides record that has a stored override puts the seed
// back; it removes nothing, so the "still named by" check (a removal's) does not refuse it.
describe("slides: reset to default on a seeded record", () => {
  const ctxFor = (overridden: boolean) => {
    const resolve = (k: string) => dynamicDefaultsMap().get(k) ?? null;
    const keys = (prefix: string) =>
      [...dynamicDefaultsMap().keys()].filter((k) => k.startsWith(prefix) && resolve(k) != null);
    return (key: string) => ({ def: dynamicDefaultsMap().get(key), resolve, keys, overridden });
  };

  it("passes when the record has a stored override, though other records name it", () => {
    const key = slidesKey("piece", "bars");
    const ctx = ctxFor(true);
    expect(ids(runContract(key, null, ctx(key)))).toEqual([]);
    expect(ids(runContract(SLIDES_KIT_KEY, null, ctx(SLIDES_KIT_KEY)))).toEqual([]);
  });

  it("without an override, a null on a named record is still read as a removal and refused", () => {
    const key = slidesKey("piece", "bars");
    expect(ids(runContract(key, null, ctxFor(false)(key)))).toContain("slides_refs");
  });
});
