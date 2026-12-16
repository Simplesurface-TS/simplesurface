"use client";

/**
 * /admin/devops — the cockpit "DevOps" tile.
 *
 * Top: self-reported deploy/runtime status (revision, commit, DB health,
 * runtime config flags — booleans only). Bottom: live CI/CD — recent
 * Cloud Build deploys, the hard-delete-sweep scheduler job, and recent
 * GitHub Actions runs, each independently degraded ("unavailable: …")
 * if its source can't be reached, so one failure never blanks the tile.
 *
 * Text-first per the "simple is beautiful" directive.
 */

import { useEffect, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { apiFetch } from "@/lib/api";

interface SourceResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}
interface BuildSummary {
  id: string;
  status: string;
  sha: string | null;
  createTime: string | null;
}
interface SchedulerSummary {
  state: string | null;
  schedule: string | null;
  lastAttemptTime: string | null;
  nextScheduleTime: string | null;
}
interface GithubRunSummary {
  title: string;
  status: string;
  conclusion: string | null;
  branch: string | null;
  event: string | null;
  createdAt: string | null;
}
type Cicd =
  | { available: false; note: string }
  | {
      available: true;
      cloudBuild: SourceResult<BuildSummary[]>;
      scheduler: SourceResult<SchedulerSummary>;
      github: SourceResult<GithubRunSummary[]>;
    };

interface DevopsResponse {
  deploy: {
    revision: string | null;
    service: string | null;
    commitSha: string | null;
    nodeEnv: string | null;
    nodeVersion: string;
    uptimeSeconds: number;
  };
  health: { db: "ok" | "down" };
  config: {
    // null when the billing_settings read failed (DB wedged) — the tile
    // stays up and reports "unknown" rather than 500-ing.
    enforcementMode: "off" | "warn" | "enforce" | null;
    /** Review H2: false (with a plain warning) whenever the mode is not enforce. */
    enforcementPinned?: boolean;
    enforcementWarning?: string | null;
    sseResume: boolean;
    redisConfigured: boolean;
    cronConfigured: boolean;
    gatewayConfigured: boolean;
  };
  cicd: Cicd;
}

function formatUptime(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function fmtTime(iso: string | null): string {
  return iso ? iso.slice(0, 16).replace("T", " ") : "—";
}

type Tone = "good" | "warn" | "bad";

function buildTone(status: string): Tone {
  if (status === "SUCCESS") return "good";
  if (status === "FAILURE" || status === "TIMEOUT" || status === "CANCELLED") return "bad";
  return "warn";
}
function ghTone(conclusion: string | null): Tone {
  if (conclusion === "success") return "good";
  if (conclusion === null) return "warn"; // queued / in_progress
  return "bad"; // failure / cancelled / timed_out
}

function Badge({ label, tone }: { label: string; tone: Tone }) {
  const cls =
    tone === "good"
      ? "bg-green-50 text-green-700 border-green-200"
      : tone === "warn"
        ? "bg-amber-50 text-amber-700 border-amber-200"
        : "bg-red-50 text-red-700 border-red-200";
  return <span className={`rounded border px-2 py-0.5 text-xs font-medium ${cls}`}>{label}</span>;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <span className="text-sm text-gray-500">{label}</span>
      <span className="text-right text-sm font-medium text-gray-900">{children}</span>
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
      <h2 className="mb-2 border-b border-gray-100 pb-2 text-sm font-semibold text-gray-900">
        {title}
      </h2>
      <div className="divide-y divide-gray-50">{children}</div>
    </section>
  );
}

function Unavailable({ error }: { error?: string }) {
  return <p className="py-2 text-xs text-gray-500">unavailable{error ? ` — ${error}` : ""}</p>;
}

