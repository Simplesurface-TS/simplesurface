/**
 * Golden conversations: the one command that reports a run.
 *
 * The set RUNS on the bench (Evals tab → set "Golden conversations" → Run), through the bench's one eval runner, on the
 * published set or on your draft ("Run on my drafts"). This command then prints that run: pass or fail per
 * conversation, each failing check in a line, the cost (Moe's turns plus the grader), and a link to each recorded chat
 * on the bench.
 *
 *   BENCH_TOKEN=<a Clerk session token of a platform admin> \
 *     pnpm --filter @simplesurface/api exec tsx scripts/bench-report.ts --env review [--set golden-conversations] [--batch <id>]
 *
 * --env review | local, or --api <url> --web <url>. The live service is refused. Without --batch, the newest batch of
 * the set. Exit code 0 when every graded turn passed, 1 when one failed, 2 on a usage or read problem. The token is
 * read from the environment and never printed.
 */
import type { BenchBatchSummary, BenchResultRow } from "@simplesurface/shared";

const ENVS: Record<string, { api: string; web: string }> = {
  review: { api: "https://api-review.example.com", web: "https://review.example.com" },
  local: { api: "http://localhost:8080", web: "https://local.simplesurface.ai" },
};
/** Hosts this command never reads: the live service. */
const LIVE = /^https?:\/\/(?:api\.|www\.)?simplesurface\.ai(?:\/|$)/i;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function fail(line: string): never {
  console.error(line);
  process.exit(2);
}

async function get<T>(api: string, token: string, path: string): Promise<T> {
  const res = await fetch(`${api}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok)
    fail(
      `GET ${path} answered ${res.status}${res.status === 401 ? " (the token is missing or expired: copy a fresh one)" : ""}`
    );
  return (await res.json()) as T;
}

const usd = (n: number): string => `$${n.toFixed(4)}`;

async function main() {
  const envName = arg("env");
  const env = envName ? ENVS[envName] : undefined;
  if (envName && !env) fail(`Unknown --env ${envName}: use review or local, or --api and --web.`);
  const api = (arg("api") ?? env?.api ?? "").replace(/\/$/, "");
  const web = (arg("web") ?? env?.web ?? "").replace(/\/$/, "");
  if (!api || !web) fail("Say where: --env review | local, or --api <url> --web <url>.");
  if (LIVE.test(api) || LIVE.test(web)) fail("This command does not read the live service.");
  const token = process.env.BENCH_TOKEN?.trim();
  if (!token)
    fail("Set BENCH_TOKEN to a platform admin's Clerk session token (it is not printed).");
  const setId = arg("set") ?? "golden-conversations";

  let batchId = arg("batch");
  const { batches } = await get<{ batches: BenchBatchSummary[] }>(
    api,
    token,
    `/admin/moe/bench/batches?setId=${encodeURIComponent(setId)}`
  );
  const batch = batchId ? batches.find((b) => b.batchId === batchId) : batches[0];
  if (!batch)
    fail(
      batchId
        ? `No batch ${batchId} of ${setId} among the newest 20.`
        : `${setId} has not been run yet.`
    );
  batchId = batch.batchId;
  const { results } = await get<{ results: BenchResultRow[] }>(
    api,
    token,
    `/admin/moe/bench/results?batchId=${encodeURIComponent(batchId)}`
  );

  // One block per conversation, in the order it ran.
  const cases = new Map<string, BenchResultRow[]>();
  for (const r of results) cases.set(r.caseId, [...(cases.get(r.caseId) ?? []), r]);
  let turnUsd = 0;
  let judgeUsd = 0;
  let failed = 0;
  console.log(`${setId} · batch ${batchId} · ${batch.createdAt} · ${batch.tier} tier · ${api}`);
  for (const [caseId, rows] of cases) {
    const ok = rows.every((r) => r.passed);
    if (!ok) failed += 1;
    const cJudge = rows.reduce((n, r) => n + r.checks.reduce((m, c) => m + (c.usd ?? 0), 0), 0);
    const cTurn = rows.reduce((n, r) => n + r.usd, 0);
    turnUsd += cTurn;
    judgeUsd += cJudge;
    console.log(
      `\n${ok ? "PASS" : "FAIL"}  ${caseId}  (${usd(cTurn)} Moe + ${usd(cJudge)} grader)  ${web}/admin/moe/bench?follow=${rows[0]!.runId}`
    );
    for (const r of rows) {
      const bad = r.checks.filter((c) => !c.pass);
      console.log(
        `  turn ${r.turnIndex + 1}: ${r.passed ? "pass" : `${bad.length} failing`} · ${usd(r.usd)} · ${Math.round(r.ms / 100) / 10} s`
      );
      for (const c of bad) console.log(`    - ${c.type}: ${c.detail}`);
    }
  }
  console.log(
    `\n${cases.size - failed} of ${cases.size} conversations passed · ${results.filter((r) => r.passed).length} of ${results.length} turns · cost ${usd(turnUsd + judgeUsd)} (Moe ${usd(turnUsd)}, grader ${usd(judgeUsd)})`
  );
  process.exit(failed ? 1 : 0);
}

void main().catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));
