/**
 * A file made from the chat, as a file job (lib/file-jobs.ts runs it): read the material (the answers, the uploads,
 * the cited sources in full), then makeFile, then the outcome the card and Moe's next turn read. One cap: the job's
 * cap covers the full re-reads and the model calls together; makeFile gets what the re-reads left of it.
 */
import {
  AgentError,
  type AgentDeps,
  type AgentResult,
  type SpendStep,
} from "../document-agents/types.js";
import {
  DEFAULT_TIER,
  MODELS,
  makerLimitsFor,
  modelFor,
  TIERS,
  type MakerLimits,
  type ModelKey,
  type Tier,
} from "../moe-next/models.js";
import { defineModel, defineNumber } from "../moe-content/store.js";
import { makeFile, typicalCostUsd } from "./loop.js";
import { moesAssumption } from "../moe-next/asks.js";
import { fill } from "../moe-content/store.js";
import { assumptionsWords, figuresWords } from "../sheets/words.js";
import { citedFacts, moesOwnWords } from "../sheets/provenance.js";
import { sourcedLine } from "../moe-next/sourced-figures.js";
import { dropTraced } from "./trace.js";
import type { GatheredMaterial, MakerRequest } from "./material.js";
import { outcomeOf, resultLine, type FileOutcome } from "./outcome.js";
import {
  BoxTooLarge,
  BoxUnavailable,
  type BoxDriver,
  type MakeFileDeps,
  type MakeFormat,
} from "./types.js";

/**
 * A file the maker could not make, with what happened kept for the job's row. `repeats`: the same material would fail
 * the same way (nothing to make it from, files too large, inputs that gave the workbook nothing), so the card offers no
 * Try again and its line says what would help.
 */
export class MakerFailed extends AgentError {
  constructor(
    message: string,
    public outcome: FileOutcome,
    public repeats = false
  ) {
    super(message);
  }
}

export type ChatFileResult = AgentResult & { outcome: FileOutcome };

/**
 * The fix budget, as hundredths of what a typical file costs (setting:maker.fix_budget_pct; 150 = 1.5x, the same factor
 * every other file job stops at): no fix round or logic review starts past it, so a file whose checks keep finding
 * something is handed over near its quote rather than at the hard cap (walk 11 Nov: $0.46 against a $0.21 quote).
 */
const fixBudgetPct = defineNumber("setting:maker.fix_budget_pct", 150);

/**
 * The Excel maker's limits per tier as store keys, in whole units: the cost cap in cents, the time limit in minutes, a
 * call's output allowance in tokens. Their defaults are the tier's makerLimits (models.ts TIERS), the one place they
 * are set.
 */
function limitKeys(tier: Tier, keys: { cap: string; time: string; tokens: string }) {
  const d = makerLimitsFor(tier);
  return {
    capCents: defineNumber(keys.cap, Math.round(d.capUsd * 100)),
    timeMin: defineNumber(keys.time, Math.round(d.timeMs / 60_000)),
    maxTokens: defineNumber(keys.tokens, d.maxTokens),
  };
}
const LIMIT_KEYS: Record<Tier, ReturnType<typeof limitKeys>> = {
  casual: limitKeys("casual", {
    cap: "setting:maker.casual_cap_cents",
    time: "setting:maker.casual_time_min",
    tokens: "setting:maker.casual_max_tokens",
  }),
  serious: limitKeys("serious", {
    cap: "setting:maker.serious_cap_cents",
    time: "setting:maker.serious_time_min",
    tokens: "setting:maker.serious_max_tokens",
  }),
};

/**
 * The Excel maker's limits for a tier, as the store has them now (once per job): its cost cap (provider USD), its
 * time limit and a call's output allowance.
 */
export function makerLimitsOf(tier: Tier): MakerLimits {
  const k = LIMIT_KEYS[tier];
  return {
    ...makerLimitsFor(tier),
    capUsd: k.capCents() / 100,
    timeMs: k.timeMin() * 60_000,
    maxTokens: k.maxTokens(),
  };
}

/**
 * The next model for the Excel maker's role, per tier (model:maker_fallback.<tier>): a reply with no code from the maker
 * goes to it once, and the job goes on with it (loop.ts). Its default is the tier's own maker default, which means none:
 * the Bench lists one by picking another model. A pick equal to the maker the job runs is none too.
 */
const FALLBACK_KEYS: Record<Tier, () => ModelKey> = {
  casual: defineModel<ModelKey>("model:maker_fallback.casual", TIERS.casual.models.maker),
  serious: defineModel<ModelKey>("model:maker_fallback.serious", TIERS.serious.models.maker),
};

/** The maker's next model on `tier`, or null when the Bench lists none. */
export function makerFallbackFor(
  tier: Tier,
  maker: ModelKey = modelFor(tier, "maker")
): ModelKey | null {
  const pick = FALLBACK_KEYS[tier]();
  if (!Object.hasOwn(MODELS, pick)) return null;
  return pick === TIERS[tier].models.maker || pick === maker ? null : pick;
}

