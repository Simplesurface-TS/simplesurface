/**
 * Agent route helpers (PR-A) — pure serialization + cross-field validation,
 * kept out of the Fastify plugin so they're unit-testable without a
 * server/DB.
 */

import {
  AGENT_CAPABILITY_TOOL_IDS,
  isConnectorToolId,
  type AgentStatus,
  type AgentSummary,
  type AgentToolWarning,
} from "@simplesurface/shared";
import type { AgentRow } from "../../db/schema.js";

/**
 * Non-fatal per-tool warnings (Inc 7.2e). Currently: a `connector:<uuid>`
 * tool the owner no longer has (`ownedConnectorIds` is the caller's live
 * owned-connector set, already fetched for `validateAgentShape`). A stale
 * ref is surfaced — not a hard error — so a deleted connector never bricks
 * the whole agent save; the editor renders these next to the offending tool.
 */
export function computeToolWarnings(
  allowedTools: readonly string[],
  ownedConnectorIds: ReadonlySet<string>
): AgentToolWarning[] {
  const warnings: AgentToolWarning[] = [];
  for (const tool of allowedTools) {
    if (isConnectorToolId(tool)) {
      const id = tool.slice("connector:".length);
      if (!ownedConnectorIds.has(id)) {
        warnings.push({
          tool,
          code: "stale_connector",
          message: "This connector no longer exists — remove it from the agent.",
        });
      }
    }
  }
  return warnings;
}

/**
 * Map a DB row to the public wire shape. Agents carry no secrets, so —
 * unlike connectors — there is nothing to redact.
 *
 * Pass `ownedConnectorIds` (the caller's live owned-connector set) to
 * populate `toolWarnings` (Inc 7.2e); omit it on the list endpoint where
 * per-agent connector resolution isn't worth a query — `toolWarnings`
 * then defaults to `[]`.
 */
export function serializeAgent(
  row: AgentRow,
  ownedConnectorIds?: ReadonlySet<string>
): AgentSummary {
  const allowedTools = (row.allowedTools as string[] | null) ?? [];
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    model: row.model,
    allowedSkills: (row.allowedSkills as string[] | null) ?? [],
    allowedTools,
    enabled: row.enabled,
    // status is CHECK-constrained to 'draft' | 'published' at the DB (0065),
    // so the varchar column safely narrows to AgentStatus.
    status: row.status as AgentStatus,
    version: row.version,
    toolWarnings: ownedConnectorIds ? computeToolWarnings(allowedTools, ownedConnectorIds) : [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Order-insensitive equality for the tool/skill arrays (they're sets of toggles). */
function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

/**
 * Did the VERSIONED config change between the stored row and the next state
 * (Inc 7.2f)? Compares only the fields a version snapshot captures — name,
 * description, instructions, model, allowed skills/tools (order-insensitive),
 * and publish status. Deliberately IGNORES `enabled` (an operational on/off
 * toggle, not versioned config) so flipping it doesn't mint a version. Used to
 * decide whether a PATCH/restore snapshots the prior state + bumps `version`.
 */
export function agentConfigChanged(
  existing: {
    name: string;
    description: string;
    instructions: string;
    model: string;
    allowedSkills: string[];
    allowedTools: string[];
    status: string;
  },
  next: {
    name: string;
    description: string;
    instructions: string;
    model: string;
    allowedSkills: string[];
    allowedTools: string[];
    status: string;
  }
): boolean {
  return (
    existing.name !== next.name ||
    existing.description !== next.description ||
    existing.instructions !== next.instructions ||
    existing.model !== next.model ||
    existing.status !== next.status ||
    !sameStringSet(existing.allowedSkills, next.allowedSkills) ||
    !sameStringSet(existing.allowedTools, next.allowedTools)
  );
}

/**
 * Semantic validation a flat Zod schema can't express, operating on the
 * MERGED agent shape (so it serves both create and the load-merge-update
 * path). The valid sets are passed in so this stays pure + unit-testable:
 *   - `chatModelIds`      — MODEL_REGISTRY ids Moe can actually run in chat.
 *   - `ownedConnectorIds` — the caller's own connector UUIDs. NOTE (Inc
 *                           7.2e): a connector ref NOT in this set is no
 *                           longer a hard error — it's a non-fatal warning
 *                           (see {@link computeToolWarnings}), so a deleted
 *                           connector can't brick the whole agent save. This
 *                           function still HARD-errors on unsupported model /
 *                           duplicate tool / unknown (non-connector) tool —
 *                           genuinely invalid configs.
 *
 * `allowedSkills` is NOT validated — the skills system was removed in PR-DEL,
 * so the column is vestigial and the route normalizes it to `[]` on write.
 */
export function validateAgentShape(
  a: { model: string; allowedTools: string[] },
  sets: {
    chatModelIds: ReadonlySet<string>;
    ownedConnectorIds: ReadonlySet<string>;
  }
): { error: string } | null {
  if (!sets.chatModelIds.has(a.model)) {
    return { error: `Unsupported chat model: ${a.model}` };
  }
  // Dedupe — a double-grant is confusing and a likely client bug.
  const seenTools = new Set<string>();
  for (const tool of a.allowedTools) {
    if (seenTools.has(tool)) return { error: `Duplicate tool: ${tool}` };
    seenTools.add(tool);
    if (isConnectorToolId(tool)) {
      // A stale/unowned connector is intentionally NOT an error here — it
      // becomes a `stale_connector` warning (Inc 7.2e). Accept the ref; the
      // orchestrator null-resolves a missing connector at run time.
      continue;
    }
    if (!(AGENT_CAPABILITY_TOOL_IDS as readonly string[]).includes(tool)) {
      return { error: `Unknown tool: ${tool}` };
    }
  }
  return null;
}
