/**
 * The maker loop (spikes/file-sandbox/harness/run.mjs, productionised): the model writes ONE script → it runs in a fresh
 * box → the checks for the output type run → their problems go back to the model → it replies with the whole fixed
 * script. At most 5 rounds; it stops early when a round is clean, when the same problems come back twice in a row,
 * and at the cost cap (default 50¢ of our model cost, checked BEFORE each call against that call's worst case) or the
 * time cap. One box per file job: every round of a job runs in the same sandbox, and nothing survives the job.
 *
 * The file handed over is the last one a round made; what its checks still found, and the typed-in figures they could
 * not trace, come back with it so Moe's handover line names them.
 */
import {
  DEFAULT_TIER,
  FILE_BOX_USD_PER_SECOND,
  MODELS,
  modelFor,
  TIERS,
  type ModelInfo,
  type ModelKey,
} from "../moe-next/models.js";
import { characterBrief } from "../moe-next/chat-kit.js";
import { defineNumber, defineTable, defineText, fill } from "../moe-content/store.js";
import { callHosts, type CallResult, type Msg } from "../moe-next/llm.js";
import type { SpendStep } from "../document-agents/types.js";
import { NAME, safeInputName } from "./box.js";
import { noFigures } from "./outcome.js";
import { leftOutOf, lintWorkbook } from "./workbook-lint.js";
import {
  engineErrorProblems,
  finishSources,
  finishWorkbook,
  polishDelivered,
  stampDelivered,
  type EngineSummary,
} from "./sheets.js";
import {
  declaredCellsOf,
  finishSimplesheet,
  inputCountsOf,
  inputProvenanceOf,
  preDelivery,
  valuesReviewPrompt,
} from "./simplesheet.js";
import { moeFileHead, simplesheetRules } from "../sheets/words.js";
import { formatSpec, type FormatSpec } from "./formats.js";
import {
  BoxUnavailable,
  type BoxInput,
  type BoxLang,
  type BoxRun,
  type BoxSession,
  type MakeFileDeps,
  type MakeFileInput,
  type MakeFileLimits,
  type MakeFileResult,
  type MakeOutcome,
  type RoundRecord,
  type UntracedFigure,
} from "./types.js";

/** The casual tier's Excel maker; a job on another tier passes its own (models.ts TIERS) through `limits.model`. */
export const defaultMakerModel = (): ModelKey => modelFor(DEFAULT_TIER, "maker");
export const MAX_ROUNDS = 5;
/** The store's read of it (setting:maker.max_rounds), once per file. */
const maxRoundsSetting = defineNumber("setting:maker.max_rounds", MAX_ROUNDS);
/** The casual tier's limits; a job on another tier passes its own (models.ts makerLimitsFor) through the limits. */
export const CAP_USD = TIERS.casual.makerLimits.capUsd;
export const TIME_MS = TIERS.casual.makerLimits.timeMs;
const MAX_TOKENS = TIERS.casual.makerLimits.maxTokens;
/** One call never waits longer than this, whatever the job's time limit. */
const CALL_TIMEOUT_MAX_MS = 900_000;
/** While a call is in flight the card hears how long it has been going this often. */
const TICK_MS = 10_000;
/** Below this output allowance a script can't be written whole: the cap stops the job instead. */
const MIN_TOKENS = 6_000;
/** The store's reads of the three (setting:maker.call_timeout_max_ms, tick_ms, min_tokens), once per file. */
const callTimeoutMaxMs = defineNumber("setting:maker.call_timeout_max_ms", CALL_TIMEOUT_MAX_MS);
const tickMs = defineNumber("setting:maker.tick_ms", TICK_MS);
const minTokensSetting = defineNumber("setting:maker.min_tokens", MIN_TOKENS);

/**
 * One box instance-second, from the price table (moe-next/models.ts FILE_BOX_PRICE: the deployed size at Cloud Run's
 * rates). The box's own compute is a fraction of a cent per round; the model calls are most of a job.
 */
export const BOX_USD_PER_SECOND = FILE_BOX_USD_PER_SECOND;

/**
 * What one box request cost: its wall time at the Cloud Run rate, in Cloud Run's 100 ms billing steps (rounded up).
 * Only the Cloud Run box is billed; the local docker box (and a test's fake) costs nothing.
 */
export function boxUsd(kind: string, ms: number): number {
  if (kind !== "cloud-run" || !(ms > 0)) return 0;
  return Math.ceil(ms / 100) * 0.1 * BOX_USD_PER_SECOND;
}

/**
 * What a typical Excel file costs us: the spike's DeepSeek V4 Pro runs took 1 to 3 rounds of about 30,000 tokens in
 * (the skill, the material, the script so far) and 8,000 out (the script and its thinking). 2.5 rounds at that size.
 * The offer's quote is this plus the billing margin; the charge is what the job actually spent.
 */
export function typicalCostUsd(model: ModelKey = defaultMakerModel()): number {
  const p = priceOf(model);
  const perRound = (30_000 * p.in + 8_000 * p.out) / 1e6;
  return Math.round(2.5 * perRound * 1e4) / 1e4;
}

/** The file card's progress steps (the job runner moves along them). */
export const MAKER_STEPS = [
  "Reading the material",
  "Writing the file",
  "Checking the figures",
  "Fixing what the checks found",
];

