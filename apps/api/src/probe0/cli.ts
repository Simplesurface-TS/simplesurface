// Probe-0 CLI (PROBE-0-BRIEF-2026-09-24.md §4, §12 step 0).
// Commands: plan-cost | run [--dry|--live --cap-usd N] | score | audit-pack | audit-merge |
// gold <runDir> <auditFile> (score a run against a checked audit of the same plan, gold.ts).
// Every command takes --plan <id> (data/<id>.plan.json + registry; default section-a).
// Invoke with: pnpm --filter @simplesurface/api exec tsx src/probe0/cli.ts <command> [flags]
//
// --dry is the default for `run`. --live refuses to start unless every one of the checks in
// runLiveRefusalChecks() passes, in the order the brief lists them (§2.6). The builder never
// passes --live (§2.7) -- these refusals are exercised here by calling runCli()/parseArgs()
// directly with arguments, never by actually running live.
import { MODELS, type ModelKey } from "../moe-next/models.js";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { installDryWire } from "./dry/wire.js";
import { DEFAULT_PLAN_ID, planIdForRun } from "./plan.js";
import {
  HARD_CAP_USD,
  LIVE_WAIT_MS,
  liveWait,
  refuseDryUnderCloudRunJob,
  runLiveRefusalChecks,
} from "./guards.js";

// Round 1 (STAGING-LIVE-RUNS-SCOPE-2026-09-25.md item 7): the live-run refusal checks moved to
// guards.ts so the engine-runs job can reuse them without importing this file's argv-parsing
// surface. Re-exported here, unchanged, so cli.ts's own callers/tests keep importing them from
// "../cli.js" with identical behaviour.
export { HARD_CAP_USD, LIVE_WAIT_MS, liveWait, runLiveRefusalChecks };

// §2.9/§4: run output lives outside every repo/worktree, in one fixed folder on this machine
// (a local-only probe tool, never deployed). Set PROBE0_RUNS_ROOT to choose the folder.
const PROBE0_RUNS_ROOT = process.env.PROBE0_RUNS_ROOT ?? "./probe0-runs";

function timestampId(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

/** `run`'s own output folder: an explicit positional path (rest[0]) if given, else a fresh
 *  timestamped folder under PROBE0_RUNS_ROOT, tagged dry/live/replay so a folder's own name
 *  always says which kind of run wrote it. */
function newRunDir(rest: string[], tag: "dry" | "live" | "replay"): string {
  if (rest[0]) return rest[0];
  return join(PROBE0_RUNS_ROOT, `${timestampId()}-${tag}`);
}

/** `score`/`audit-pack`/`audit-merge` all take the run folder to act on as their one positional
 *  argument -- `run`'s own printed "wrote <dir>" line is exactly what a caller pastes in here. */
function requireRunDir(rest: string[]): string {
  const dir = rest[0];
  if (!dir)
    throw new Error(
      'pass the run folder as the first argument, e.g. "score C:\\...\\probe0-runs\\<runId>" (the path `run` printed)'
    );
  if (!existsSync(dir)) throw new Error(`run folder not found: ${dir}`);
  return dir;
}

export type ParsedArgs = {
  command: "plan-cost" | "run" | "score" | "audit-pack" | "audit-merge" | "gold";
  dry: boolean;
  live: boolean;
  capUsd: number | null;
  allowCapAbove150: boolean;
  /** `run --replay <savedRunDir>`: re-run the model steps on a saved run's own pages, no new
   *  searches or reads (§ replay). null when --replay was not given. */
  replay: string | null;
  /** `--plan <id>`; null when not given (run and plan-cost then use section-a; score and the
   *  audit commands use the plan the run folder recorded). */
  planId: string | null;
  /** `--labeller on|off` (default on): the meaning check on every accepted value (labeller.ts). */
  labeller: boolean;
  /** `--chase on|off` (default off, CEO 2026-09-25): the chase stage after lap 2a (run.ts). */
  chase: boolean;
  /** `--labeller-model <key>`: the meaning check's model for this run (labeller.ts LABELLER_MODEL when not given). */
  labellerModel?: ModelKey;
  /** `--pointer-reasoning off|on` (default off): DeepSeek reasoning on the pointer and re-pick calls. */
  pointerReasoning: "off" | "on";
  rest: string[];
};

const KNOWN_COMMANDS = ["plan-cost", "run", "score", "audit-pack", "audit-merge", "gold"] as const;

export function parseArgs(argv: string[]): ParsedArgs {
  const [command, ...rest] = argv;
  if (!command || !(KNOWN_COMMANDS as readonly string[]).includes(command)) {
    throw new Error(
      `unknown command: ${command ?? "(none)"}. Expected one of: ${KNOWN_COMMANDS.join(" | ")}`
    );
  }
  let live = false;
  let dry = true;
  let capUsd: number | null = null;
  let allowCapAbove150 = false;
  let replay: string | null = null;
  let planId: string | null = null;
  let labeller = true;
  let chase = false;
  let labellerModel: ModelKey | undefined;
  let pointerReasoning: "off" | "on" = "off";
  const leftover: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--live") {
      live = true;
      dry = false;
    } else if (arg === "--dry") {
      dry = true;
      live = false;
    } else if (arg === "--cap-usd") {
      const next = rest[++i];
      capUsd = next === undefined ? Number.NaN : Number(next);
    } else if (arg === "--allow-cap-above-1.50") {
      allowCapAbove150 = true;
    } else if (arg === "--replay") {
      replay = rest[++i] ?? null;
    } else if (arg === "--plan") {
      const id = rest[++i];
      if (!id || id.startsWith("--"))
        throw new Error("--plan needs a plan id, e.g. --plan section-b");
      planId = id;
    } else if (arg === "--labeller-model") {
      const v = rest[++i];
      if (!v || !(v in MODELS))
        throw new Error(
          `--labeller-model needs a model key, one of: ${Object.keys(MODELS).join(", ")}`
        );
      labellerModel = v as ModelKey;
    } else if (arg === "--chase") {
      const v = rest[++i];
      if (v !== "on" && v !== "off") throw new Error("--chase needs on or off");
      chase = v === "on";
    } else if (arg === "--labeller") {
      const v = rest[++i];
      if (v !== "on" && v !== "off") throw new Error("--labeller needs on or off");
      labeller = v === "on";
    } else if (arg === "--pointer-reasoning") {
      const v = rest[++i];
      if (v !== "on" && v !== "off") throw new Error("--pointer-reasoning needs on or off");
      pointerReasoning = v;
    } else if (arg !== undefined) {
      leftover.push(arg);
    }
  }
  return {
    command: command as ParsedArgs["command"],
    dry,
    live,
    capUsd,
    allowCapAbove150,
    replay,
    planId,
    labeller,
    pointerReasoning,
    chase,
    labellerModel,
    rest: leftover,
  };
}

