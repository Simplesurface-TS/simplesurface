/**
 * Agent route helper unit tests (PR-A) — pure serialization + cross-field
 * validation, no server/DB.
 */

import { describe, expect, it } from "vitest";
import {
  agentConfigChanged,
  computeToolWarnings,
  serializeAgent,
  validateAgentShape,
} from "../helpers.js";
import type { AgentRow } from "../../../db/schema.js";

const NOW = new Date("2026-06-08T00:00:00.000Z");

function row(overrides: Partial<AgentRow> = {}): AgentRow {
  return {
    id: "a1",
    ownerUserId: "user-1",
    orgId: null,
    name: "KPO Researcher",
    description: "Researches India's captive KPOs.",
    instructions: "You are an expert on India's KPO sector.",
    model: "claude-sonnet-4-6",
    allowedSkills: ["research"],
    allowedTools: ["web_search"],
    enabled: true,
    status: "published",
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    ...overrides,
  } as AgentRow;
}

const SETS = {
  chatModelIds: new Set(["claude-sonnet-4-6", "claude-haiku-4-5", "gpt-4o"]),
  ownedConnectorIds: new Set(["11111111-1111-1111-1111-111111111111"]),
};

describe("serializeAgent", () => {
  it("maps a row to the wire shape with ISO timestamps", () => {
    const s = serializeAgent(row());
    expect(s).toMatchObject({
      id: "a1",
      name: "KPO Researcher",
      model: "claude-sonnet-4-6",
      allowedSkills: ["research"],
      allowedTools: ["web_search"],
      enabled: true,
      status: "published",
      version: 1,
    });
    expect(s.createdAt).toBe(NOW.toISOString());
    expect(s.updatedAt).toBe(NOW.toISOString());
  });

  it("surfaces a draft status + bumped version", () => {
    const s = serializeAgent(row({ status: "draft", version: 3 }));
    expect(s.status).toBe("draft");
    expect(s.version).toBe(3);
  });

  it("defaults null arrays to []", () => {
    const s = serializeAgent(
      row({
        allowedSkills: null as unknown as string[],
        allowedTools: null as unknown as string[],
      })
    );
    expect(s.allowedSkills).toEqual([]);
    expect(s.allowedTools).toEqual([]);
  });

  it("toolWarnings is [] when no owned-connector set is passed (e.g. the list endpoint)", () => {
    const s = serializeAgent(
      row({ allowedTools: ["connector:22222222-2222-2222-2222-222222222222"] })
    );
    expect(s.toolWarnings).toEqual([]);
  });

  it("flags a stale connector as a toolWarning when the owned-connector set is passed (Inc 7.2e)", () => {
    const s = serializeAgent(
      row({
        allowedTools: [
          "web_search",
          "connector:11111111-1111-1111-1111-111111111111", // owned → no warning
          "connector:22222222-2222-2222-2222-222222222222", // stale → warning
        ],
      }),
      SETS.ownedConnectorIds
    );
    expect(s.toolWarnings).toEqual([
      {
        tool: "connector:22222222-2222-2222-2222-222222222222",
        code: "stale_connector",
        message: expect.stringContaining("no longer exists"),
      },
    ]);
  });
});

describe("computeToolWarnings", () => {
  it("returns no warnings for owned connectors + capability tools", () => {
    expect(
      computeToolWarnings(
        ["web_search", "connector:11111111-1111-1111-1111-111111111111"],
        SETS.ownedConnectorIds
      )
    ).toEqual([]);
  });

  it("warns once per stale connector ref, ignoring non-connector tools", () => {
    const warnings = computeToolWarnings(
      [
        "web_search",
        "connector:22222222-2222-2222-2222-222222222222",
        "connector:33333333-3333-3333-3333-333333333333",
      ],
      SETS.ownedConnectorIds
    );
    expect(warnings.map((w) => w.tool)).toEqual([
      "connector:22222222-2222-2222-2222-222222222222",
      "connector:33333333-3333-3333-3333-333333333333",
    ]);
    expect(warnings.every((w) => w.code === "stale_connector")).toBe(true);
  });
});

describe("validateAgentShape", () => {
  it("accepts a known model + capability + owned-connector tools", () => {
    const err = validateAgentShape(
      {
        model: "claude-sonnet-4-6",
        allowedTools: ["web_search", "connector:11111111-1111-1111-1111-111111111111"],
      },
      SETS
    );
    expect(err).toBeNull();
  });

  it("rejects an unsupported chat model", () => {
    const err = validateAgentShape({ model: "gpt-9", allowedTools: [] }, SETS);
    expect(err?.error).toContain("Unsupported chat model");
  });

  it("rejects a known catalog model that Moe cannot run as chat", () => {
    const err = validateAgentShape({ model: "gemini-2.5-pro", allowedTools: [] }, SETS);
    expect(err?.error).toContain("Unsupported chat model");
  });

  it("rejects an unknown first-party tool", () => {
    const err = validateAgentShape(
      { model: "claude-sonnet-4-6", allowedTools: ["frobnicate"] },
      SETS
    );
    expect(err?.error).toContain("Unknown tool");
  });

  it("does NOT hard-error a stale/unowned connector (Inc 7.2e — it's a warning)", () => {
    const err = validateAgentShape(
      {
        model: "claude-sonnet-4-6",
        allowedTools: ["connector:22222222-2222-2222-2222-222222222222"],
      },
      SETS
    );
    expect(err).toBeNull();
  });

  it("rejects duplicate tools", () => {
    const err = validateAgentShape(
      { model: "claude-sonnet-4-6", allowedTools: ["web_search", "web_search"] },
      SETS
    );
    expect(err?.error).toContain("Duplicate tool");
  });
});

describe("agentConfigChanged", () => {
  const base = {
    name: "A",
    description: "d",
    instructions: "i",
    model: "claude-sonnet-4-6",
    allowedSkills: ["research"],
    allowedTools: ["web_search"],
    status: "published",
  };

  it("is false for an identical config", () => {
    expect(agentConfigChanged(base, { ...base })).toBe(false);
  });

  it("is false when only tool/skill ORDER differs (sets, not lists)", () => {
    expect(
      agentConfigChanged(
        {
          ...base,
          allowedSkills: ["research", "swot"],
          allowedTools: ["web_search", "generate_image"],
        },
        {
          ...base,
          allowedSkills: ["swot", "research"],
          allowedTools: ["generate_image", "web_search"],
        }
      )
    ).toBe(false);
  });

  it("detects a change in each versioned field", () => {
    expect(agentConfigChanged(base, { ...base, name: "B" })).toBe(true);
    expect(agentConfigChanged(base, { ...base, description: "x" })).toBe(true);
    expect(agentConfigChanged(base, { ...base, instructions: "x" })).toBe(true);
    expect(agentConfigChanged(base, { ...base, model: "claude-haiku-4-5" })).toBe(true);
    expect(agentConfigChanged(base, { ...base, status: "draft" })).toBe(true);
    expect(agentConfigChanged(base, { ...base, allowedSkills: [] })).toBe(true);
    expect(agentConfigChanged(base, { ...base, allowedTools: [] })).toBe(true);
  });
});