/* ───────────────────────── prompt ───────────────────────── */

const BOX_RULES = `
## How your script runs (the box)
- Write ONE complete script, Python 3.12 or Node 20, and return it in ONE fenced code block: \`\`\`python or \`\`\`javascript.
  Nothing else is run; prose outside the block is ignored.
- Inputs are read-only in /work/in. Write the one output file to /work/out (a short, sensible file name, right extension),
  and, for a workbook, /work/out/stated_totals.json (rule 10a0).
  A file name uses letters, digits, spaces and . _ ( ) & , ' + - only, and starts with a letter or digit; a file with
  any other character in its name is not used. /tmp is writable scratch (256 MB). Nothing else on the machine is yours
  to read.
- No network. Do not import requests or open sockets; any network call fails.
- Limits: 90 seconds, 1 GB memory, 1 CPU.
- Installed: Python openpyxl, pandas, xlsxwriter, python-pptx, matplotlib, pdfplumber; the command pdftotext (poppler);
  Node exceljs, pptxgenjs (require them by name).
- Do not call LibreOffice yourself. After your script runs we recalculate and check the file and may send you the
  problems found. Then reply with the full fixed script, not a patch.
- Print a short summary of what you built. Print nothing secret and no environment variables.
`;

/**
 * A title the box will accept as a file name (box.ts NAME), made in code before the model sees it: characters a file
 * name can't carry become spaces ("Q3: P&L / FY26" → "Q3 P&L FY26"). Empty when nothing usable is left.
 */