async function runCommand(args: ParsedArgs): Promise<void> {
  switch (args.command) {
    case "plan-cost": {
      const { printPlanCost } = await import("./cost-model.js");
      printPlanCost(args.planId ?? DEFAULT_PLAN_ID, {
        labeller: args.labeller,
        chase: args.chase,
        capUsd: args.capUsd ?? undefined,
        labellerModel: args.labellerModel,
      });
      return;
    }
    case "run": {
      if (args.replay) {
        const savedRunDir = args.replay;
        if (!existsSync(savedRunDir)) {
          throw new Error(`--replay refused: saved run folder not found: ${savedRunDir}`);
        }
        // The saved run's own plan (results.json); --plan must agree with it.
        const planId = planIdForRun(savedRunDir, args.planId);
        const { installReplayWire } = await import("./replay/wire.js");
        const { runPipeline } = await import("./run.js");
        if (args.live) {
          runLiveRefusalChecks(args); // same checks as --live, minus EXA_API_KEY (see its own doc comment)
          // Same shape as an ordinary --live run (§9: plan-cost block, then the 10s wait, only
          // then the pipeline) -- but replay's own plan-cost, showing only the stages that
          // actually run, printed before the same wait.
          const { printReplayPlanCost } = await import("./cost-model.js");
          printReplayPlanCost(planId, {
            labeller: args.labeller,
            chase: args.chase,
            capUsd: args.capUsd ?? undefined,
            labellerModel: args.labellerModel,
          });
          await liveWait();
          installReplayWire(savedRunDir, { mode: "live" });
          const runDir = newRunDir(args.rest, "replay");
          mkdirSync(runDir, { recursive: true });
          const outcome = await runPipeline({
            mode: "live",
            capUsd: args.capUsd!,
            runDir,
            replayOf: savedRunDir,
            planId,
            labeller: args.labeller,
            pointerReasoning: args.pointerReasoning,
            chase: args.chase,
            labellerModel: args.labellerModel,
          });
          console.log(
            `probe0 run --replay --live: wrote ${runDir} (replayOf: ${savedRunDir})${outcome.stoppedReason ? ` (stopped: ${outcome.stoppedReason})` : ""}`
          );
          return;
        }
        // --dry (also the default with no --live/--dry flag): a no-spend smoke test of the
        // replay plumbing itself -- Exa from the saved run, models from the existing dry wire
        // (installReplayWire's own mode:"dry" branch routes to dry/wire.ts's dryModelHandler).
        // No refusal checks, no wait, same as an ordinary --dry run -- except the one guard that
        // applies regardless of mode: never inside the engine-runs Cloud Run Job container.
        refuseDryUnderCloudRunJob();
        installReplayWire(savedRunDir, { mode: "dry" });
        const runDir = newRunDir(args.rest, "replay");
        mkdirSync(runDir, { recursive: true });
        const capUsd =
          args.capUsd !== null && !Number.isNaN(args.capUsd) ? args.capUsd : HARD_CAP_USD;
        const outcome = await runPipeline({
          mode: "dry",
          capUsd,
          runDir,
          replayOf: savedRunDir,
          planId,
          labeller: args.labeller,
          pointerReasoning: args.pointerReasoning,
          chase: args.chase,
          labellerModel: args.labellerModel,
        });
        console.log(
          `probe0 run --replay --dry: wrote ${runDir} (replayOf: ${savedRunDir})${outcome.stoppedReason ? ` (stopped: ${outcome.stoppedReason})` : ""}`
        );
        return;
      }
      if (args.live) {
        runLiveRefusalChecks(args);
        // The builder never reaches this branch (§2.7): every refusal above throws first in
        // every case the builder's own commands hit. Left in for a real live run later (§9: the
        // plan-cost block, then the 10s wait, only then the pipeline), never exercised here.
        const { printPlanCost } = await import("./cost-model.js");
        printPlanCost(args.planId ?? DEFAULT_PLAN_ID, {
          labeller: args.labeller,
          chase: args.chase,
          capUsd: args.capUsd ?? undefined,
          labellerModel: args.labellerModel,
        });
        await liveWait();
        const { runPipeline } = await import("./run.js");
        const runDir = newRunDir(args.rest, "live");
        mkdirSync(runDir, { recursive: true });
        const outcome = await runPipeline({
          mode: "live",
          capUsd: args.capUsd!,
          runDir,
          planId: args.planId ?? DEFAULT_PLAN_ID,
          labeller: args.labeller,
          pointerReasoning: args.pointerReasoning,
          chase: args.chase,
          labellerModel: args.labellerModel,
        });
        console.log(
          `probe0 run --live: wrote ${runDir}${outcome.stoppedReason ? ` (stopped: ${outcome.stoppedReason})` : ""}`
        );
        return;
      }
      refuseDryUnderCloudRunJob();
      installDryWire();
      const { runPipeline } = await import("./run.js");
      const runDir = newRunDir(args.rest, "dry");
      mkdirSync(runDir, { recursive: true });
      const capUsd =
        args.capUsd !== null && !Number.isNaN(args.capUsd) ? args.capUsd : HARD_CAP_USD;
      const outcome = await runPipeline({
        mode: "dry",
        capUsd,
        runDir,
        planId: args.planId ?? DEFAULT_PLAN_ID,
        labeller: args.labeller,
        pointerReasoning: args.pointerReasoning,
        chase: args.chase,
        labellerModel: args.labellerModel,
      });
      console.log(
        `probe0 run --dry: wrote ${runDir}${outcome.stoppedReason ? ` (stopped: ${outcome.stoppedReason})` : ""}`
      );
      return;
    }
    case "score": {
      const runDir = requireRunDir(args.rest);
      const { computeScorecard, printScorecard } = await import("./score.js");
      const scorecard = computeScorecard(runDir, args.planId);
      writeFileSync(join(runDir, "scorecard.json"), JSON.stringify(scorecard, null, 2));
      printScorecard(scorecard);
      return;
    }
    case "audit-pack": {
      const runDir = requireRunDir(args.rest);
      const { writeAuditPack } = await import("./audit.js");
      writeAuditPack(runDir, args.planId);
      console.log(`probe0 audit-pack: wrote ${join(runDir, "audit")}`);
      return;
    }
    case "audit-merge": {
      const runDir = requireRunDir(args.rest);
      const { computeAuditMerge, printAuditMerge } = await import("./audit.js");
      const merged = computeAuditMerge(runDir, args.planId);
      writeFileSync(join(runDir, "audit", "merged.json"), JSON.stringify(merged, null, 2));
      printAuditMerge(merged);
      return;
    }
    case "gold": {
      const runDir = requireRunDir(args.rest);
      const auditFile = args.rest[1];
      if (!auditFile)
        throw new Error(
          "pass the checked audit file second: gold <runDir> <audited run folder>/audit/audit.jsonl"
        );
      const { computeGold, printGold } = await import("./gold.js");
      const gold = computeGold(runDir, auditFile);
      writeFileSync(join(runDir, "gold.json"), JSON.stringify(gold, null, 2));
      printGold(gold);
      return;
    }
  }
}

export async function runCli(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  await runCommand(args);
}

const isMain = (() => {
  try {
    return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
})();
if (isMain) {
  runCli(process.argv.slice(2)).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
