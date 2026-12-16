// launch.ts unit tests — no real network call, no real GCP auth (STAGING-LIVE-RUNS-SCOPE
// 2026-09-25 §3 Round 2). fetchImpl/gcpToken are injected exactly like lib/devops/cicd.ts's own
// tested pattern, which this file's shape mirrors.
import { describe, expect, it, vi } from "vitest";
import { launchEngineRun } from "../launch.js";

describe("launchEngineRun", () => {
  it("does nothing when ENGINE_RUNS_JOB is empty — no token fetched, no fetch made", async () => {
    const fetchImpl = vi.fn();
    const gcpToken = vi.fn();
    await launchEngineRun("run-1", { env: { ENGINE_RUNS_JOB: "" }, fetchImpl, gcpToken });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(gcpToken).not.toHaveBeenCalled();
  });

  it("does nothing when ENGINE_RUNS_JOB is unset", async () => {
    const fetchImpl = vi.fn();
    await launchEngineRun("run-1", { env: {}, fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("throws when configured but GCP_PROJECT_ID is missing", async () => {
    await expect(
      launchEngineRun("run-1", { env: { ENGINE_RUNS_JOB: "blitz-v3-engine-job-preview" } })
    ).rejects.toThrow(/GCP_PROJECT_ID/);
  });

  it("POSTs jobs/<name>:run with a bearer token in the configured project/region", async () => {
    const fetchImpl = vi.fn(async (url: string, _init?: RequestInit) => {
      expect(url).toBe(
        "https://run.googleapis.com/v2/projects/proj-1/locations/asia-south1/jobs/blitz-v3-engine-job-preview:run"
      );
      return new Response("{}", { status: 200 });
    });
    const gcpToken = vi.fn(async () => "test-token");

    await launchEngineRun("run-1", {
      env: { ENGINE_RUNS_JOB: "blitz-v3-engine-job-preview", GCP_PROJECT_ID: "proj-1" },
      fetchImpl: fetchImpl as unknown as typeof fetch,
      gcpToken,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0];
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
  });

  it("throws with the response body when the Admin API rejects the call", async () => {
    const fetchImpl = vi.fn(async () => new Response("job not found", { status: 404 }));
    await expect(
      launchEngineRun("run-1", {
        env: { ENGINE_RUNS_JOB: "missing-job", GCP_PROJECT_ID: "proj-1" },
        fetchImpl: fetchImpl as unknown as typeof fetch,
        gcpToken: async () => "test-token",
      })
    ).rejects.toThrow(/404/);
  });

  it("throws when no GCP token is available", async () => {
    await expect(
      launchEngineRun("run-1", {
        env: { ENGINE_RUNS_JOB: "blitz-v3-engine-job-preview", GCP_PROJECT_ID: "proj-1" },
        fetchImpl: vi.fn() as unknown as typeof fetch,
        gcpToken: async () => null,
      })
    ).rejects.toThrow(/no GCP access token/);
  });
});
