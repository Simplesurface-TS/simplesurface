/**
 * Agent readiness-check pure-helper tests (Inc 7.2g). No LLM / DB — the route
 * (and the fail-soft LLM path) is covered by the route tests + live verify.
 */

import { describe, expect, it } from "vitest";
import {
  assembleStaticChecks,
  diffRegressions,
  readinessSummary,
  scoreReadiness,
} from "../readiness.js";

describe("assembleStaticChecks", () => {
  it("all-pass for a published, instructed, capable, valid agent", () => {
    const checks = assembleStaticChecks({
      status: "published",
      instructions: "You are an expert.",
      allowedSkills: ["research"],
      allowedTools: ["web_search"],
      shapeError: null,
    });
    expect(checks).toHaveLength(4);
    expect(checks.every((c) => c.status === "pass")).toBe(true);
  });

  it("fails config_valid on a shape error and warns on draft / empty / no-capability", () => {
    const checks = assembleStaticChecks({
      status: "draft",
      instructions: "   ",
      allowedSkills: [],
      allowedTools: [],
      shapeError: "Unknown skill: bogus",
    });
    const byId = Object.fromEntries(checks.map((c) => [c.id, c.status]));
    expect(byId.config_valid).toBe("fail");
    expect(byId.published).toBe("warn");
    expect(byId.has_instructions).toBe("warn");
    expect(byId.has_capability).toBe("warn");
  });

  it("adds an amber tools_resolve check for stale connectors (Inc 7.2e), and none when clean", () => {
    const withStale = assembleStaticChecks({
      status: "published",
      instructions: "You are an expert.",
      allowedSkills: ["research"],
      allowedTools: ["connector:22222222-2222-2222-2222-222222222222"],
      shapeError: null,
      toolWarnings: [
        {
          tool: "connector:22222222-2222-2222-2222-222222222222",
          code: "stale_connector",
          message: "gone",
        },
      ],
    });
    const stale = withStale.find((c) => c.id === "tools_resolve");
    expect(stale?.status).toBe("warn");

    // No warnings → the check is omitted entirely (no noise row).
    const clean = assembleStaticChecks({
      status: "published",
      instructions: "You are an expert.",
      allowedSkills: ["research"],
      allowedTools: ["web_search"],
      shapeError: null,
      toolWarnings: [],
    });
    expect(clean.find((c) => c.id === "tools_resolve")).toBeUndefined();
  });
});

describe("scoreReadiness", () => {
  const pass = { id: "x", label: "X", status: "pass" as const, detail: "" };
  const warn = { id: "y", label: "Y", status: "warn" as const, detail: "" };
  const fail = { id: "z", label: "Z", status: "fail" as const, detail: "" };

  it("red on any failed check", () => {
    expect(scoreReadiness([pass, fail], [])).toBe("red");
  });
  it("amber on a warning", () => {
    expect(scoreReadiness([pass, warn], [])).toBe("amber");
  });
  it("amber on an unreachable skill even when checks pass", () => {
    expect(scoreReadiness([pass], [{ skillId: "research", reachable: false, note: "" }])).toBe(
      "amber"
    );
  });
  it("green when all checks pass and all skills reachable", () => {
    expect(scoreReadiness([pass], [{ skillId: "research", reachable: true, note: "" }])).toBe(
      "green"
    );
  });
});

describe("diffRegressions", () => {
  it("is empty on the first run (no prior)", () => {
    expect(diffRegressions({ checks: [], skillAssessments: [] }, null)).toEqual([]);
  });

  it("flags a skill that was reachable before and isn't now", () => {
    const regs = diffRegressions(
      { checks: [], skillAssessments: [{ skillId: "research", reachable: false, note: "" }] },
      { checks: [], skillAssessments: [{ skillId: "research", reachable: true, note: "" }] }
    );
    expect(regs.some((r) => r.includes("research"))).toBe(true);
  });

  it("flags a check that went from pass to warn/fail", () => {
    const regs = diffRegressions(
      {
        checks: [{ id: "published", label: "Published", status: "warn", detail: "" }],
        skillAssessments: [],
      },
      {
        checks: [{ id: "published", label: "Published", status: "pass", detail: "" }],
        skillAssessments: [],
      }
    );
    expect(regs.some((r) => r.includes("Published"))).toBe(true);
  });

  it("does not flag improvements (warn → pass)", () => {
    const regs = diffRegressions(
      {
        checks: [{ id: "published", label: "Published", status: "pass", detail: "" }],
        skillAssessments: [],
      },
      {
        checks: [{ id: "published", label: "Published", status: "warn", detail: "" }],
        skillAssessments: [],
      }
    );
    expect(regs).toEqual([]);
  });
});

describe("readinessSummary", () => {
  it("names unreachable skills in the amber summary", () => {
    const s = readinessSummary("amber", [{ skillId: "swot", reachable: false, note: "" }]);
    expect(s).toContain("swot");
  });
});
