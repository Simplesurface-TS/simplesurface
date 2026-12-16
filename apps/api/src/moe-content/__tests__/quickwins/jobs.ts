/** The jobs area's quick-win outputs (see harness.ts): the offer, the job runner, the Excel maker. */
import { composeJobs } from "./jobs-probe.js";
import type { AreaHarness } from "./harness.js";

export const harness: AreaHarness = {
  area: "jobs",
  compose: composeJobs,
  readAtSite: {
    // F1 timer: read as a running job is read (lib/__tests__/file-job-timing.test.ts runs it).
    "copy:jobs.RUNNING_LINE": {
      file: "lib/file-job-timing.ts",
      reads: ['defineTable("copy:jobs.RUNNING_LINE"', "const words = runningWords();"],
    },
    // Decks S4: a change card for a file that is gone, or a change already running on it.
    "copy:jobs.EDIT": {
      file: "lib/file-jobs.ts",
      reads: [
        "editRefusals().not_found",
        "editRefusals().running",
        "editRefusals().unsaved",
        "editRefusals().card_changed",
      ],
    },
    // The beat's interval: a timer inside the run, which no fixture waits on (the fake services beat every 5 ms).
    "setting:jobs.heartbeat_ms": {
      file: "lib/file-jobs.ts",
      reads: ["svc.heartbeatMs ?? heartbeatMs()"],
    },
    // simplesheets phase 0: read on a workbook's delivery and as its Ties sheet is written (sheets.test.ts runs both).
    "setting:sheets.engine_values": {
      file: "sheets/switch.ts",
      reads: ["engineValuesSetting() === 1"],
    },
    "copy:sheets.TIES": { file: "file-maker/sheets.ts", reads: ["tiesWords()"] },
    // The delivery pass: read as a workbook is delivered (sheets.test.ts runs it on and off).
    "setting:sheets.polish": { file: "sheets/switch.ts", reads: ["polishSetting() === 1"] },
    // simplesheets phase 1: read as a simplesheet is built (sheets/__tests__/maker.test.ts runs the loop with them).
    "setting:sheets.simplesheets": {
      file: "sheets/switch.ts",
      reads: ["simplesheetsSetting() === 1"],
    },
    "setting:sheets.jump_ratio": {
      file: "file-maker/simplesheet.ts",
      reads: ["jumpRatio: jumpRatio()"],
    },
    "rule:sheets.ANALYST_WORDS": {
      file: "file-maker/simplesheet.ts",
      reads: ["analystWords: analystWords()"],
    },
    // simplesheets round 3 (18 Nov re-test 2): read as inputs are reconciled (sheets/__tests__/walk-18nov-r3.test.ts).
    "rule:sheets.MOES_OWN": { file: "sheets/provenance.ts", reads: ["const cue = moesOwnCue();"] },
    "rule:sheets.SCENARIO_WORDS": {
      file: "sheets/provenance.ts",
      reads: ["const scenario = scenarioWords();"],
    },
    "setting:sheets.number_run_pct": {
      file: "sheets/provenance.ts",
      reads: ["numberRunPct() / 100"],
    },
    "rule:sheets.SCENARIO_ASK": {
      file: "file-maker/simplesheet.ts",
      reads: ["scenarioAsk().test("],
    },
    "prompt:sheets.RULES": { file: "file-maker/loop.ts", reads: ["${simplesheetRules()}"] },
    "prompt:sheets.ASSUMPTIONS": {
      file: "file-maker/job.ts",
      reads: ["fill(assumptionsWords(), {"],
    },
    "prompt:sheets.INPUTS_PROBLEMS": {
      file: "file-maker/simplesheet.ts",
      reads: ["const words = inputsProblems();"],
    },
    "prompt:sheets.FINDINGS": {
      file: "file-maker/simplesheet.ts",
      reads: ["const words = findingWords();"],
    },
    "prompt:sheets.REVIEW": { file: "file-maker/simplesheet.ts", reads: ["fill(reviewWords(), {"] },
    "copy:sheets.SOURCES": { file: "file-maker/simplesheet.ts", reads: ["sourcesWords()"] },
    "prompt:sheets.TIES_PROBLEMS": {
      file: "file-maker/sheets.ts",
      reads: ["const t = tiesProblems();"],
    },
    // simplesheets phase 1 fixes (18 Nov walk): each read on the path its test runs (walk-18nov, provenance, maker tests).
    "copy:maker.NO_CODE": { file: "file-maker/loop.ts", reads: ["const w = noCodeWords();"] },
    "model:maker_fallback.casual": {
      file: "file-maker/job.ts",
      reads: ["const pick = FALLBACK_KEYS[tier]();"],
    },
    "model:maker_fallback.serious": {
      file: "file-maker/job.ts",
      reads: ["const pick = FALLBACK_KEYS[tier]();"],
    },
    "copy:simplesheet.MADE": { file: "file-maker/outcome.ts", reads: ["const w = madeWords();"] },
    "prompt:simplesheet.BRIEFING_INPUTS": {
      file: "file-maker/outcome.ts",
      reads: ["fill(briefingInputs(), {"],
    },
    "prompt:sheets.FIGURES": { file: "file-maker/job.ts", reads: ["fill(figuresWords(), {"] },
    // A simplesheet's sourcing, per figure: read as Moe's briefing and edit_simplesheet's result are written
    // (sheets/__tests__/sourcing.test.ts and tool.test.ts run both).
    "prompt:simplesheet.PROVENANCE": {
      file: "sheets/sourcing.ts",
      reads: ["const w = provenanceWords();"],
    },
    "prompt:simplesheet.SOURCING": { file: "sheets/sourcing.ts", reads: ["sourcingRule()"] },
    // simplesheets round 2 (18 Nov re-walk): read on the paths walk-18nov-r2.test.ts runs.
    "copy:maker.LEFT_OUT": { file: "file-maker/outcome.ts", reads: ["const w = leftOutWords();"] },
    "prompt:sheets.MOE_FILE": {
      file: "file-maker/loop.ts",
      reads: ["fill(moeFileHead(), { title: s.title })"],
    },
    "copy:asks.CARRIED_OVER": {
      file: "moe-next/asks.ts",
      reads: ["fill(carriedOver(), { name: m.source })"],
    },
    "prompt:briefing.SIMPLESHEET_KIND": {
      file: "routes/moe/briefing.ts",
      reads: ["simplesheetKind()"],
    },
    // The card's tick while a model call is in flight: a timer no fixture waits on.
    "setting:maker.tick_ms": { file: "file-maker/loop.ts", reads: ["const tick = tickMs();"] },
    // The fix budget a chat file runs under: read as the job starts its maker (chat-job.test.ts runs it both ways).
    "setting:maker.fix_budget_pct": {
      file: "file-maker/job.ts",
      reads: ['(fixBudgetPct() / 100) * typicalCostUsd(modelFor(tier, "maker"))'],
    },
  },
};