/** The request as the model reads it: the analyst's words, their assumptions, the uploads that could not be found. */
export function requestText(
  req: MakerRequest,
  missingUploads: string[] = [],
  macroFiles: string[] = [],
  /** A simplesheet: whose each assumption is goes in inputs.json, not in a Notes cell (prompt:sheets.ASSUMPTIONS). */
  opts: { simplesheet?: boolean } = {}
): string {
  const lines = [req.what.trim()];
  if (req.figures?.length && opts.simplesheet)
    lines.push(fill(figuresWords(), { figures: req.figures.map(sourcedLine).join("; ") }));
  else if (req.figures?.length)
    lines.push(
      `Figures from the chat's sources (source figures, not assumptions: never write "assumption" beside one). Take each from its source in /work/in onto Facts, its Where naming the source and page given here; on Inputs it is a formula pointing at Facts, its Notes naming the source. ${req.figures.map(sourcedLine).join("; ")}`
    );
  if (req.assumptions?.trim() && opts.simplesheet)
    lines.push(
      fill(assumptionsWords(), {
        mark: moesAssumption().trimEnd(),
        assumptions: req.assumptions.trim(),
      })
    );
  else if (req.assumptions?.trim())
    lines.push(
      `Assumptions for the model (put each on the Inputs sheet in blue). One the analyst gave is theirs: say "assumption, from the analyst" in its Notes. One that starts "${moesAssumption().trimEnd()}" is Moe's own, not the analyst's: say "assumption, Moe's own, not given by the analyst" in its Notes, so a reader can tell whose it is. ${req.assumptions.trim()}`
    );
  if (macroFiles.length)
    lines.push(
      `${macroFiles.join(", ")} ${macroFiles.length === 1 ? "has" : "have"} macros. Macros never run here: read the values only, and say in your printed summary that the macros were not run.`
    );
  if (missingUploads.length)
    lines.push(
      `These files the analyst named were not found, so they are not in /work/in: ${missingUploads.join(", ")}. Say so in your printed summary.`
    );
  return lines.join("\n\n");
}

/** A safe file name ending in the format's extension: the model's own name when it is usable, else the title. */
export function fileNameFrom(made: string, title: string, ext: string): string {
  const clean = (s: string) =>
    (s.split(/[\\/]/).pop() ?? "")
      .replace(/\.[a-z0-9]{1,5}$/i, "")
      .replace(/[^A-Za-z0-9 ._()&-]+/g, " ")
      .replace(/^[\s.]+|[\s.]+$/g, "")
      .replace(/\s+/g, " ")
      .slice(0, 100);
  const base = clean(made) || clean(title) || "Workbook";
  return `${base}.${ext}`;
}

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "4 sheets, 120 formulas" from the checks' details. */
export function unitsOf(details: Record<string, unknown>): string {
  const sheets = Array.isArray(details.sheets) ? details.sheets.length : 0;
  const formulas = typeof details.formulas === "number" ? details.formulas : 0;
  if (!sheets) return "workbook";
  return formulas
    ? `${plural(sheets, "sheet", "sheets")}, ${plural(formulas, "formula", "formulas")}`
    : plural(sheets, "sheet", "sheets");
}

/** The texts a figure may be traced to: the answer, the sources, the uploads that are text, the chat's own words. */
function traceTexts(material: GatheredMaterial): string[] {
  const readable = /\.(txt|md|csv|tsv|json)$/i;
  return [
    ...(material.answer ? [material.answer] : []),
    ...material.sources.map((s) => s.text),
    ...material.uploads.filter((u) => readable.test(u.name)).map((u) => u.bytes.toString("utf8")),
    ...(material.alsoTraced ?? []),
  ];
}

