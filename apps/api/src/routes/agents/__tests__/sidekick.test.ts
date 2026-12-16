/**
 * Studio Sidekick pure-helper tests (Inc 7.2c) — the draft sanitizer + system
 * prompt builder + tool spec. No LLM / DB (the route is covered by live
 * verification).
 */

import { describe, expect, it } from "vitest";
import {
  EMIT_AGENT_DRAFT_TOOL,
  SIDEKICK_DRAFT_MODEL,
  buildSidekickSystemPrompt,
  sanitizeAgentDraft,
  type SidekickCatalog,
} from "../sidekick.js";

const OWNED = "11111111-1111-1111-1111-111111111111";
const SETS = {
  knownSkillIds: new Set(["research", "market-sizing", "swot"]),
  capabilityToolIds: new Set(["web_search", "generate_image"]),
  ownedConnectorIds: new Set([OWNED]),
};

describe("sanitizeAgentDraft", () => {
  it("passes a clean draft through and always pins the model + enabled", () => {
    const d = sanitizeAgentDraft(
      {
        name: "KPO Researcher",
        description: "Researches India's KPOs.",
        instructions: "You are an expert on India's KPO sector.",
        allowedSkills: ["research"],
        allowedTools: ["web_search", `connector:${OWNED}`],
      },
      SETS
    );
    expect(d.name).toBe("KPO Researcher");
    expect(d.allowedSkills).toEqual(["research"]);
    expect(d.allowedTools).toEqual(["web_search", `connector:${OWNED}`]);
    expect(d.model).toBe(SIDEKICK_DRAFT_MODEL);
    expect(d.enabled).toBe(true);
  });

  it("drops unknown skills and unknown / unowned tools", () => {
    const d = sanitizeAgentDraft(
      {
        name: "X",
        instructions: "do things",
        allowedSkills: ["research", "made-up-skill"],
        allowedTools: [
          "web_search",
          "frobnicate",
          "connector:22222222-2222-2222-2222-222222222222", // not owned
        ],
      },
      SETS
    );
    expect(d.allowedSkills).toEqual(["research"]);
    expect(d.allowedTools).toEqual(["web_search"]);
  });

  it("dedupes skills and tools", () => {
    const d = sanitizeAgentDraft(
      {
        name: "X",
        instructions: "y",
        allowedSkills: ["research", "research"],
        allowedTools: ["web_search", "web_search"],
      },
      SETS
    );
    expect(d.allowedSkills).toEqual(["research"]);
    expect(d.allowedTools).toEqual(["web_search"]);
  });

  it("clamps over-long strings to the schema limits", () => {
    const d = sanitizeAgentDraft(
      {
        name: "n".repeat(200),
        description: "d".repeat(400),
        instructions: "i".repeat(50_000),
        allowedSkills: [],
        allowedTools: [],
      },
      SETS
    );
    expect(d.name.length).toBe(60);
    expect(d.description.length).toBe(140);
    expect(d.instructions.length).toBe(20_000);
  });

  it("falls back to a default name when missing and tolerates non-object input", () => {
    expect(sanitizeAgentDraft({ instructions: "x" }, SETS).name).toBe("New agent");
    const fromNull = sanitizeAgentDraft(null, SETS);
    expect(fromNull.name).toBe("New agent");
    expect(fromNull.allowedSkills).toEqual([]);
    expect(fromNull.allowedTools).toEqual([]);
    expect(sanitizeAgentDraft("not an object", SETS).name).toBe("New agent");
  });

  it("ignores non-string array entries", () => {
    const d = sanitizeAgentDraft(
      { name: "X", instructions: "y", allowedSkills: ["research", 42, null], allowedTools: [] },
      SETS
    );
    expect(d.allowedSkills).toEqual(["research"]);
  });
});

describe("buildSidekickSystemPrompt", () => {
  const catalog: SidekickCatalog = {
    skills: [{ id: "research", description: "Find named players." }],
    capabilityTools: [{ id: "web_search", label: "Web Search", description: "Search the web." }],
    connectors: [
      { toolId: `connector:${OWNED}`, name: "Weather API", description: "Weather by city." },
    ],
  };

  it("embeds the skill / tool / connector ids so the model can only pick real ones", () => {
    const p = buildSidekickSystemPrompt(catalog);
    expect(p).toContain("research");
    expect(p).toContain("web_search");
    expect(p).toContain(`connector:${OWNED}`);
    expect(p).toContain("Weather API");
  });

  it("renders explicit empty markers when a catalog section is empty", () => {
    const p = buildSidekickSystemPrompt({ skills: [], capabilityTools: [], connectors: [] });
    expect(p).toContain("(none available)");
    expect(p).toContain("(the user has no connectors)");
  });

  it("warns the model not to bake in confidential content", () => {
    const p = buildSidekickSystemPrompt(catalog);
    expect(p.toLowerCase()).toContain("confidential");
  });
});

describe("EMIT_AGENT_DRAFT_TOOL", () => {
  it("is the single forced tool with an object schema", () => {
    expect(EMIT_AGENT_DRAFT_TOOL.name).toBe("emit_agent_draft");
    expect(EMIT_AGENT_DRAFT_TOOL.input_schema.type).toBe("object");
  });
});