function CicdSection({ cicd }: { cicd: Cicd }) {
  if (!cicd.available) {
    return (
      <section className="mt-4 rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
        <h2 className="mb-2 text-sm font-semibold text-gray-900">CI/CD</h2>
        <p className="text-sm text-gray-500">{cicd.note}</p>
      </section>
    );
  }
  return (
    <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
      <Card title="Cloud Build · recent deploys">
        {!cicd.cloudBuild.ok ? (
          <Unavailable error={cicd.cloudBuild.error} />
        ) : (cicd.cloudBuild.data ?? []).length === 0 ? (
          <p className="py-2 text-xs text-gray-500">No recent builds.</p>
        ) : (
          (cicd.cloudBuild.data ?? []).map((b) => (
            <div key={b.id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
              <span className="font-mono text-xs text-gray-700">{b.sha ?? b.id.slice(0, 8)}</span>
              <span className="text-xs text-gray-500">{fmtTime(b.createTime)}</span>
              <Badge label={b.status} tone={buildTone(b.status)} />
            </div>
          ))
        )}
      </Card>

      <Card title="Scheduler · hard-delete-sweep">
        {!cicd.scheduler.ok ? (
          <Unavailable error={cicd.scheduler.error} />
        ) : (
          <>
            <Row label="State">
              <Badge
                label={cicd.scheduler.data?.state ?? "—"}
                tone={cicd.scheduler.data?.state === "ENABLED" ? "good" : "warn"}
              />
            </Row>
            <Row label="Schedule">
              <span className="font-mono text-xs">{cicd.scheduler.data?.schedule ?? "—"}</span>
            </Row>
            <Row label="Last run">{fmtTime(cicd.scheduler.data?.lastAttemptTime ?? null)}</Row>
            <Row label="Next run">{fmtTime(cicd.scheduler.data?.nextScheduleTime ?? null)}</Row>
          </>
        )}
      </Card>

      <Card title="GitHub Actions · recent CI">
        {!cicd.github.ok ? (
          <Unavailable error={cicd.github.error} />
        ) : (cicd.github.data ?? []).length === 0 ? (
          <p className="py-2 text-xs text-gray-500">No recent runs.</p>
        ) : (
          (cicd.github.data ?? []).map((r, i) => (
            <div key={i} className="py-1.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs text-gray-700">{r.branch ?? "—"}</span>
                <Badge label={r.conclusion ?? r.status} tone={ghTone(r.conclusion)} />
              </div>
              <div className="text-xs text-gray-400">{fmtTime(r.createdAt)}</div>
            </div>
          ))
        )}
      </Card>
    </div>
  );
}

export default function AdminDevopsPage() {
  const { isLoaded: clerkLoaded, isSignedIn } = useAuth();
  const [data, setData] = useState<DevopsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!clerkLoaded || !isSignedIn) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiFetch<DevopsResponse>("/admin/devops")
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message ?? "Failed to load devops");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clerkLoaded, isSignedIn]);

  return (
    <div className="p-6">
      <div className="mb-5">
        <h1 className="text-xl font-semibold">DevOps</h1>
        <p className="mt-1 text-sm text-gray-500">
          What&apos;s deployed right now, how it&apos;s running, and the latest builds &amp; CI.
        </p>
      </div>

      {error ? (
        <div className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : loading || !data ? (
        <div className="rounded border border-gray-200 bg-white p-8 text-sm text-gray-500">
          Loading devops…
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <Card title="Deploy">
              <Row label="Revision">
                <span className="font-mono text-xs">{data.deploy.revision ?? "—"}</span>
              </Row>
              <Row label="Commit">
                <span className="font-mono text-xs">
                  {data.deploy.commitSha ? data.deploy.commitSha.slice(0, 12) : "—"}
                </span>
              </Row>
              <Row label="Service">{data.deploy.service ?? "—"}</Row>
              <Row label="Environment">{data.deploy.nodeEnv ?? "—"}</Row>
              <Row label="Node">
                <span className="font-mono text-xs">{data.deploy.nodeVersion}</span>
              </Row>
              <Row label="Uptime">{formatUptime(data.deploy.uptimeSeconds)}</Row>
            </Card>

            <Card title="Health">
              <Row label="Database">
                <Badge
                  label={data.health.db === "ok" ? "ok" : "down"}
                  tone={data.health.db === "ok" ? "good" : "bad"}
                />
              </Row>
            </Card>

            <Card title="Runtime config">
              <Row label="Credit enforcement">
                <Badge
                  label={data.config.enforcementMode ?? "unknown"}
                  tone={
                    data.config.enforcementMode === "enforce"
                      ? "good"
                      : data.config.enforcementMode === "warn"
                        ? "warn"
                        : "bad"
                  }
                />
              </Row>
              {data.config.enforcementMode !== "enforce" ? (
                <p
                  role="alert"
                  data-testid="devops-enforcement-warning"
                  className="mb-2 rounded border border-red-300 bg-red-50 px-2 py-1 text-xs text-red-800"
                >
                  {data.config.enforcementWarning ??
                    "Credit enforcement is not 'enforce': balances can run below $0."}
                </p>
              ) : null}
              <Row label="SSE resume">
                <Badge
                  label={data.config.sseResume ? "on" : "off"}
                  tone={data.config.sseResume ? "good" : "warn"}
                />
              </Row>
              <Row label="Redis">
                <Badge
                  label={data.config.redisConfigured ? "wired" : "unset"}
                  tone={data.config.redisConfigured ? "good" : "warn"}
                />
              </Row>
              <Row label="Cron auth">
                <Badge
                  label={data.config.cronConfigured ? "wired" : "unset"}
                  tone={data.config.cronConfigured ? "good" : "warn"}
                />
              </Row>
              <Row label="Payment gateway">
                <Badge
                  label={data.config.gatewayConfigured ? "wired" : "unset"}
                  tone={data.config.gatewayConfigured ? "good" : "warn"}
                />
              </Row>
            </Card>
          </div>

          <CicdSection cicd={data.cicd} />
        </>
      )}
    </div>
  );
}
