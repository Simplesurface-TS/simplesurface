/**
 * Unit tests for the DevOps live-CI/CD collector (lib/devops/cicd.ts).
 *
 * fetch + the GCP token are injected so the mapping + per-source guarding
 * are exercised offline (no real GCP/GitHub calls). Each source must
 * degrade independently to `{ ok: false, error }`.
 */

import { describe, expect, it, vi } from "vitest";
import { collectCicd } from "../cicd.js";

function res(ok: boolean, data: unknown, status = 200): Response {
  return { ok, status, json: async () => data } as unknown as Response;
}

function routedFetch(map: { cloudbuild?: Response; scheduler?: Response; github?: Response }) {
  return vi.fn(async (url: string | URL) => {
    const u = String(url);
    if (u.includes("cloudbuild.googleapis.com")) {
      if (!map.cloudbuild) throw new Error("unexpected cloudbuild call");
      return map.cloudbuild;
    }
    if (u.includes("cloudscheduler.googleapis.com")) {
      if (!map.scheduler) throw new Error("unexpected scheduler call");
      return map.scheduler;
    }
    if (u.includes("api.github.com")) {
      if (!map.github) throw new Error("unexpected github call");
      return map.github;
    }
    throw new Error(`unexpected url ${u}`);
  }) as unknown as typeof fetch;
}

const cfg = {
  project: "p",
  schedulerRegion: "asia-south1",
  schedulerJobId: "job",
  githubRepo: "o/r",
  githubToken: "ghtok",
  timeoutMs: 2000,
};

describe("collectCicd", () => {
  it("maps all three sources on success", async () => {
    const fetchImpl = routedFetch({
      cloudbuild: res(true, {
        builds: [
          {
            id: "b1",
            status: "SUCCESS",
            createTime: "2026-06-15T08:00:00Z",
            substitutions: { SHORT_SHA: "abc1234" },
          },
        ],
      }),
      scheduler: res(true, {
        state: "ENABLED",
        schedule: "0 2 * * *",
        lastAttemptTime: "2026-06-15T02:00:00Z",
        scheduleTime: "2026-06-16T02:00:00Z",
      }),
      github: res(true, {
        workflow_runs: [
          {
            display_title: "CI",
            status: "completed",
            conclusion: "success",
            head_branch: "main",
            event: "push",
            created_at: "2026-06-15T07:00:00Z",
          },
        ],
      }),
    });
    const report = await collectCicd(cfg, { fetchImpl, gcpToken: async () => "tok" });
    expect(report.available).toBe(true);
    expect(report.cloudBuild.ok).toBe(true);
    expect(report.cloudBuild.data?.[0]).toMatchObject({
      id: "b1",
      status: "SUCCESS",
      sha: "abc1234",
    });
    expect(report.scheduler.data).toMatchObject({ state: "ENABLED", schedule: "0 2 * * *" });
    expect(report.github.data?.[0]).toMatchObject({
      title: "CI",
      conclusion: "success",
      branch: "main",
    });
  });

  it("degrades each source independently (a 403 on one doesn't sink the others)", async () => {
    const fetchImpl = routedFetch({
      cloudbuild: res(false, {}, 403),
      scheduler: res(true, { state: "ENABLED" }),
      github: res(true, { workflow_runs: [] }),
    });
    const report = await collectCicd(cfg, { fetchImpl, gcpToken: async () => "tok" });
    expect(report.cloudBuild.ok).toBe(false);
    expect(report.cloudBuild.error).toContain("403");
    expect(report.scheduler.ok).toBe(true);
    expect(report.github.ok).toBe(true);
  });

  it("fails the GCP sources when no token, but github uses its own token", async () => {
    const fetchImpl = routedFetch({ github: res(true, { workflow_runs: [] }) });
    const report = await collectCicd(cfg, { fetchImpl, gcpToken: async () => null });
    expect(report.cloudBuild.ok).toBe(false);
    expect(report.scheduler.ok).toBe(false);
    expect(report.github.ok).toBe(true);
  });

  it("marks github not_configured when its token is absent", async () => {
    const fetchImpl = routedFetch({
      cloudbuild: res(true, { builds: [] }),
      scheduler: res(true, { state: "ENABLED" }),
    });
    const report = await collectCicd(
      { ...cfg, githubToken: undefined },
      { fetchImpl, gcpToken: async () => "tok" }
    );
    expect(report.github.ok).toBe(false);
    expect(report.github.error).toBe("not_configured");
  });
});
