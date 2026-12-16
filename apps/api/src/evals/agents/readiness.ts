/**
 * Agent readiness check (Phase 7 / Inc 7.2g).
 *
 * An on-demand "is this agent configured well, and will it reach its skills?"
 * check a non-technical owner runs from the Studio editor. Two layers:
 *   1. Static checks (no LLM) — config validity, publish status, instructions
 *      present, has-capability. Instant + free.
 *   2. A cheap LLM-assisted review (ONE forced-tool classify call) of whether
 *      the agent's instructions would actually lead it to use each enabled
 *      skill. Fail-soft: on LLM error the report still returns with the static
 *      checks (skill review marked unavailable).
 * Scored as a traffic-light and diffed against the prior stored run to surface
 * regressions ("a skill that used to look reachable no longer does").
 *
 * Everything here is PURE (no DB / SDK) — the route owns the LLM call + DB. We
 * deliberately do NOT execute the agent's skills: that needs a workspace +
 * credits + live web, and agents are user-global. This is a config-and-routing
 * readiness check, honestly framed, with bounded (classify-only) cost.
 */

import type {
  AgentReadinessCheck,
  AgentReadinessScore,
  AgentSkillAssessment,
  AgentToolWarning,
} from "@simplesurface/shared";

export interface ReadinessStaticInput {
  /** 'published' | 'draft'. */
  status: string;
  instructions: string;
  allowedSkills: string[];
  allowedTools: string[];
  /** validateAgentShape result — null = valid, else the (safe) error string. */
  shapeError: string | null;
  /**
   * Non-fatal per-tool warnings (Inc 7.2e) — e.g. a referenced connector the
   * owner no longer has. Surfaced as an amber `tools_resolve` check so a stale
   * connector still shows in readiness (it stopped being a hard `shapeError`
   * when 7.2e downgraded it to a warning). Optional / defaults to none.
   */
  toolWarnings?: AgentToolWarning[];
}

/** The static, zero-LLM config checks. */
export function assembleStaticChecks(a: ReadinessStaticInput): AgentReadinessCheck[] {
  const checks: AgentReadinessCheck[] = [];

  checks.push(
    a.shapeError
      ? { id: "config_valid", label: "Configuration valid", status: "fail", detail: a.shapeError }
      : {
          id: "config_valid",
          label: "Configuration valid",
          status: "pass",
          detail: "Model, skills, and tools all resolve.",
        }
  );

  // Inc 7.2e — stale connector refs are non-fatal but worth surfacing. Only
  // add the check when there's something to flag (a clean agent shouldn't
  // carry a noise "all connectors resolve" row).
  const toolWarnings = a.toolWarnings ?? [];
  if (toolWarnings.length > 0) {
    checks.push({
      id: "tools_resolve",
      label: "Tools resolve",
      status: "warn",
      detail: `${toolWarnings.length} configured connector(s) no longer exist — remove them from the agent.`,
    });
  }

  checks.push(
    a.status === "published"
      ? {
          id: "published",
          label: "Published",
          status: "pass",
          detail: "The agent is live in chat.",
        }
      : {
          id: "published",
          label: "Published",
          status: "warn",
          detail: "Held back as a draft — it won't run in chat until it's republished.",
        }
  );

  checks.push(
    a.instructions.trim().length > 0
      ? {
          id: "has_instructions",
          label: "Has instructions",
          status: "pass",
          detail: "The agent has a system prompt to guide it.",
        }
      : {
          id: "has_instructions",
          label: "Has instructions",
          status: "warn",
          detail: "No instructions — the agent will behave much like the default Moe.",
        }
  );

  const cap = a.allowedSkills.length + a.allowedTools.length;
  checks.push(
    cap > 0
      ? {
          id: "has_capability",
          label: "Has skills or tools",
          status: "pass",
          detail: `${a.allowedSkills.length} skill(s) and ${a.allowedTools.length} tool(s) enabled.`,
        }
      : {
          id: "has_capability",
          label: "Has skills or tools",
          status: "warn",
          detail: "No skills or tools enabled — the agent can only chat.",
        }
  );

  return checks;
}

/** Traffic-light: red on any failed check; amber on any warning or unreachable skill; else green. */
export function scoreReadiness(
  checks: AgentReadinessCheck[],
  skillAssessments: AgentSkillAssessment[]
): AgentReadinessScore {
  if (checks.some((c) => c.status === "fail")) return "red";
  const anyWarn = checks.some((c) => c.status === "warn");
  const anyUnreachable = skillAssessments.some((s) => !s.reachable);
  if (anyWarn || anyUnreachable) return "amber";
  return "green";
}

/** A one-line headline derived from the score. */
export function readinessSummary(
  score: AgentReadinessScore,
  skillAssessments: AgentSkillAssessment[]
): string {
  const unreachable = skillAssessments.filter((s) => !s.reachable).map((s) => s.skillId);
  if (score === "green")
    return "Ready — configuration looks good and the agent reaches its skills.";
  if (score === "red") return "Not ready — fix the failing configuration check before publishing.";
  if (unreachable.length > 0) {
    return `Mostly ready — but the instructions may not lead the agent to use: ${unreachable.join(", ")}.`;
  }
  return "Mostly ready — see the warnings below.";
}

/**
 * Regressions vs the prior run: skills that were reachable before but not now,
 * and static checks that went from pass to warn/fail. Empty on the first run.
 */
export function diffRegressions(
  current: { checks: AgentReadinessCheck[]; skillAssessments: AgentSkillAssessment[] },
  prior: { checks: AgentReadinessCheck[]; skillAssessments: AgentSkillAssessment[] } | null
): string[] {
  if (!prior) return [];
  const regressions: string[] = [];
  const priorReachable = new Map(prior.skillAssessments.map((s) => [s.skillId, s.reachable]));
  for (const s of current.skillAssessments) {
    if (priorReachable.get(s.skillId) === true && !s.reachable) {
      regressions.push(`Skill "${s.skillId}" no longer looks reachable from the instructions.`);
    }
  }
  const priorStatus = new Map(prior.checks.map((c) => [c.id, c.status]));
  for (const c of current.checks) {
    if (priorStatus.get(c.id) === "pass" && c.status !== "pass") {
      regressions.push(`"${c.label}" regressed (it was passing on the last check).`);
    }
  }
  return regressions;
}
