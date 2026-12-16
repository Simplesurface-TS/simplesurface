/**
 * Quick-win keys for the jobs area (meta.ts): the offer's report, balance and refusal lines and the sign-off, the job
 * runner's limits, caps and lines, the material a chat file is made from, the Excel maker's limits and caps.
 *
 * Money ($): setting:jobs.sign_off_slides, cap_factor_pct, signed_runaway_pct, soft_runaway_pct, the maker's per-tier
 * cap / time / tokens (setting:maker.<tier>_*), and the balance and sign-off lines. Their ranges stay close to today.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const API = "apps/api/src";
const OFFER = `${API}/document-agents/offer.ts`;
const FILE_JOBS = `${API}/lib/file-jobs.ts`;
const TIMING = `${API}/lib/file-job-timing.ts`;
const FILES_ROUTE = `${API}/routes/moe/files.ts`;
const MATERIAL = `${API}/file-maker/material.ts`;
const LOOP = `${API}/file-maker/loop.ts`;
const JOB = `${API}/file-maker/job.ts`;
const OUTCOME = `${API}/file-maker/outcome.ts`;
const SOURCING = `${API}/sheets/sourcing.ts`;
const SHEETS = `${API}/file-maker/sheets.ts`;
const SHEETS_SWITCH = `${API}/sheets/switch.ts`;
const SHEETS_WORDS = `${API}/sheets/words.ts`;

export const SLOTS: readonly QwSlot[] = [
  // job.offer
  {
    node: "job.offer",
    id: "copy:report-lines",
    kind: "copy",
    label: "Why the simpledoc can't make a file (too short, empty, not found)",
    path: OFFER,
    anchor: "copy:offer.REPORT_LINES",
  },
  {
    node: "job.offer",
    id: "copy:balance",
    kind: "copy",
    label: "The balance lines ($)",
    path: OFFER,
    anchor: "copy:offer.BALANCE",
  },
  {
    node: "job.offer",
    id: "copy:start-refusals",
    kind: "copy",
    label: "Why an offer or a start is refused",
    path: FILE_JOBS,
    anchor: "copy:jobs.REFUSALS",
  },
  {
    node: "job.offer",
    id: "copy:no-report",
    kind: "copy",
    label: "No simpledoc for slides or a DOCX file",
    path: FILES_ROUTE,
    anchor: "copy:jobs.NO_REPORT",
  },
  {
    node: "job.offer",
    id: "config:sign-off",
    kind: "config",
    label: "When a deck needs a signed spend limit ($)",
    path: FILE_JOBS,
    anchor: "setting:jobs.sign_off_slides",
  },
  {
    node: "job.offer",
    id: "copy:sign-off",
    kind: "copy",
    label: "The sign-off line ($)",
    path: FILE_JOBS,
    anchor: "copy:jobs.SIGN_OFF",
  },
  // job.runner
  {
    node: "job.runner",
    id: "config:runner",
    kind: "config",
    label: "Heartbeat and files made at once",
    path: FILE_JOBS,
    anchor: "setting:jobs.heartbeat_ms",
  },
  {
    node: "job.runner",
    id: "config:spend-caps",
    kind: "config",
    label: "Where a job stops on spend ($)",
    path: FILE_JOBS,
    anchor: "setting:jobs.cap_factor_pct",
  },
  {
    node: "job.runner",
    id: "config:material",
    kind: "config",
    label: "The material a file from the chat is made from",
    path: MATERIAL,
    anchor: "setting:maker.default_answers",
  },
  {
    node: "job.runner",
    id: "copy:running-line",
    kind: "copy",
    label: "The running card's line: a deck's count, the time left, taking longer than usual",
    path: TIMING,
    anchor: "copy:jobs.RUNNING_LINE",
  },
  {
    node: "job.runner",
    id: "copy:job-lines",
    kind: "copy",
    label: "A job's lines: already being made, not on this server, stopped, interrupted",
    path: FILE_JOBS,
    anchor: "copy:jobs.STOPPED",
  },
  // job.xlsx
  {
    node: "job.xlsx",
    id: "config:loop",
    kind: "config",
    label: "The maker loop's rounds, waits and prompt caps",
    path: LOOP,
    anchor: "setting:maker.max_rounds",
  },
  {
    node: "job.xlsx",
    id: "config:limits",
    kind: "config",
    label: "The maker's cost, time and output limits per tier ($)",
    path: JOB,
    anchor: "setting:maker.casual_cap_cents",
  },
  {
    node: "job.xlsx",
    id: "config:outcome",
    kind: "config",
    label: "What the stored outcome keeps",
    path: OUTCOME,
    anchor: "setting:maker.max_kept",
  },
  {
    node: "job.xlsx",
    id: "copy:no-figures",
    kind: "copy",
    label: "No figures from the inputs",
    path: OUTCOME,
    anchor: "copy:maker.NO_FIGURES",
  },
  // simplesheets phase 0 (17 Nov): the sheets engine's values in every workbook, and the Ties sheet written by code.
  {
    node: "job.xlsx",
    id: "config:sheets-engine",
    kind: "config",
    label: "Workbooks Moe makes and reads carry the sheets engine's computed values",
    path: SHEETS_SWITCH,
    anchor: "setting:sheets.engine_values",
  },
  {
    node: "job.xlsx",
    id: "config:sheets-polish",
    kind: "config",
    label:
      "Every workbook Moe delivers is made ready to send: headers, number formats, colours, widths, print setup",
    path: SHEETS_SWITCH,
    anchor: "setting:sheets.polish",
  },
  {
    node: "job.xlsx",
    id: "copy:ties",
    kind: "copy",
    label:
      "The Ties sheet code writes into a workbook: its header, and its line when nothing is stated",
    path: SHEETS,
    anchor: "copy:sheets.TIES",
  },
  {
    node: "job.xlsx",
    id: "prompt:ties",
    kind: "prompt",
    label: "What the maker is told when a stated total has no usable cell for its Ties row",
    path: SHEETS,
    anchor: "prompt:sheets.TIES_PROBLEMS",
  },
  // simplesheets phase 1 (17 Nov): "Build a working model" as a simplesheet, its pre-delivery checks and values review.
  {
    node: "job.xlsx",
    id: "config:simplesheets",
    kind: "config",
    label:
      "Build a working model as a simplesheet: declared inputs, Sources sheet, checks before delivery",
    path: SHEETS_SWITCH,
    anchor: "setting:sheets.simplesheets",
  },
  {
    node: "job.xlsx",
    id: "prompt:simplesheet",
    kind: "prompt",
    label:
      "What the maker is told for a simplesheet: its rules, what each check found, the values review",
    path: SHEETS_WORDS,
    anchor: "prompt:sheets.RULES",
  },
  {
    node: "job.xlsx",
    id: "copy:sources",
    kind: "copy",
    label: "The Sources sheet code writes into a simplesheet",
    path: SHEETS_WORDS,
    anchor: "copy:sheets.SOURCES",
  },
  // simplesheets phase 1 fixes (18 Nov walk): no code, the next model, a simplesheet's made line.
  {
    node: "job.xlsx",
    id: "copy:no-code",
    kind: "copy",
    label: "Not made: the maker wrote no code",
    path: LOOP,
    anchor: "copy:maker.NO_CODE",
  },
  {
    node: "job.xlsx",
    id: "config:maker-fallback",
    kind: "config",
    label: "The next model for the Excel maker, when a reply holds no code (per tier)",
    path: JOB,
    anchor: "model:maker_fallback.casual",
  },
  {
    node: "job.xlsx",
    id: "copy:simplesheet-made",
    kind: "copy",
    label: "A simplesheet's made line: whose its inputs are, by count",
    path: OUTCOME,
    anchor: "copy:simplesheet.MADE",
  },
  // Walk 18 Nov: Moe's words over-claimed sourcing; he now reads, per figure, what the file labels Source and his.
  {
    node: "job.xlsx",
    id: "prompt:sourcing",
    kind: "prompt",
    label: "What Moe reads about a simplesheet's sourcing, per figure, and how to speak of it",
    path: SOURCING,
    anchor: "prompt:simplesheet.PROVENANCE",
  },
];

const fallbackModel = (tier: "casual" | "serious"): QwKey => ({
  key: `model:maker_fallback.${tier}`,
  kind: "model",
  label: `The Excel maker's next model when a reply holds no code, ${tier} tier (the maker's own model: none)`,
  value: "model",
  node: "job.xlsx",
  slot: "config:maker-fallback",
});

const offer = at("job.offer", "copy:report-lines");
const balance = at("job.offer", "copy:balance");
const refusals = at("job.offer", "copy:start-refusals");
const signOff = at("job.offer", "config:sign-off");
const runner = at("job.runner", "config:runner");
const caps = at("job.runner", "config:spend-caps");
const material = at("job.runner", "config:material");
const lines = at("job.runner", "copy:job-lines");
const loop = at("job.xlsx", "config:loop");
const limits = at("job.xlsx", "config:limits");

export const KEYS: readonly QwKey[] = [
  // job.offer
  offer.copyTable("offer.REPORT_LINES", "Why the simpledoc can't make a file", {
    entries: {
      too_short_many: ["words", "noun", "min"],
      too_short_one: ["words", "noun", "min"],
      empty_many: ["noun"],
      empty_one: ["noun"],
      not_found: [],
    },
  }),
  balance.copyTable("offer.BALANCE", "The balance is too low for this file ($)", {
    entries: { them: ["balance", "what"], it: ["balance", "what"], plain: [] },
  }),
  refusals.copyTable("jobs.REFUSALS", "Why an offer or a start is refused", {
    entries: {
      offer_unavailable: [],
      no_report: [],
      offer_gone: [],
      offer_closed: [],
      too_many_files: [],
      start_unavailable: [],
      outline_empty: [],
      outline_flagged: ["n"],
      change_flagged: ["n"],
      outline_needed: [],
      // S6: a card edit saved on a version someone else already moved on, or on a card no longer open.
      card_changed: [],
      card_closed: [],
    },
  }),
  at("job.offer", "copy:no-report").copy(
    "jobs.NO_REPORT",
    "Slides and DOCX files need the chat's simpledoc"
  ),
  signOff.num(
    "jobs.sign_off_slides",
    "A deck of this many slides or more needs a signed spend limit",
    20,
    60
  ),
  at("job.offer", "copy:sign-off").copy(
    "jobs.SIGN_OFF",
    "A deck this size needs the analyst's OK on its spend limit"
  ),
  // job.runner
  runner.num("jobs.heartbeat_ms", "A running job beats this often (ms)", 5_000, 15_000, 1_000),
  runner.num("jobs.max_running_files", "Files one analyst can have made at once", 1, 5),
  caps.num(
    "jobs.cap_factor_pct",
    "A job stops at this share of its estimate (%; 150 = 1.5x)",
    120,
    200,
    10
  ),
  caps.num(
    "jobs.signed_runaway_pct",
    "A signed deck may spend on to this share of its signed cap (%)",
    150,
    250,
    10
  ),
  caps.num(
    "jobs.soft_runaway_pct",
    "Slides past their cost limit are aborted at this share of it (%)",
    150,
    250,
    10
  ),
  material.num("maker.default_answers", "Answers a file is made from when none are named", 1, 5),
  material.num("maker.max_full_reads", "Sources one file reads again in full, at most", 4, 24),
  lines.copyTable("jobs.RUNNING", "This file is already being made", {
    entries: { spreadsheet: [], slides: [] },
  }),
  lines.copyTable("jobs.EDIT", "A change to slides made earlier can't start", {
    entries: { not_found: [], running: [], polishing: [], unsaved: [], card_changed: ["lines"] },
  }),
  lines.copyTable("jobs.NOT_ON_SERVER", "This file can't be made on this server yet", {
    entries: { spreadsheet: [], slides: [] },
  }),
  lines.copy("jobs.INTERRUPTED", "A job a restart cut off"),
  // F1 timer (18 Nov): the stage is the job's own step; these words follow it.
  at("job.runner", "copy:running-line").copyTable(
    "jobs.RUNNING_LINE",
    "The running card's line: a deck's count, the time left, taking longer than usual",
    {
      entries: {
        count: ["done", "total"],
        under: [],
        one: [],
        many: ["n"],
        hours: [],
        over: ["stage"],
        over_plain: [],
      },
    }
  ),
  lines.copyTable("jobs.STOPPED", "Where a job stopped", {
    entries: { stop: ["step"], cap: ["step"], failed: ["step"] },
  }),
  // job.xlsx
  loop.num("maker.max_rounds", "Write, run and check rounds, at most", 1, 8),
  loop.num(
    "maker.call_timeout_max_ms",
    "One model call waits at most (ms)",
    120_000,
    1_200_000,
    60_000
  ),
  loop.num(
    "maker.tick_ms",
    "The card hears how long a call has gone this often (ms)",
    2_000,
    30_000,
    1_000
  ),
  loop.num(
    "maker.min_tokens",
    "Below this output room a call is not made (tokens)",
    2_000,
    12_000,
    500
  ),
  loop.num(
    "maker.inline_answer_chars",
    "The answer shown in the prompt, at most (characters)",
    10_000,
    60_000,
    1_000
  ),
  loop.num(
    "maker.inline_file_chars",
    "A text upload shown in the prompt, at most (characters)",
    4_000,
    30_000,
    1_000
  ),
  loop.num(
    "maker.inline_source_chars",
    "A source shown in the prompt, at most (characters)",
    1_000,
    12_000,
    500
  ),
  loop.num(
    "maker.inline_total_chars",
    "All files shown in the prompt, at most (characters)",
    30_000,
    150_000,
    5_000
  ),
  limits.num(
    "maker.casual_cap_cents",
    "$ tier: the maker's cost cap (cents of model cost)",
    25,
    150,
    5
  ),
  limits.num("maker.casual_time_min", "$ tier: the maker's time limit (minutes)", 5, 20),
  limits.num(
    "maker.casual_max_tokens",
    "$ tier: a call's output allowance (tokens)",
    12_000,
    48_000,
    1_000
  ),
  limits.num(
    "maker.serious_cap_cents",
    "$$ tier: the maker's cost cap (cents of model cost)",
    100,
    225,
    5
  ),
  limits.num("maker.serious_time_min", "$$ tier: the maker's time limit (minutes)", 10, 30),
  limits.num(
    "maker.fix_budget_pct",
    "No fix round past this share of a typical file's cost (%; 1000 = the hard cap alone)",
    100,
    1000,
    10
  ),
  limits.num(
    "maker.serious_max_tokens",
    "$$ tier: a call's output allowance (tokens)",
    16_000,
    64_000,
    1_000
  ),
  at("job.xlsx", "config:outcome").num(
    "maker.max_kept",
    "Untraced figures and open problems kept on the job, at most",
    10,
    100,
    5
  ),
  at("job.xlsx", "copy:no-figures").copy(
    "maker.NO_FIGURES",
    "No figures from the inputs: not made"
  ),
  {
    ...at("job.xlsx", "config:sheets-engine").num(
      "sheets.engine_values",
      "Every workbook Moe makes, and every one it reads without saved results, gets the sheets engine's values",
      0,
      1
    ),
    choices: ["Off", "On"],
  },
  {
    ...at("job.xlsx", "config:sheets-polish").num(
      "sheets.polish",
      "Every workbook Moe delivers goes through the delivery pass (headers, formats, colours, widths, print setup)",
      0,
      1
    ),
    choices: ["Off", "On"],
  },
  at("job.xlsx", "copy:ties").copyTable(
    "sheets.TIES",
    "The Ties sheet's header and its no-totals line",
    {
      entries: {
        what: [],
        ours: [],
        source: [],
        difference: [],
        unit: [],
        period: [],
        quote: [],
        none: [],
      },
    }
  ),
  at("job.xlsx", "prompt:ties").promptTable(
    "sheets.TIES_PROBLEMS",
    "A stated total with no cell, or a cell not in the workbook",
    { entries: { no_cell: ["what"], bad_cell: ["what", "cell", "sheets"] } }
  ),
  {
    ...at("job.xlsx", "config:simplesheets").num(
      "sheets.simplesheets",
      "Build a working model as a simplesheet (declared inputs, Sources sheet, checks before delivery)",
      0,
      1
    ),
    choices: ["Off", "On"],
  },
  at("job.xlsx", "config:simplesheets").num(
    "sheets.jump_ratio",
    "A model's value changing more than this many times in one year is asked about",
    2,
    1000
  ),
  at("job.xlsx", "config:simplesheets").rule(
    "sheets.ANALYST_WORDS",
    "Words on an input's row saying the analyst gave the figure",
    {
      form: "regex",
      flags: "i",
      match: ["Assumption, from the analyst", "the analyst's assumption"],
      miss: ["Assumption, Moe's own, not given by the analyst", "Source: EHPA, July 2025"],
    }
  ),
  at("job.xlsx", "config:simplesheets").rule(
    "sheets.SCENARIO_ASK",
    "An ask that names scenarios (the model then gets one scenario switch)",
    {
      form: "regex",
      flags: "i",
      match: [
        "live formulas, and low/base/high scenarios",
        "a bear, base and bull scenario",
        "low / base",
      ],
      miss: ["a 5-year revenue model", "base revenue in year 5"],
    }
  ),
  at("job.xlsx", "config:simplesheets").rule(
    "sheets.MOES_OWN",
    "Moe's words calling a figure his own: an input holding it is Moe's assumption unless a cited fact holds it",
    {
      form: "regex",
      flags: "i",
      match: [
        "€5,000 manufacturer ASP (my default, between the UK figure and the Swedish price)",
        "Three inputs are assumptions, so I've set defaults you can change",
        "Our share: 1.5% (assumption)",
      ],
      miss: [
        "The IEA expects sales to grow 13% a year [5]",
        "The model assumes nothing about tariffs",
      ],
    }
  ),
  at("job.xlsx", "config:simplesheets").rule(
    "sheets.SCENARIO_WORDS",
    "An input label naming a scenario: beside a switch, its value is Moe's assumption unless a cited fact holds it",
    {
      form: "regex",
      flags: "i",
      match: ["Growth (low)", "Base case growth", "High"],
      miss: ["Market size 2025", "Our share", "Price per unit (manufacturer ASP)"],
    }
  ),
  at("job.xlsx", "config:simplesheets").num(
    "sheets.number_run_pct",
    "A source quote more than this per cent numbers is a run of numbers (a chart's axis): it proves no input",
    10,
    90
  ),
  at("job.xlsx", "prompt:simplesheet").prompt(
    "sheets.RULES",
    "A simplesheet's rules, after the Excel skill: declared inputs, one scenario switch, years never operands"
  ),
  at("job.xlsx", "prompt:simplesheet").prompt(
    "sheets.ASSUMPTIONS",
    "The request's assumptions as a simplesheet's maker reads them",
    { placeholders: ["mark", "assumptions"] }
  ),
  at("job.xlsx", "prompt:simplesheet").promptTable(
    "sheets.INPUTS_PROBLEMS",
    "inputs.json missing, or an entry with no usable cell or basis",
    { entries: { none: [], bad_cell: ["cell", "label", "sheets"], bad_basis: ["cell", "label"] } }
  ),
  at("job.xlsx", "prompt:simplesheet").promptTable(
    "sheets.FINDINGS",
    "What each pre-delivery check tells the maker",
    {
      entries: {
        year_operand: ["cell", "formula", "ref", "value", "more"],
        label_operand: ["cell", "formula", "ref", "text", "more"],
        scale_jump: ["label", "before", "from", "after", "to", "ratio", "limit"],
        analyst_unsaid: ["cell", "label", "value"],
        analyst_words: ["other", "text", "cell", "label"],
        assumption_in_facts: ["cell", "label", "value", "other"],
        assumption_in_source: ["cell", "label", "value", "source", "quote"],
        source_unquoted: ["cell", "label", "value", "quote"],
        undeclared_input: ["cell", "label", "value"],
        duplicate_input: ["cell", "other", "label", "value"],
        junk: ["cell", "text"],
        fact_choice: ["cell", "label", "value", "sources"],
        asked_missing: ["figure", "clause"],
        left_out: ["items"],
        no_switch: [],
        more: ["n"],
      },
    }
  ),
  at("job.xlsx", "prompt:simplesheet").prompt(
    "sheets.REVIEW",
    "The values review: the computed lines beside the inputs, once before delivery",
    { placeholders: ["request", "inputs", "outputs"] }
  ),
  at("job.xlsx", "copy:sources").copyTable(
    "sheets.SOURCES",
    "The Sources sheet's header, its kinds of input, and its no-inputs line",
    {
      entries: {
        id: [],
        kind: [],
        input: [],
        value: [],
        source: [],
        where: [],
        quote: [],
        kind_source: [],
        kind_analyst: [],
        kind_assumption: [],
        none: [],
        link: [],
        read: [],
        provenance: [],
        page: ["n"],
        kind_switch: [],
        no_source: [],
        moe_file: ["name"],
        read_moe: ["title"],
      },
    }
  ),
  at("job.xlsx", "prompt:simplesheet").prompt(
    "sheets.FIGURES",
    "The figures from the chat's sources, as a simplesheet's maker reads them",
    { placeholders: ["figures"] }
  ),
  at("job.xlsx", "prompt:simplesheet").prompt(
    "sheets.MOE_FILE",
    "The head of a file Moe made earlier, as the maker reads it: material, never a source",
    { placeholders: ["title"] }
  ),
  at("job.xlsx", "copy:no-code").copyTable(
    "maker.NO_CODE",
    "Not made because no reply held code: cut off at the output limit, or no code at all",
    { entries: { cut_off: [], no_code: [] } }
  ),
  at("job.xlsx", "copy:no-code").copyTable(
    "maker.LEFT_OUT",
    "A made workbook's line on what it left out: the count and the names",
    { entries: { one: ["names"], many: ["n", "names"], more: ["n"] } }
  ),
  fallbackModel("casual"),
  fallbackModel("serious"),
  at("job.xlsx", "copy:simplesheet-made").copyTable(
    "simplesheet.MADE",
    "A simplesheet's made line: how many inputs are from the sources, the analyst's, Moe's assumptions",
    {
      entries: {
        made: ["total", "parts"],
        none: [],
        source_one: [],
        source_many: ["n"],
        analyst_one: [],
        analyst_many: ["n"],
        assumption_one: [],
        assumption_many: ["n"],
        and: [],
        tie: [],
      },
    }
  ),
  at("job.xlsx", "copy:simplesheet-made").prompt(
    "simplesheet.BRIEFING_INPUTS",
    "Moe's briefing on a simplesheet's inputs, by whose",
    { placeholders: ["source", "analyst", "assumption"] }
  ),
  at("job.xlsx", "prompt:sourcing").promptTable(
    "simplesheet.PROVENANCE",
    "What Moe reads after a simplesheet is made or changed: the file's labels, per figure",
    {
      entries: {
        counts: ["total", "source", "analyst", "assumption"],
        sourced: ["list"],
        assumptions: ["list"],
        sourced_item: ["label", "cell", "source"],
        assumption_item: ["label", "cell", "why"],
        why_default: [],
        more: ["n"],
        elsewhere: ["address"],
      },
      also: [{ node: "tool.edit_simplesheet", slot: "prompt:results" }],
    }
  ),
  at("job.xlsx", "prompt:sourcing").prompt(
    "simplesheet.SOURCING",
    "How Moe speaks of a simplesheet's sourcing: only as the file's labels say",
    { also: [{ node: "tool.edit_simplesheet", slot: "prompt:results" }] }
  ),
];