export async function makeChatFile(args: {
  format: MakeFormat;
  request: MakerRequest;
  title: string;
  material: (signal: AbortSignal) => Promise<GatheredMaterial & { missingUploads?: string[] }>;
  maker: { chat: MakeFileDeps["chat"]; box: BoxDriver };
  deps: AgentDeps;
  /** The job's one cap (provider USD): the re-reads and the model calls together. */
  capUsd: number;
  /** Hears one line per model call (loop.ts); the logs are where a slow or cut-off call shows. */
  log?: MakeFileDeps["log"];
  /** Build a simplesheet (setting:sheets.simplesheets, read when the job started): file-maker/simplesheet.ts. */
  simplesheet?: boolean;
}): Promise<ChatFileResult> {
  const { deps } = args;
  const tier = deps.tier ?? DEFAULT_TIER;
  const limits = makerLimitsOf(tier);
  const t0 = Date.now();
  deps.onStep(0);
  const material = await args.material(deps.signal);
  if (material.usd > 0) deps.onSpend(material.usd);
  const readStep: SpendStep = {
    step: "Reading the material",
    usd: material.usd,
    ms: Date.now() - t0,
    note: material.notes.join(" ").slice(0, 300) || undefined,
  };
  if (!material.answer && !material.uploads.length) {
    const outcome = outcomeOf(
      {
        outcome: "failed",
        file: null,
        problemsLeft: [],
        untraced: [],
        details: {},
        summary: "",
        rounds: [],
        spentUsd: material.usd,
        trace: [readStep],
        stopNote: "There was no answer or upload to make it from.",
      },
      { answers: material.answerNumbers, notes: material.notes }
    );
    throw new MakerFailed(
      "There was no answer or upload in this chat to make it from.",
      outcome,
      true
    );
  }
  const failed = (message: string, stopNote: string, repeats = false) =>
    new MakerFailed(
      message,
      outcomeOf(
        {
          outcome: "failed",
          file: null,
          problemsLeft: [],
          untraced: [],
          details: {},
          summary: "",
          rounds: [],
          spentUsd: material.usd,
          trace: [readStep],
          stopNote,
        },
        { answers: material.answerNumbers, notes: material.notes }
      ),
      repeats
    );
  const request = requestText(
    args.request,
    material.missingUploads,
    material.uploads.filter((u) => /\.xlsm$/i.test(u.name)).map((u) => u.name),
    { simplesheet: !!args.simplesheet }
  );
  const fallbackModel = makerFallbackFor(tier);
  let result;
  try {
    result = await makeFile(
      {
        format: args.format,
        request,
        answer: material.answer,
        uploads: material.uploads,
        sources: material.sources,
        title: args.title,
        ...(args.simplesheet
          ? {
              sheet: {
                said: material.said ?? "",
                request,
                sources: material.sources,
                // The figures this chat cites, each with its source: an input holding one is a source (provenance.ts).
                facts: citedFacts({
                  answer: material.answer,
                  sources: material.sources,
                  figures: args.request.figures ?? [],
                }),
                // The request's figures and assumptions: one the model holds in no cell is asked about (checks.ts).
                asked: [
                  ...(args.request.figures ?? []).map((f) => f.figure),
                  ...(args.request.assumptions ?? "")
                    .split(/;\s+/)
                    .map((c) => c.trim())
                    .filter(Boolean),
                ],
                // What the analyst was told is Moe's own: the offer's marked clauses, the answers' "my default".
                moes: moesOwnWords({
                  answer: material.answer,
                  assumptions: args.request.assumptions ?? "",
                  mark: moesAssumption(),
                }),
              },
            }
          : {}),
      },
      {
        chat: args.maker.chat,
        box: args.maker.box,
        signal: deps.signal,
        onStep: (i) => deps.onStep(i),
        onProgress: deps.onProgress,
        onSpend: deps.onSpend,
        log: args.log,
      },
      {
        capUsd: Math.max(0, args.capUsd - material.usd),
        fixBudgetUsd: Math.max(
          0,
          (fixBudgetPct() / 100) * typicalCostUsd(modelFor(tier, "maker")) - material.usd
        ),
        timeMs: limits.timeMs,
        maxTokens: limits.maxTokens,
        model: modelFor(tier, "maker"),
        ...(fallbackModel ? { fallbackModel } : {}),
      }
    );
  } catch (e) {
    if (e instanceof BoxTooLarge)
      throw failed(
        "The files are too large to send to the service that builds spreadsheets, so nothing was made. Try fewer or smaller files (about 20 MB together at most).",
        `The box request was too large: ${e.message.slice(0, 200)}`,
        true
      );
    if (e instanceof BoxUnavailable)
      throw failed(
        "The service that builds spreadsheets couldn't be reached, so nothing was made. Try again in a minute.",
        `The box was unavailable: ${e.message.slice(0, 200)}`
      );
    throw e;
  }
  // The box lists the typed-in figures it found in no input. A figure the chat itself prints (an answer not chosen, the
  // analyst's own numbers) or the box could not match by format is traced: it is not listed on the card.
  const untraced = dropTraced(result.untraced, traceTexts(material));
  const outcome = outcomeOf(
    { ...result, untraced, spentUsd: result.spentUsd + material.usd },
    {
      answers: material.answerNumbers,
      notes: material.notes,
      ...(material.missingUploads?.length ? { missingUploads: material.missingUploads } : {}),
    }
  );
  if (!result.file)
    throw new MakerFailed(
      `The spreadsheet couldn't be made. ${result.stopNote ?? ""}`.trim().slice(0, 300),
      outcome,
      !!result.noData
    );
  const units = unitsOf(result.details);
  return {
    bytes: result.file.bytes,
    fileName: fileNameFrom(result.file.name, args.title, "xlsx"),
    mime: result.file.mime,
    units,
    flags: material.notes.slice(0, 2),
    summary: resultLine(outcome),
    // What the script printed about what it built (what it could not find, how it read the inputs): ours, kept on
    // the job's trace for the Bench, never in the analyst's file.
    trace: [
      readStep,
      ...result.trace,
      ...(result.summary
        ? [
            {
              step: "What the maker said it built",
              usd: 0,
              ms: 0,
              note: result.summary.slice(0, 1500),
            },
          ]
        : []),
    ],
    outcome,
    ...(args.simplesheet ? { simplesheet: true as const } : {}),
  };
}
