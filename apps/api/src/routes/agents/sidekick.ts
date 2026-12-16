/**
 * Studio Sidekick (Phase 7 / Inc 7.2c) — turn a plain-English description of
 * the agent you want into a pre-filled, editable draft.
 *
 * The route (in index.ts) makes ONE forced-tool LLM call: the model must emit
 * an `emit_agent_draft` tool call whose input is shaped like a CreateAgentInput.
 * Everything in THIS file is pure (no DB / SDK) so it's unit-testable:
 *   - EMIT_AGENT_DRAFT_TOOL  — the forced tool spec.
 *   - buildSidekickSystemPrompt — embeds the live skill / capability-tool /
 *     connector catalog so the model can only pick ids that exist.
 *   - sanitizeAgentDraft — clamps + filters the model's output to a GUARANTEED
 *     valid CreateAgentInput (unknown skills/tools dropped, fields length-
 *     clamped). The draft is a starting point the analyst edits and then saves
 *     through the normal create path, so being
 *     forgiving here is correct — never reject, always return something usable.
 */

import {
  AGENT_CAPABILITY_TOOLS,
  connectorIdFromToolId,
  isConnectorToolId,
  type CreateAgentInput,
} from "@simplesurface/shared";
import type { ProviderToolSpec } from "../../providers/types.js";

/** Default model the agents table uses — the draft suggests it; the editor lets the analyst change it. */
export const SIDEKICK_DRAFT_MODEL = "claude-sonnet-4-6";

/**
 * The single tool the drafting model is FORCED to call. The schema is
 * deliberately loose (strings + string arrays) — {@link sanitizeAgentDraft} is
 * the real guard, so a slightly-off model output still yields a valid draft.
 */
export const EMIT_AGENT_DRAFT_TOOL: ProviderToolSpec = {
  name: "emit_agent_draft",
  description:
    "Emit the drafted analyst agent. Call this exactly once with your proposed name, " +
    "description, instructions (the agent's system prompt), and the subset of skills + tools " +
    "it should use. Only use skill ids and tool ids from the catalog in the system prompt.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        description: "Short agent name (<= 60 chars), e.g. 'KPO Researcher'.",
      },
      description: {
        type: "string",
        description: "One line shown under the name (<= 140 chars).",
      },
      instructions: {
        type: "string",
        description:
          "The agent's system prompt — its expertise, tone, and how it should present results. " +
          "Do NOT embed confidential names or personal data; this text is sent to the model on every run.",
      },
      allowedSkills: {
        type: "array",
        items: { type: "string" },
        description:
          "Skill ids from the catalog this agent should use automatically. May be empty.",
      },
      allowedTools: {
        type: "array",
        items: { type: "string" },
        description:
          "Tool ids from the catalog (capability ids or connector:<uuid>). May be empty.",
      },
    },
    required: ["name", "instructions"],
  },
};

export interface SidekickCatalog {
  skills: ReadonlyArray<{ id: string; description: string }>;
  capabilityTools: ReadonlyArray<{ id: string; label: string; description: string }>;
  connectors: ReadonlyArray<{ toolId: string; name: string; description: string }>;
}

/**
 * Build the system prompt. Embeds the catalog as plain lists so the model
 * picks only ids that actually exist; the analyst's own description is passed
 * as the user message (not here), so this prompt carries no untrusted free
 * text in the high-trust system position.
 */
export function buildSidekickSystemPrompt(catalog: SidekickCatalog): string {
  const skillLines = catalog.skills.length
    ? catalog.skills.map((s) => `  - ${s.id}: ${s.description}`).join("\n")
    : "  (none available)";
  const toolLines = catalog.capabilityTools.length
    ? catalog.capabilityTools.map((t) => `  - ${t.id}: ${t.description}`).join("\n")
    : "  (none available)";
  const connectorLines = catalog.connectors.length
    ? catalog.connectors.map((c) => `  - ${c.toolId}: ${c.name} — ${c.description}`).join("\n")
    : "  (the user has no connectors)";

  return [
    "You are Studio Sidekick. You help an analyst draft a custom AI agent (a chat persona) for the",
    "Simplesurface platform from a short description. Produce a focused, professional draft, then call",
    "the emit_agent_draft tool exactly once.",
    "",
    "Guidance:",
    "- name: short and specific to the agent's focus.",
    "- description: one line a teammate could skim.",
    "- instructions: a crisp system prompt covering the agent's expertise, how it should reason, and",
    "  how it should present results. Favour grounded, cited analysis. Keep it tight (a few short",
    "  paragraphs), not a wall of text. NEVER bake in confidential project names, client names, or",
    "  personal data — those belong in the workspace, not the agent's instructions.",
    "- allowedSkills / allowedTools: pick ONLY ids from the catalog below that genuinely fit the",
    "  agent's job. Prefer fewer, relevant choices over enabling everything. It is fine to leave them",
    "  empty if none fit.",
    "",
    "Skill catalog (use these ids in allowedSkills):",
    skillLines,
    "",
    "Capability-tool catalog (use these ids in allowedTools):",
    toolLines,
    "",
    "Connector catalog (use these connector:<uuid> ids in allowedTools):",
    connectorLines,
  ].join("\n");
}

/**
 * Clamp + filter the model's raw tool input into a GUARANTEED-valid
 * CreateAgentInput. Unknown skills/tools are dropped; strings are length-
 * clamped to the createAgentSchema limits; the model is always 'claude-
 * sonnet-4-6' (the editor lets the analyst change it). Never throws.
 */
export function sanitizeAgentDraft(
  raw: unknown,
  sets: {
    knownSkillIds: ReadonlySet<string>;
    capabilityToolIds: ReadonlySet<string>;
    ownedConnectorIds: ReadonlySet<string>;
  }
): CreateAgentInput {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const clampStr = (v: unknown, max: number): string =>
    typeof v === "string" ? v.trim().slice(0, max) : "";
  const strArray = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

  const allowedSkills = [...new Set(strArray(obj.allowedSkills))]
    .filter((s) => sets.knownSkillIds.has(s))
    .slice(0, 20);

  const allowedTools = [...new Set(strArray(obj.allowedTools))]
    .filter((t) => {
      if (sets.capabilityToolIds.has(t)) return true;
      if (isConnectorToolId(t)) {
        const id = connectorIdFromToolId(t);
        return id != null && sets.ownedConnectorIds.has(id);
      }
      return false;
    })
    .slice(0, 50);

  return {
    name: clampStr(obj.name, 60) || "New agent",
    description: clampStr(obj.description, 140),
    instructions: clampStr(obj.instructions, 20_000),
    model: SIDEKICK_DRAFT_MODEL,
    allowedSkills,
    allowedTools,
    enabled: true,
  };
}

/** The capability-tool catalog rows (id + copy) for the system prompt. */
export const SIDEKICK_CAPABILITY_TOOLS = AGENT_CAPABILITY_TOOLS;