export function safeFileTitle(title: string | null | undefined): string {
  const t = (title ?? "")
    .replace(/\s*[\u2012-\u2015]\s*/g, "-")
    .replace(/[^A-Za-z0-9 ._()&,'+-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[\s.]+$/, "")
    .slice(0, 100)
    .trim();
  return NAME.test(`${t}.xlsx`) ? t : "";
}

/** The maker's role line, after who Moe is. */
const ROLE = "You make the analyst's files by writing code.";
const role = defineText("prompt:file-maker.ROLE", ROLE);
const boxRules = defineText("prompt:file-maker.BOX_RULES", BOX_RULES);

export function systemPrompt(spec: FormatSpec, opts: { simplesheet?: boolean } = {}): string {
  // A simplesheet's rules come after the skill (file-maker/simplesheet.ts); off, the prompt is exactly today's.
  const sheet = opts.simplesheet ? `\n${simplesheetRules()}` : "";
  return `${characterBrief("makers")}

${role()}\n\n${spec.skill}${sheet}\n${boxRules()}`;
}

const TEXT_EXT = /\.(txt|md|csv|tsv|json)$/i;
const INLINE_ANSWER = 30_000;
const INLINE_FILE = 12_000;
const INLINE_SOURCE = 4_000;
const INLINE_TOTAL = 90_000;
/** The store's reads of the inline caps (setting:maker.inline_*_chars), once per prompt. */
const inlineAnswer = defineNumber("setting:maker.inline_answer_chars", INLINE_ANSWER);
const inlineFile = defineNumber("setting:maker.inline_file_chars", INLINE_FILE);
const inlineSource = defineNumber("setting:maker.inline_source_chars", INLINE_SOURCE);
const inlineTotal = defineNumber("setting:maker.inline_total_chars", INLINE_TOTAL);

export type PreparedInputs = {
  files: BoxInput[];
  /** What each file is, for the prompt: name → one line. */
  about: Map<string, string>;
};

/** A link the analyst can open (http or https); any other address (document://, a box path) is ours. */
export const isWebLink = (url: string | null | undefined): boolean =>
  /^https?:\/\//i.test(url ?? "");

/** The material as box input files: answer.md, the uploads by their own names, source-<n>.txt per cited source. */
export function prepareInputs(input: MakeFileInput): PreparedInputs {
  const taken = new Set<string>();
  const files: BoxInput[] = [];
  const about = new Map<string, string>();
  if (input.answer?.trim()) {
    const name = safeInputName("answer.md", taken);
    files.push({ name, bytes: Buffer.from(input.answer, "utf8") });
    about.set(name, "the answer in the chat this file is made from, with its [n] citations");
  }
  for (const u of input.uploads ?? []) {
    const name = safeInputName(u.name, taken);
    files.push({ name, bytes: u.bytes });
    about.set(name, `the analyst's upload "${u.name}", as uploaded`);
  }
  for (const s of input.sources ?? []) {
    const name = safeInputName(`source-${s.n}.txt`, taken);
    // A web page carries its link; a file of the analyst's carries only its name: its internal address (document://)
    // means nothing to the analyst, so it never reaches the script, and so never a cell.
    const web = isWebLink(s.url);
    // A file Moe made earlier is material, never a source (walk 18 Nov: an earlier workbook's price came back sourced).
    const head = s.moeMade
      ? `Source [${s.n}]: ${fill(moeFileHead(), { title: s.title })}\n\n`
      : web
        ? `Source [${s.n}]: ${s.title}\nURL: ${s.url}\n\n`
        : `Source [${s.n}]: ${s.title}\nThe analyst's own file: cite it by this name and the page.\n\n`;
    files.push({ name, bytes: Buffer.from(head + s.text, "utf8") });
    const of = s.named ? "a source the request's figures are from" : "of the answer";
    about.set(
      name,
      s.moeMade
        ? `a file Moe made earlier, "${s.title}": not a source (rule S9)`
        : web
          ? `source [${s.n}] ${of}, read in full: ${s.title} (${s.url})`
          : `source [${s.n}] ${of}, the text of the analyst's file "${s.title}"`
    );
  }
  return { files, about };
}

/** The first `n` characters, never ending on half an emoji (a lone surrogate, which a host refuses outright). */
function cut(text: string, n: number): string {
  const last = text.charCodeAt(n - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? n - 1 : n);
}

function excerpt(text: string, cap: number, name: string): { text: string; note: string } {
  const lines = text.split("\n");
  if (/\.csv$|\.tsv$/i.test(name) && lines.length > 80)
    return {
      text: lines.slice(0, 60).join("\n"),
      note: ` (the first 60 of ${lines.length - 1} lines; the full file is at /work/in/${name})`,
    };
  if (text.length > cap)
    return {
      text: cut(text, cap),
      note: ` (the first ${cap.toLocaleString("en-US")} of ${text.length.toLocaleString("en-US")} characters; the full file is at /work/in/${name})`,
    };
  return { text, note: "" };
}

export function userPrompt(
  input: MakeFileInput,
  prepared: PreparedInputs,
  described: Record<string, string>
): string {
  const parts: string[] = [];
  const caps = { answer: inlineAnswer(), file: inlineFile(), source: inlineSource() };
  let budget = inlineTotal();
  for (const f of prepared.files) {
    const about = prepared.about.get(f.name) ?? "";
    const size = `${f.bytes.length.toLocaleString("en-US")} bytes`;
    if (TEXT_EXT.test(f.name)) {
      const cap = Math.max(
        0,
        Math.min(
          budget,
          f.name === "answer.md" ? caps.answer : /^source-/.test(f.name) ? caps.source : caps.file
        )
      );
      const ex = excerpt(f.bytes.toString("utf8"), cap, f.name);
      budget -= ex.text.length;
      parts.push(
        `### /work/in/${f.name}: ${about} (${size})${ex.note}\n\`\`\`\n${ex.text}\n\`\`\``
      );
    } else if (described[f.name]) {
      const s = cut(described[f.name]!, Math.max(2000, Math.min(budget, 20_000)));
      budget -= s.length;
      parts.push(
        `### /work/in/${f.name}: ${about} (${size}, binary; what the box reads from it below)\n\`\`\`\n${s}\n\`\`\``
      );
    } else {
      parts.push(`### /work/in/${f.name}: ${about} (${size}, binary)`);
    }
  }
  const safe = safeFileTitle(input.title);
  const title = safe
    ? `\n\nName the file: ${safe}.${formatSpec(input.format)?.ext ?? input.format}`
    : "";
  return (
    `## Request from the analyst\n${input.request.trim()}${title}\n\n` +
    `## Input files\n${parts.length ? parts.join("\n\n") : "(no input files)"}\n\n` +
    `Every figure you use comes from these files. The answer's [n] marks point at source-<n>.txt. ` +
    `In the workbook, name each source by its title (and page), never by these file names.\n\nWrite the script now.`
  );
}

/* ───────────────────────── code ───────────────────────── */

export function extractCode(text: string): { lang: BoxLang; code: string } | null {
  const re = /```(python|py|javascript|js|node|mjs)?[^\n]*\n([\s\S]*?)```/g;
  const blocks: { lang: string; code: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) blocks.push({ lang: (m[1] ?? "").toLowerCase(), code: m[2]! });
  if (!blocks.length) return null;
  const best = blocks.sort((a, b) => b.code.length - a.code.length)[0]!;
  const js = ["javascript", "js", "node", "mjs"].includes(best.lang);
  const lang: BoxLang = js
    ? "node"
    : best.lang
      ? "python"
      : /\brequire\(|\bconst\s|\bimport .* from ['"]/.test(best.code)
        ? "node"
        : "python";
  return { lang, code: best.code };
}

/* ───────────────────────── feedback ───────────────────────── */

export function feedbackFor(
  r: { noCode?: boolean; truncated?: boolean; run?: BoxRun },
  ext: string,
  opts: { warningsAsked?: boolean } = {}
): { text: string; problems: string[]; asked?: boolean } | null {
  const problems: string[] = [];
  const lines: string[] = [];
  if (r.noCode) {
    problems.push("no code block");
    lines.push(
      "Your reply had no fenced code block. Reply with one complete script in one ```python or ```javascript block."
    );
  }
  if (r.truncated) {
    problems.push("cut off");
    lines.push("Your reply was cut off at the output limit. Write a shorter script.");
  }
  const run = r.run;
  if (run) {
    if (run.exit !== 0) {
      problems.push(
        `exit ${run.exit}: ${run.stderr.trim().split("\n").pop()?.slice(0, 200) ?? ""}`
      );
      lines.push(
        `The script exited with code ${run.exit}${run.timedOut ? " (stopped at the 90 s limit)" : ""}.` +
          (run.stderr.trim() ? `\nstderr:\n\`\`\`\n${run.stderr.slice(-3000)}\n\`\`\`` : "")
      );
    }
    const ps = run.checks.problems.filter((p) => p.level !== "warning");
    const warnings = run.checks.problems.filter((p) => p.level === "warning");
    if (ps.length) {
      problems.push(...ps.map((p) => p.message));
      const file = run.checks.file ? ` on ${run.checks.file}` : "";
      lines.push(
        `Checks${file} found ${ps.length} problem(s):\n- ` +
          ps
            .slice(0, 40)
            .map((p) => p.message)
            .join("\n- ")
      );
    } else if (run.exit === 0 && !run.checks.file && run.checks.type !== "none") {
      problems.push(`no .${ext} file`);
      lines.push(`The script ran but wrote no .${ext} file to /work/out.`);
    }
    // Warnings are questions, asked once; the file never has to make them go away.
    if (warnings.length && !opts.warningsAsked) {
      lines.push(
        "Questions, not errors (answer once: change the file if one is right, otherwise leave it):\n- " +
          warnings
            .slice(0, 10)
            .map((p) => p.message)
            .join("\n- ")
      );
      if (!problems.length && lines.length === 1)
        return {
          text: `${lines[0]}\n\nReply with the complete script in one fenced code block, changed or not.`,
          problems,
          asked: true,
        };
    }
  }
  if (!lines.length) return null;
  return {
    text: `${lines.join("\n\n")}\n\nFix these and reply with the complete fixed script in one fenced code block.`,
    problems,
    ...(lines.some((l) => l.startsWith("Questions, not errors")) ? { asked: true } : {}),
  };
}

/** Problems compared across rounds without their numbers' noise (cell addresses stay: they say where). */
const signature = (problems: string[]) =>
  [...problems]
    .map((p) => p.replace(/\s+/g, " ").trim())
    .sort()
    .join("\n");

/**
 * Why no file was made when no reply held a script (walk 18 Nov: the maker model ran out of room twice and wrote no
 * code; the card said "what the checks still found is left", though no check had run). `cut_off`: a reply ran out of
 * room before any code; `no_code`: replies came back with no code block. Bench copy (copy:maker.NO_CODE).
 */
export const NO_CODE = {
  cut_off:
    "It ran out of room while working out the workbook and wrote none of it, so nothing was made and nothing was checked.",
  no_code: "It wrote no code for the workbook, so nothing was made and nothing was checked.",
};
const noCodeWords = defineTable("copy:maker.NO_CODE", NO_CODE);

/** Asked once when a reply ran out of room before any code (the retry gets more output room, the same thinking). */
export const CUT_OFF =
  "Your last reply ran out of room before any code: the thinking used the whole allowance. This reply has more room. " +
  "Reply with the complete script in one fenced code block.";

type MapRow = { sheet: string; cell: string; label: string; formula: string };

const formulaMapOf = (run: BoxRun): MapRow[] => {
  const m = run.checks.details?.formula_map;
  return Array.isArray(m) ? (m as MapRow[]) : [];
};

/** The logic review after the checks pass: the request and the formula map of the computing rows. */
export function reviewPrompt(request: string, map: MapRow[]): string {
  const rows = map
    .map((r) => `${r.sheet}!${r.cell} | ${r.label || "(no label)"} | ${r.formula}`)
    .join("\n");
  return (
    "The checks pass. Now check the logic against the request, as an analyst would before sending the file.\n\n" +
    `## The request\n${request.trim()}\n\n## The formulas (sheet!cell | row label | formula)\n${rows}\n\n` +
    "Confirm that each computed line does what the request needs: growth compounds from the prior period, a total adds " +
    "the right rows and no subtotal twice, each line uses the period the request asks for, and nothing the source " +
    "states is derived instead of taken from it. If the logic is right, reply with the one word CONFIRMED and nothing " +
    "else. If anything is wrong, reply with the complete fixed script in one fenced code block."
  );
}

/* ───────────────────────── cost ───────────────────────── */

function priceOf(model: ModelKey) {
  const host = callHosts(model)[0];
  const info = MODELS[model] as ModelInfo;
  return (host && info.hosts[host]?.price) || { in: 0, cached: 0, out: 0 };
}

export const estTokens = (messages: Msg[]) =>
  Math.ceil(
    messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : 0), 0) / 3.2
  );

/* ───────────────────────── the loop ───────────────────────── */

const untracedOf = (run: BoxRun | null): UntracedFigure[] => {
  const t = run?.checks.details?.trace as { untraced?: UntracedFigure[] } | undefined;
  return Array.isArray(t?.untraced) ? t.untraced : [];
};

/** What the checks found on a round's file, kept on the job for us (never on the card): kind, level and words. */
const MAX_FINDINGS = 30;
function findingsOf(run: BoxRun): NonNullable<RoundRecord["findings"]> {
  return run.checks.problems.slice(0, MAX_FINDINGS).map((p) => ({
    check: p.check.slice(0, 60),
    ...(p.level === "warning" ? { level: "warning" as const } : {}),
    message: p.message.slice(0, 400),
  }));
}

export async function makeFile(
  input: MakeFileInput,
  deps: MakeFileDeps,
  limits: MakeFileLimits = {}
): Promise<MakeFileResult> {
  const spec = formatSpec(input.format);
  if (!spec) throw new BoxUnavailable(`${input.format} files can't be made by the new maker yet`);
  let model = limits.model ?? defaultMakerModel();
  /**
   * The next model for this role, when the Bench lists one (model:maker_fallback.<tier>; job.ts reads it): a reply with
   * no code from the maker goes to it once, in place of the same model with twice the room, and the job carries on with
   * it. None (or the maker itself): today's retry.
   */
  const fallback =
    limits.fallbackModel && limits.fallbackModel !== model ? limits.fallbackModel : null;
  const roundsCap = maxRoundsSetting();
  const maxRounds = Math.max(1, Math.min(limits.maxRounds ?? roundsCap, roundsCap));
  const callTimeoutMax = callTimeoutMaxMs();
  const tick = tickMs();
  const minTokens = minTokensSetting();
  const noFiguresNote = noFigures();
  const capUsd = limits.capUsd ?? CAP_USD;
  const timeMs = limits.timeMs ?? TIME_MS;
  const maxTokens = limits.maxTokens ?? MAX_TOKENS;
  let price = priceOf(model);
  const timeSignal = AbortSignal.timeout(timeMs);
  const signal = deps.signal ? AbortSignal.any([deps.signal, timeSignal]) : timeSignal;
  const log = deps.log ?? (() => {});

  let spent = 0;
  const trace: SpendStep[] = [];
  const rounds: RoundRecord[] = [];
  let best: { run: BoxRun; file: { name: string; bytes: Buffer }; problems: string[] } | null =
    null;
  let outcome: MakeOutcome = "failed";
  let stopNote: string | null = null;
  let lastSignature: string | null = null;
  /** Warnings (questions, not errors) are asked once per job. */
  let warningsAsked = false;
  /** It stopped because the inputs gave the workbook nothing: the same material would stop the same way. */
  let stoppedNoData = false;
  /** A reply came back with no code: cut off at the output limit, or none at all. No file without a script. */
  let sawCutOff = false;
  let sawNoCode = false;
  /** A script ran in the box at least once (a check ran). */
  let ranScript = false;

  // Every model call goes through here: inside the cap (checked against the call's worst case), counted once in the
  // spend, the trace and onSpend, whatever the call was for (a round, a retry after a cut-off reply, the logic review).
  // `minTokens` is the least output room worth a call (a retry of a cut-off reply needs at least what the first call had,
  // else the cap stops the job instead of a doomed short retry); `progress` is the card's label and finished-round count
  // while the call is in flight, ticked every 10 s with how long it has been going.
  type Asked = { reply: CallResult; allowance: number } | { stop: "capped" | "timeout" };
  const ask = async (
    msgs: Msg[],
    step: string,
    outTokens = maxTokens,
    opts: { minTokens?: number; progress?: { label: string; done: number } } = {}
  ): Promise<Asked> => {
    const inUsd = (estTokens(msgs) * price.in) / 1e6;
    const room =
      price.out > 0 ? Math.floor(((capUsd - spent - inUsd) * 1e6) / price.out) : outTokens;
    const allowance = Math.min(outTokens, room);
    if (allowance < Math.max(minTokens, opts.minTokens ?? 0)) return { stop: "capped" };
    if (signal.aborted) {
      if (deps.signal?.aborted) throw deps.signal.reason;
      return { stop: "timeout" };
    }
    let reply: CallResult;
    const started = Date.now();
    const ticker =
      deps.onProgress && opts.progress
        ? setInterval(() => {
            const s = Math.round((Date.now() - started) / 1000);
            deps.onProgress?.({
              done: opts.progress!.done,
              total: maxRounds,
              label: `${opts.progress!.label} · ${s} s`,
            });
          }, tick)
        : null;
    try {
      reply = await deps.chat({
        model,
        messages: msgs,
        maxTokens: allowance,
        signal,
        timeoutMs: Math.min(timeMs, callTimeoutMax),
      });
    } catch (e) {
      if (deps.signal?.aborted) throw e;
      if (timeSignal.aborted) return { stop: "timeout" };
      throw e;
    } finally {
      if (ticker) clearInterval(ticker);
    }
    spent += reply.usd;
    deps.onSpend?.(reply.usd);
    const { outTok, thinkTok, inTok, finish } = reply;
    trace.push({
      step,
      usd: reply.usd,
      ms: reply.ms,
      model,
      note: `outTok ${outTok}, thinkTok ${thinkTok}, inTok ${inTok}, finish ${finish}`,
    });
    log("file-maker: call", {
      step,
      ms: reply.ms,
      usd: reply.usd,
      finish,
      outTok,
      thinkTok,
      inTok,
      host: reply.host,
    });
    return { reply, allowance };
  };
  const stopAt = (why: "capped" | "timeout") => {
    outcome = "capped";
    stopNote = why === "capped" ? "It stopped at its cost limit." : "It stopped at its time limit.";
  };
  const now = deps.now ?? Date.now;
  /**
   * The box's own compute, metered like a model call: into the spend (so the cap and the charge see it) and onSpend.
   * The time a request took on the Cloud Run box is billed whether it answered, timed out or failed.
   */
  const meterBox = (ms: number): number => {
    const usd = boxUsd(deps.box.kind, ms);
    if (usd > 0) {
      spent += usd;
      deps.onSpend?.(usd);
    }
    return usd;
  };
  /** What the last box round (its run and check requests) cost; the round's trace and record carry it. */
  let lastBoxUsd = 0;
  /** A box round; "timeout" when the job's time limit (not a Stop) ended it, so the caller keeps the best file so far. */
  const runBounded = async (
    round: Parameters<BoxSession["run"]>[0]
  ): Promise<BoxRun | "timeout"> => {
    const t0 = now();
    try {
      return await session.run(round, signal);
    } catch (e) {
      if (deps.signal?.aborted) throw e;
      if (timeSignal.aborted) return "timeout";
      throw e;
    } finally {
      lastBoxUsd = meterBox(now() - t0);
    }
  };
  const fileOf = (run: BoxRun) =>
    run.exit === 0 && run.checks.file
      ? (run.files.find((f) => f.name === run.checks.file) ?? null)
      : null;
  /**
   * The workbook as the analyst would receive it, read by code (workbook-lint.ts): names of ours in a cell, a sheet of
   * our notes, inputs left empty and formulas over nothing come back as problems of the round, like the box's.
   */
  const linted = (run: BoxRun): BoxRun => {
    if (spec.checks !== "xlsx") return run;
    const file = fileOf(run);
    const found = file ? lintWorkbook(file.bytes) : [];
    // A formula the engine computes to an error (#REF!, #DIV/0!) is never handed over: it goes back like the box's own.
    if (file) found.push(...engineErrorProblems(run));
    // A simplesheet's pre-delivery checks, on the file and the engine's values for it (simplesheet.ts).
    if (file && input.sheet) found.push(...preDelivery(run, input.sheet, log));
    return found.length
      ? { ...run, checks: { ...run.checks, problems: [...run.checks.problems, ...found] } }
      : run;
  };
  /**
   * Whether another call is worth starting: a fix round or the logic review is not, once the job has spent its fix
   * budget (about what a typical file costs, so a job never quietly runs to several times its quote), or when the
   * time left is shorter than the last round took (the time limit would cut it off after it was paid for).
   */
  const startedAt = Date.now();
  let lastRoundMs = 0;
  let lastRoundUsd = 0;
  const roomForMore = (): "budget" | "time" | null => {
    // The next round is taken to cost what the last one did (later rounds re-read a longer conversation, so no less).
    if (limits.fixBudgetUsd !== undefined && spent + lastRoundUsd > limits.fixBudgetUsd)
      return "budget";
    if (lastRoundMs > 0 && timeMs - (Date.now() - startedAt) < lastRoundMs) return "time";
    return null;
  };
  const stopForRoom = (why: "budget" | "time") => {
    outcome = "capped";
    stopNote =
      why === "budget"
        ? "It stopped fixing at about what a file like this usually costs, so what the checks still found is left."
        : "It stopped before its time limit, so what the checks still found is left.";
  };

  /** A workbook's Ties sheet is written by code from the model's declared totals, before the checks (sheets.ts). */
  const finishing =
    spec.checks === "xlsx"
      ? {
          finish: (files: { name: string; base64: string }[]) => {
            const ties = finishWorkbook(files, log);
            // A plain workbook lists the sources the chat read when its build wrote no Sources sheet (sheets.ts).
            if (!input.sheet)
              return {
                files: finishSources(ties.files, input.sources ?? [], log),
                problems: ties.problems,
              };
            // A simplesheet's Sources sheet, from inputs.json, beside the Ties sheet (simplesheet.ts).
            const sources = finishSimplesheet(ties.files, input.sheet, log);
            return { files: sources.files, problems: [...ties.problems, ...sources.problems] };
          },
        }
      : {};

  deps.onStep?.(0);
  const prepared = prepareInputs(input);
  const session: BoxSession = await deps.box.open(prepared.files, signal);
  try {
    const describedAt = now();
    const described = await session.describeInputs();
    const describeUsd = meterBox(now() - describedAt);
    if (describeUsd > 0)
      trace.push({ step: "Reading the inputs in the box", usd: describeUsd, ms: 0 });
    const messages: Msg[] = [
      { role: "system", content: systemPrompt(spec, { simplesheet: !!input.sheet }) },
      { role: "user", content: userPrompt(input, prepared, described) },
    ];

    for (let round = 1; round <= maxRounds; round++) {
      if (round > 1) {
        const short = roomForMore();
        if (short) {
          // Only questions were left (no errors): the file is clean as it stands.
          if (best && !best.problems.length) outcome = "clean";
          else stopForRoom(short);
          break;
        }
      }
      deps.onStep?.(round === 1 ? 1 : 3);
      deps.onProgress?.({ done: round - 1, total: maxRounds, label: `Round ${round}` });
      const t0 = Date.now();
      const first = await ask(messages, `Round ${round}: writing`, maxTokens, {
        progress: { label: `Round ${round}: writing`, done: round - 1 },
      });
      if ("stop" in first) {
        stopAt(first.stop);
        break;
      }
      let reply = first.reply;
      let roundUsd = reply.usd;
      let text = reply.message.content ?? "";
      let retried = false;
      // A reply cut off before any code (the thinking used the whole allowance) is asked again once with twice the
      // output room and the same thinking (Joshua, 14 Oct: cut-offs get output room, not less thinking). A retry
      // inside the round, not a round of its own; the cost cap still bounds it, and its cost is counted like any call.
      // When the Bench lists a next model for the maker, that model is asked instead (the same messages, its own room)
      // and the job goes on with it: twice the room on the same model is what failed on the walk (18 Nov).
      if (!extractCode(text) && (reply.finish === "length" || !text.trim())) {
        retried = true;
        sawNoCode = true;
        if (reply.finish === "length") sawCutOff = true;
        if (fallback && model !== fallback) {
          const from = model;
          model = fallback;
          price = priceOf(model);
          log("file-maker: no code; the next model for the role takes over", { from, to: model });
          const next = await ask(
            messages,
            `Round ${round}: ${from} wrote no code; asked ${model}, the next model for this role`,
            maxTokens,
            { progress: { label: `Round ${round}: writing`, done: round - 1 } }
          );
          if ("stop" in next) {
            stopAt(next.stop);
            break;
          }
          reply = next.reply;
        } else {
          const again = await ask(
            [...messages, { role: "user", content: CUT_OFF }],
            `Round ${round}: reply ran out of room before any code; asked again with more room`,
            maxTokens * 2,
            {
              // Never less room than the first call had: a short retry is doomed to be cut off again.
              minTokens: first.allowance,
              progress: { label: `Round ${round}: writing again with more room`, done: round - 1 },
            }
          );
          if ("stop" in again) {
            stopAt(again.stop);
            break;
          }
          reply = again.reply;
          messages.push({ role: "user", content: CUT_OFF });
        }
        roundUsd += reply.usd;
        text = reply.message.content ?? "";
      }
      messages.push({ role: "assistant", content: text });
      const code = extractCode(text);
      if (!code) {
        sawNoCode = true;
        if (reply.finish === "length") sawCutOff = true;
      }
      let run: BoxRun | undefined;
      if (code) {
        deps.onStep?.(2);
        const ran = await runBounded({
          lang: code.lang,
          script: code.code,
          checks: spec.checks,
          ...finishing,
        });
        // The time limit fired while the box was running the script: the best file so far is kept and the note says so.
        if (ran === "timeout") {
          stopAt("timeout");
          break;
        }
        run = linted(ran);
        ranScript = true;
        roundUsd += lastBoxUsd;
        trace.push({
          step: `Round ${round}: running and checking`,
          usd: lastBoxUsd,
          ms: Math.round(run.seconds * 1000),
        });
      }
      const fb = feedbackFor(
        { noCode: !code, truncated: reply.finish === "length", run },
        spec.ext,
        { warningsAsked }
      );
      if (fb?.asked) warningsAsked = true;
      // A workbook with no data from the inputs is never handed over (nor charged).
      const noData = run?.checks.problems.find((p) => p.check === "no_data");
      const file = run && !noData ? fileOf(run) : null;
      if (run && file) best = { run, file, problems: fb?.problems ?? [] };
      rounds.push({
        round,
        lang: code?.lang ?? null,
        exit: run?.exit ?? null,
        file: run?.checks.file ?? null,
        problems: fb?.problems ?? [],
        ...(run?.checks.problems.length ? { findings: findingsOf(run) } : {}),
        usd: roundUsd,
        ms: Date.now() - t0,
        ...(retried ? { retried: true } : {}),
      });
      lastRoundMs = Date.now() - t0;
      lastRoundUsd = roundUsd;
      log(`file-maker: round ${round}`, { problems: fb?.problems.length ?? 0, usd: roundUsd });
      // Inputs nothing can read (a scanned PDF): another round cannot help. Stop with the plain reason.
      const unreadable = (
        run?.checks.details?.data as { unreadable?: { why: string }[] } | undefined
      )?.unreadable;
      if (noData && unreadable?.length) {
        outcome = "failed";
        stopNote = unreadable.map((u) => u.why).join(" ");
        stoppedNoData = true;
        break;
      }
      // Only questions left (no errors): clean when there is no round left to ask them in; else ask them once.
      const onlyQuestions = !!fb && !fb.problems.length && !!fb.asked;
      if (run && (!fb || (onlyQuestions && round === maxRounds))) {
        outcome = "clean";
        if (spec.checks === "xlsx") await review(run, round);
        break;
      }
      if (onlyQuestions) {
        messages.push({ role: "user", content: fb!.text });
        continue;
      }
      const sig = signature(fb!.problems);
      if (sig === lastSignature) {
        outcome = "repeated";
        stopNote = "The same problems came back, so it stopped there.";
        if (noData) {
          stopNote = noFiguresNote;
          stoppedNoData = true;
        }
        break;
      }
      lastSignature = sig;
      if (round === maxRounds) {
        outcome = "problems-left";
        stopNote = "Some problems were still there after the last fix.";
        if (noData) {
          stopNote = noFiguresNote;
          stoppedNoData = true;
        }
        break;
      }
      messages.push({ role: "user", content: fb!.text });
    }

    /**
     * One self-review after the checks pass: the model reads the formula map of the computing rows and the request,
     * and confirms the logic or replies with a fixed script (at most one extra round). A fix is kept only when it also
     * passes the checks; otherwise the checked file stays.
     */
    async function review(checked: BoxRun, round: number) {
      const map = formulaMapOf(checked);
      if (!map.length) return;
      // A clean file is handed over as it is when the budget or the time for one more call is gone.
      if (roomForMore()) return;
      const t0 = Date.now();
      // A simplesheet's review reads the computed values beside the inputs (simplesheet.ts); else the formulas alone.
      const prompt =
        (input.sheet && valuesReviewPrompt(input.request, checked, map)) ||
        reviewPrompt(input.request, map);
      const asked = await ask(
        [...messages, { role: "user", content: prompt }],
        `Round ${round + 1}: checking the logic`,
        maxTokens,
        { progress: { label: `Round ${round + 1}: checking the logic`, done: round } }
      );
      if ("stop" in asked) return;
      const text = asked.reply.message.content ?? "";
      const code = extractCode(text);
      if (!code) {
        trace.push({ step: `Round ${round + 1}: the logic was confirmed`, usd: 0, ms: 0 });
        return;
      }
      const ran = await runBounded({
        lang: code.lang,
        script: code.code,
        checks: spec!.checks,
        ...finishing,
      });
      if (ran === "timeout") {
        // The checked file stays; the card says the time limit was reached.
        stopAt("timeout");
        trace.push({
          step: `Round ${round + 1}: the time limit came during the logic fix; the checked file was kept`,
          usd: lastBoxUsd,
          ms: 0,
        });
        return;
      }
      const run = linted(ran);
      const fb = feedbackFor({ run }, spec!.ext, { warningsAsked: true });
      const file = run.checks.problems.some((p) => p.check === "no_data") ? null : fileOf(run);
      rounds.push({
        round: round + 1,
        lang: code.lang,
        exit: run.exit,
        file: run.checks.file,
        problems: fb?.problems ?? [],
        ...(run.checks.problems.length ? { findings: findingsOf(run) } : {}),
        usd: asked.reply.usd + lastBoxUsd,
        ms: Date.now() - t0,
        review: true,
      });
      if (!fb && file) {
        best = { run, file, problems: [] };
        trace.push({
          step: `Round ${round + 1}: the logic was fixed and checked`,
          usd: lastBoxUsd,
          ms: 0,
        });
      } else {
        trace.push({
          step: `Round ${round + 1}: the logic fix failed the checks; the checked file was kept`,
          usd: lastBoxUsd,
          ms: 0,
        });
      }
    }
  } finally {
    await session.close().catch(() => undefined);
  }

  deps.onProgress?.({ done: maxRounds, total: maxRounds });
  if (!best) {
    // No script ever ran because no reply held one: say that, not a stop note about checks that never ran (walk
    // 18 Nov), and leave nothing "worth a look" in a file that does not exist.
    const noCode = !ranScript && sawNoCode;
    if (noCode) {
      const w = noCodeWords();
      stopNote = sawCutOff ? w.cut_off : w.no_code;
    }
    return {
      outcome: "failed",
      file: null,
      problemsLeft: noCode ? [] : (rounds.at(-1)?.problems ?? []),
      ...(noCode ? { noCode: true as const } : {}),
      untraced: [],
      details: {},
      summary: "",
      rounds,
      spentUsd: spent,
      trace,
      stopNote: stopNote ?? "No file was made.",
      ...(stoppedNoData ? { noData: true as const } : {}),
    };
  }
  const kept = best as { run: BoxRun; file: { name: string; bytes: Buffer }; problems: string[] };
  if (outcome === "clean" && kept.problems.length) outcome = "problems-left";
  // A file that leaves something out is never clean (walk 18 Nov: 7 items left out, the job "clean", the card silent).
  const leftOut = leftOutOf(kept.run.files);
  if (outcome === "clean" && leftOut.length) outcome = "problems-left";
  if (outcome === "failed") outcome = "problems-left";
  // The workbook handed over carries the engine's values for every formula (sheets.ts): the checks' own run of the
  // engine on this very file. Anything else is handed over as the script wrote it.
  // A simplesheet's inputs by whose each is, on the file handed over: the card's line says these counts.
  const inputs = input.sheet ? inputCountsOf(kept.run) : null;
  // And per figure, what it labels Source and Moe's assumption: Moe's briefing says these, never more (sourcing.ts).
  const provenance = input.sheet ? inputProvenanceOf(kept.run) : null;
  const stamped =
    spec.checks === "xlsx"
      ? stampDelivered(kept.file.bytes, kept.run.checks.details ?? {}, log)
      : { bytes: kept.file.bytes, details: kept.run.checks.details ?? {} };
  // Then the delivery pass: headers, formats, colours, widths, print setup; figures and formulas unchanged (sheets.ts).
  const delivered =
    spec.checks === "xlsx"
      ? {
          ...stamped,
          bytes: polishDelivered(stamped.bytes, input.sheet ? declaredCellsOf(kept.run) : [], log),
        }
      : stamped;
  // A workbook that still shows an error value is never called clean: the card says what is left.
  const errorCells = (delivered.details.engine as EngineSummary | undefined)?.errors ?? 0;
  if (errorCells > 0 && !kept.problems.some((p) => /error/i.test(p))) {
    kept.problems.push(
      `${errorCells} formula cell(s) show an error value (#REF!, #DIV/0! or similar) in the file.`
    );
    if (outcome === "clean") outcome = "problems-left";
  }
  return {
    outcome,
    file: { name: kept.file.name, bytes: delivered.bytes, mime: spec.mime },
    problemsLeft: kept.problems,
    untraced: untracedOf(kept.run),
    leftOut,
    details: delivered.details,
    summary: kept.run.stdout.trim().slice(-1500),
    rounds,
    spentUsd: spent,
    trace,
    stopNote: outcome === "clean" ? null : stopNote,
    ...(inputs ? { inputs } : {}),
    ...(provenance ? { provenance } : {}),
  };
}
