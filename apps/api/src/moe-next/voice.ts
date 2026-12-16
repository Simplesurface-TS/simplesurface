/**
 * The chat voice (Joshua, 14 Oct): one sub-agent in Moe's chat layer that writes what the analyst reads around Moe's
 * answer, so Moe writes for correctness and completeness and never for the screen. One brief (VOICE_BRIEF, from the
 * chat kit), one function per moment:
 *
 *   start    the ack: one line within 3 s of the question, saying what Moe is about to do (SSE `run:ack`)
 *   round    one line per research round, phrasing its raw fact line (SSE `activity:phrased`)
 *   sofar    at most every 20 s of a run of two rounds or more: what has been found, what is being done now (a note
 *            step in the working strip)
 *   answer   Moe's final markdown re-flowed for reading: only when code finds it broken (needsReflow), and kept only
 *            when code finds the same facts in it (sameFacts)
 *   outcome  how a file or a filing turned out, in plain words, from facts code hands it
 *
 * The after-answer check (a model judging the answer done or not done, and a correction round) went on 12 Nov: 69% of
 * its corrections on staging were the check wrong.
 *
 * The chips under an answer ("Reply with", "Next steps") are not the voice's: Moe writes them with its answer
 * (chips.ts).
 *
 * The brief is the chat kit (packages/shared/skills/chat, chat-kit.ts): who Moe is (CHARACTER.md), the role in
 * AGENT.md, the comms skill for the lines, the format skill for the answer.
 *
 * Every moment has a time limit and a code fallback, so a slow or absent voice costs the analyst nothing: the moment
 * then shows nothing, or the code's own line. The voice never sees sources or the report, only the material each moment
 * names. Every failure is "no line", never an error. Its cost goes on the run (or the filing) like every other step.
 *
 * Host: DeepSeek V4 Flash with its reasoning off, the fastest open model our hosts serve, on OpenRouter once Together
 * says it no longer serves it (12 Nov, llm.ts servesNotModel) (GLM-5.3 Flash on Fireworks cannot turn its reasoning off: 'none' is refused
 * there; probe0/pointer.ts measured V4 Flash on Together
 * honouring reasoning.enabled=false fully). VOICE_PROVIDER=groq with GROQ_API_KEY set runs the voice on Groq instead
 * (models.ts "voice-groq": VOICE_MODEL, default openai/gpt-oss-20b, open-weight models only), and that is how it is
 * deployed: deploy/cloudbuild.yaml sets VOICE_PROVIDER=groq, VOICE_MODEL=openai/gpt-oss-120b and GROQ_API_KEY from
 * the secret groq-api-key (CEO, 22 Oct 2026; Groq Zero Data Retention on). Any Groq error falls back to the default
 * host once. MOE_VOICE=off turns every voice call off (code fallbacks only).
 */
import { runAckSchema, type RunAck } from "@simplesurface/shared";
import { callHosts, chat, type CallOpts, type CallResult } from "./llm.js";
import { providerKey } from "./keys.js";
import { opsLog } from "../lib/ops-log.js";
import { redactErrorText } from "./trace.js";
import { expandRanges } from "./cite.js";
import { readFigures, sameValue, type ReadFigure } from "@simplesurface/shared/figures";
import { CURRENCY_ISO } from "@simplesurface/shared/report-numbers";
import { callsItAReport } from "./simpledoc-word.js";
import { DEFAULT_TIER, modelFor, type ModelKey, type Tier } from "./models.js";
import type { RoundCall } from "./tools.js";
import { chatKit, characterBrief } from "./chat-kit.js";
import { defineNumber, defineTable, defineText, fill } from "../moe-content/store.js";
import { defineRegexRule } from "../moe-content/rules.js";
import { namesFile } from "./briefing.js";
import { REF_ID_ONLY, stripRefIds } from "./ref-ids.js";

export { stripRefIds };
import {
  chipCount,
  MIN_USABLE_CHIPS,
  parseChips,
  repairChips,
  SHOWN_PROMPT_MAX,
  suggestionsMaxTokens,
  suggestionsTimeoutMs,
  suggestionsBrief,
  type SuggestionChip,
  type SuggestPlace,
  type WorkspaceLabel,
} from "./suggestions.js";

/** The default host's model (see the header): the casual tier's pick; fastCall asks for the turn's tier (models.ts). */
export const VOICE_MODEL: ModelKey = modelFor(DEFAULT_TIER, "voice");
/** The voice on Groq, when VOICE_PROVIDER=groq and GROQ_API_KEY are set (the deployed API, and local when set). */
const GROQ_VOICE_MODEL: ModelKey = "voice-groq";
/** Room for a reasoning model's (low) reasoning on Groq, on top of the moment's own output allowance. */
const GROQ_REASONING_TOKENS = 384;

export type VoiceMoment = "start" | "round" | "sofar" | "answer" | "outcome";

/**
 * Each moment's time limit. The ack: 1.5 s was too tight beside a starting run (0.6–0.8 s alone, about 1.5 s beside a
 * run, measured on local 8 Oct). The round line must land while its round runs. The answer's re-flow comes before the
 * answer shows, and only when code finds its layout broken.
 */
export const VOICE_TIMEOUT_MS: Record<VoiceMoment, number> = {
  start: 3_000,
  round: 1_500,
  sofar: 2_500,
  answer: 6_000,
  outcome: 2_500,
};
/** The time limits as settings (the outcome's is not one): read once per call, by voiceTimeoutMs. */
const TIMEOUT_SETTINGS: Partial<Record<VoiceMoment, () => number>> = {
  start: defineNumber("setting:voice.ack_timeout_ms", VOICE_TIMEOUT_MS.start),
  round: defineNumber("setting:voice.round_timeout_ms", VOICE_TIMEOUT_MS.round),
  sofar: defineNumber("setting:voice.sofar_timeout_ms", VOICE_TIMEOUT_MS.sofar),
  answer: defineNumber("setting:voice.answer_timeout_ms", VOICE_TIMEOUT_MS.answer),
};
/** A moment's time limit as the turn's content scope has it (VOICE_TIMEOUT_MS is the default). */
export function voiceTimeoutMs(moment: VoiceMoment): number {
  return TIMEOUT_SETTINGS[moment]?.() ?? VOICE_TIMEOUT_MS[moment];
}

/** The "so far" line: at most this often, and only once the run has this many rounds. */
export const SOFAR_EVERY_MS = 20_000;
export const SOFAR_MIN_ROUNDS = 2;
/** The store's reads of the two: once per turn (routes/moe/orchestrator.ts), never at route registration. */
export const sofarEveryMs = defineNumber("setting:voice.sofar_every_ms", SOFAR_EVERY_MS);
export const sofarMinRounds = defineNumber("setting:voice.sofar_min_rounds", SOFAR_MIN_ROUNDS);

/**
 * When the voice runs on two hosts (Groq, then the default host), how far into a moment's time limit the second is
 * asked if the first has not answered yet. The first is not cut: both run, the first good reply is the line and the
 * other call is cancelled. A first host that fails is followed at once.
 *
 * Before 24 Nov the first host was cut at 60% of the limit and the second got the 40% left (FALLBACK_SHARE): on a
 * round line's 1.5 s that is 600 ms, too little for DeepSeek V4 Flash on its host, so each Groq timeout (about one per
 * run, study of 23 Nov) lost the line: 45% of the voice's lines were dropped. Now the default host has 60% of the limit
 * (900 ms on a round line) and Groq keeps all of it. A code constant, not a content-store setting.
 */
export const FALLBACK_AFTER_SHARE = 0.4;
/** When the second host is asked, in ms from the start of the moment: at least 1 ms, at most the whole limit. */
export const fallbackAfterMs = (timeoutMs: number): number =>
  Math.max(1, Math.min(timeoutMs, Math.floor(timeoutMs * FALLBACK_AFTER_SHARE)));

/** One model call (tests pass a scripted one). */
export type FastCall = (o: CallOpts) => Promise<CallResult>;

/** False when MOE_VOICE=off: no voice call is made, every moment shows its code fallback. */
export const voiceOn = (): boolean => (process.env.MOE_VOICE ?? "").trim().toLowerCase() !== "off";

const onGroq = (): boolean =>
  (process.env.VOICE_PROVIDER ?? "").trim().toLowerCase() === "groq" && !!providerKey("groq");

/**
 * The brief for one moment, from the chat kit (chat-kit.ts, packages/shared/skills/chat): who Moe is, the role, then
 * only what that moment needs. A comms moment gets its own paragraph of the comms skill and never the other four (handed all
 * five, gpt-oss-20b answered all five at once, in markdown: 14 Oct); the answer moment gets the format skill, the same
 * text Moe writes its answers by.
 */
export function voiceBrief(moment: VoiceMoment): string {
  const kit = chatKit();
  const part = moment === "answer" ? kit.format.body : kit.moments[moment];
  return [characterBrief("voice"), kit.role.body, part].join("\n\n");
}

/** Reasoning off on Together (see the header; it no longer serves V4 Flash, nor does Fireworks) and OpenRouter. */
const FAST_HOST_BODY: CallOpts["hostBody"] = {
  together: {
    reasoning_effort: undefined,
    reasoning: { enabled: false },
    chat_template_kwargs: { thinking: false },
  },
  // The last-resort host (llm.ts): reasoning off there too, or the voice's time limit runs out before the reply.
  openrouter: { reasoning: { enabled: false } },
};

/**
 * One voice call that resolves within `timeoutMs` whatever the host does: null when the call failed or was too slow
 * (the call is then cancelled), else the host's reply. On Groq, the default host is asked too when Groq fails or has
 * not answered by fallbackAfterMs, inside the same time limit, and the first reply is the one kept. Null at once when
 * the voice is off, or no host has a key and no scripted call is given: say nothing rather than try and fail.
 */
async function fastCall(input: {
  messages: CallOpts["messages"];
  maxTokens: number;
  timeoutMs: number;
  temperature?: number;
  json?: boolean;
  call?: FastCall;
  signal?: AbortSignal;
  /** The tier the turn runs on: it picks the voice's model (models.ts TIERS). Default casual. */
  tier?: Tier;
}): Promise<CallResult | null> {
  if (!voiceOn()) return null;
  const voice = modelFor(input.tier ?? DEFAULT_TIER, "voice");
  const models = onGroq() ? [GROQ_VOICE_MODEL, voice] : [voice];
  const usable = input.call
    ? models
    : models.filter((m) => callHosts(m).some((h) => providerKey(h)));
  if (!usable.length) return null;
  const call = input.call ?? chat;
  const stop = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, stop.signal]) : stop.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      stop.abort(new Error("voice call timed out"));
      resolve(null);
    }, input.timeoutMs);
    timer.unref?.();
  });
  // Each host in order: the next one is asked when this one fails, or when it has not answered by fallbackAfterMs.
  // Every call keeps running until the limit; the first good reply wins and the others are cancelled.
  const asked = new Promise<CallResult | null>((resolve) => {
    let next = 0;
    let running = 0;
    let settled = false;
    let hedge: ReturnType<typeof setTimeout> | undefined;
    const attempts: AbortController[] = [];
    const finish = (r: CallResult | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(hedge);
      for (const a of attempts)
        if (!a.signal.aborted) a.abort(new Error("voice: answered elsewhere"));
      resolve(r);
    };
    signal.addEventListener("abort", () => finish(null), { once: true });
    const askNext = () => {
      clearTimeout(hedge);
      if (settled || signal.aborted) return;
      if (next >= usable.length) {
        if (!running) finish(null);
        return;
      }
      const i = next++;
      const model = usable[i]!;
      const attempt = new AbortController();
      attempts.push(attempt);
      running++;
      if (next < usable.length) {
        hedge = setTimeout(() => {
          if (settled || signal.aborted) return;
          opsLog("info", "moe.voice.fallback_asked", {
            model,
            next: usable[next] ?? null,
            afterMs: fallbackAfterMs(input.timeoutMs),
          });
          askNext();
        }, fallbackAfterMs(input.timeoutMs));
        hedge.unref?.();
      }
      Promise.resolve()
        .then(() =>
          call({
            model,
            messages: input.messages,
            maxTokens: model !== voice ? input.maxTokens + GROQ_REASONING_TOKENS : input.maxTokens,
            temperature: input.temperature ?? 0.3,
            timeoutMs: input.timeoutMs,
            // Narration has its own place in the model queue: a big job's calls cannot hold its lines up.
            lane: "narration",
            signal: AbortSignal.any([signal, attempt.signal]),
            ...(input.json ? { json: true } : {}),
            hostBody: FAST_HOST_BODY,
          })
        )
        .then(
          (r) => {
            running--;
            finish(r);
          },
          (err: unknown) => {
            running--;
            if (settled || signal.aborted) return;
            // The next model, if any, at once. Said at warn, never swallowed: for weeks every check went to Groq
            // because V4 Flash's only host answered 400, and nothing said so (12 Nov).
            opsLog("warn", "moe.voice.model_failed", {
              model,
              next: usable[next] ?? null,
              error: redactErrorText(err).slice(0, 200),
            });
            askNext();
          }
        );
    };
    askNext();
  });
  try {
    return await Promise.race([asked, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** One moment's call: the brief, then the moment and its material. */
function ask(
  moment: VoiceMoment,
  material: string,
  o: {
    maxTokens: number;
    temperature?: number;
    json?: boolean;
    call?: FastCall;
    signal?: AbortSignal;
    timeoutMs?: number;
    tier?: Tier;
  }
): Promise<CallResult | null> {
  return fastCall({
    ...(o.tier ? { tier: o.tier } : {}),
    messages: [
      { role: "system", content: voiceBrief(moment) },
      { role: "user", content: `MOMENT: ${moment}\n\n${material}` },
    ],
    maxTokens: o.maxTokens,
    timeoutMs: o.timeoutMs ?? voiceTimeoutMs(moment),
    ...(o.temperature !== undefined ? { temperature: o.temperature } : {}),
    ...(o.json ? { json: true } : {}),
    call: o.call,
    signal: o.signal,
  });
}

/** Seams every moment takes: a scripted call (tests), the run's stop signal, a different time limit. */
type MomentOpts = { call?: FastCall; signal?: AbortSignal; timeoutMs?: number; tier?: Tier };

/** A voice line not shown, and why, with the start of what the host wrote: the caller logs it ("moe: voice dropped"). */
export type VoiceDrop = { moment: VoiceMoment | SuggestPlace; reason: string; raw: string };

function drop(
  moment: VoiceMoment | SuggestPlace,
  reason: string,
  raw: string | null | undefined
): VoiceDrop {
  return { moment, reason, raw: (raw ?? "").slice(0, 160) };
}

/** No reply in time, or the host failed: a drop too, unless the voice is off. */
const noReply = (moment: VoiceMoment | SuggestPlace): { dropped?: VoiceDrop } =>
  voiceOn() ? { dropped: drop(moment, "no reply in time", "") } : {};

/**
 * Logs a dropped line, when there is one, as "moe: voice dropped { moment, reason, rawChars }". The line itself is not
 * logged (it paraphrases the analyst's question and the pages read), and a reason keeps its shape without the
 * quoted name.
 */
export function logVoiceDrop(
  log: { info: (obj: Record<string, unknown>, msg: string) => void },
  dropped: VoiceDrop | undefined,
  context: Record<string, unknown> = {}
): void {
  if (dropped)
    log.info(
      {
        ...context,
        moment: dropped.moment,
        reason: dropped.reason.replace(/"[^"]*"/g, '"…"'),
        rawChars: dropped.raw.length,
      },
      "moe: voice dropped"
    );
}

/** Told why a check said no (the first reason wins); the checks return null either way. */
type Why = (reason: string) => void;
const no = (why: Why | undefined, reason: string): null => {
  why?.(reason);
  return null;
};
/** Collects the first reason a check gives. */
function reasonOf(): { why: Why; reason: () => string } {
  let first = "";
  return {
    why: (r) => {
      first ||= r;
    },
    reason: () => first || "unusable",
  };
}

/* ───────────────────────── checks on a line ───────────────────────── */

/**
 * The names of Moe's own actions: a line that shows one reads as machinery. The only words kept off the screen, and
 * only these three; every other word is the analyst's to read.
 */
export const INTERNAL_NAMES =
  /\b(?:place_on_canvas|make_file|put_in_report|put_in_simpledoc|edit_simpledoc|generate_image)\b/;

/** Markdown a one-line chat moment never carries: bold marks, a heading, a list dash. A line with any is the model echoing its material. */
const MARKDOWN_IN_LINE = /\*\*|__|(?:^|\s)#{1,6}\s|^[-*•]\s/;
/** The two as rules: INTERNAL_NAMES stays the default (and the copy check's list, moe-content/contract.ts). */
const internalNames = defineRegexRule("rule:voice.INTERNAL_NAMES", INTERNAL_NAMES);
const markdownInLine = defineRegexRule("rule:voice.MARKDOWN_IN_LINE", MARKDOWN_IN_LINE);
type LineRules = { internal: RegExp; markdown: RegExp };
/** The line rules as the turn's content scope has them: read once per call, passed to cleanLine in a loop. */
const lineRules = (): LineRules => ({ internal: internalNames(), markdown: markdownInLine() });

/**
 * A line as the chat shows it, or null when there is nothing to show: thinking and wrapping quotes dropped, spaces
 * and line breaks folded, no internal action name, cut at a word boundary to `maxChars` (the screen's room).
 */
function cleanLine(
  text: string | null | undefined,
  maxChars = 200,
  why?: Why,
  rules: LineRules = lineRules(),
  ids: readonly string[] = []
): string | null {
  let t = (text ?? "")
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  t = stripRefIds(t, ids)
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .trim();
  if (!t) return no(why, "empty");
  if (rules.internal.test(t)) return no(why, "names an internal action");
  if (rules.markdown.test(t)) return no(why, "markdown in a one-line moment");
  if (t.length > maxChars) {
    const cut = t.slice(0, maxChars - 1);
    t = `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).trimEnd()}…`;
  }
  return t;
}

/** "2023-24" (any dash) read as the two years it names, so a year range is never a new figure "24". */
const YEAR_RANGE = /\b((?:19|20)\d{2})[-\u2013\u2011](\d{2})\b/g;

/** Every number a text writes (../numbers.ts, `every`), citation tags left out and year ranges spelled out. */
function numbersIn(text: string): ReadFigure[] {
  const spelled = stripMarkers(text).replace(
    YEAR_RANGE,
    (_, y: string, t: string) => `${y} ${y.slice(0, 2)}${t}`
  );
  return readFigures(spelled, { every: true });
}

/**
 * The figures in a text as written: the number without its grouping, with its currency or per cent ("€1.3", "45%",
 * "1149307"). Both sides of a comparison read the same tokens.
 */
function figuresIn(text: string): string[] {
  return numbersIn(text).map((f) => (f.unit === "%" ? `${f.shown}%` : `${f.unit ?? ""}${f.shown}`));
}

/**
 * True when every figure in `line` is one the material holds: the same number as written, or the same value within
 * the line's rounding once scale words are read ("Rs 726 crore" is held by "7,258.4 INR million"). The voice adds none.
 */
function onlyGivenFigures(line: string, material: string): boolean {
  const given = numbersIn(material);
  return numbersIn(line).every((f) => given.some((g) => g.shown === f.shown || sameValue(f, g)));
}

/* ───────────────────────── files the line names ───────────────────────── */

/**
 * The first workspace file the line names that `given` (the question, what came with it, the round's actions) does
 * not: a line never brings in a file the ask is not about. Null when there is none.
 */
export function strayFile(line: string, files: string[], given: string): string | null {
  return files.find((f) => namesFile(line, f) && !namesFile(given, f)) ?? null;
}

/** The stray-name rule's numbers: a name's stem, and the shortest name it reads. */
const nameStemChars = defineNumber("setting:voice.name_stem_chars", 4);
const nameMinChars = defineNumber("setting:voice.name_min_chars", 3);

/**
 * The first proper name in the line (a capitalised word that does not open a sentence) that `given` does not hold,
 * matched on its first four letters so "Europe" is held by "European"; abbreviations of two letters ("Rs", "EU") are left alone. A line names no company, place or source the
 * ask and the actions do not. Null when there is none.
 */
export function strayName(line: string, given: string): string | null {
  const lower = given.toLowerCase();
  const stemChars = nameStemChars();
  const minChars = nameMinChars();
  const stem = (n: string) => n.toLowerCase().slice(0, Math.min(n.length, stemChars));
  return namesIn(line).find((n) => n.length >= minChars && !lower.includes(stem(n))) ?? null;
}

/* ───────────────────────── start (the ack) ───────────────────────── */

/**
 * The ack as the chat shows it, or null when it is not one plain sentence, holds a figure or a name `material` does
 * not, or names a workspace file (`files`) the material does not.
 */
const ackLineChars = defineNumber("setting:voice.ack_line_chars", 200);
const ackMaxTokens = defineNumber("setting:voice.ack_max_tokens", 80);
const ackWorkspaceChars = defineNumber("setting:voice.ack_workspace_chars", 1_200);
const ackQuestionChars = defineNumber("setting:voice.ack_question_chars", 1_000);

export function cleanAck(
  text: string | null | undefined,
  material = "",
  why?: Why,
  files: string[] = []
): RunAck | null {
  const t = cleanLine(text, ackLineChars(), why);
  if (!t) return null;
  if (!onlyGivenFigures(t, material)) return no(why, "a figure the material does not hold");
  const name = strayName(t, material);
  if (name) return no(why, `names "${name}", which the material does not`);
  const stray = strayFile(t, files, material);
  if (stray) return no(why, `names the file "${stray}", which the ask does not`);
  const parsed = runAckSchema.safeParse({ text: t });
  return parsed.success ? parsed.data : no(why, "not one sentence the ack can show");
}

/**
 * Code's own ack when the voice's is dropped, late or off: plain, true on any turn (one that runs no search too), so the
 * strip never shows a research label for a turn that does no research.
 */
export const PLAIN_ACK: RunAck = { text: "Looking at this…" };
const plainAckText = defineText("copy:voice.PLAIN_ACK", PLAIN_ACK.text);
/** PLAIN_ACK as the turn's content scope has it. */
export const plainAck = (): RunAck => {
  const text = plainAckText();
  return text === PLAIN_ACK.text ? PLAIN_ACK : { text };
};

/**
 * The ack for one question: the voice's line (`voiced`), or code's PLAIN_ACK when the call failed, was too slow or
 * wrote something unusable (`dropped` says why). `call` is set whenever the host answered, so the caller can meter it.
 */
export async function voiceStart(
  input: {
    question: string;
    /** briefing.ts briefingSummary: the files the ask names, the report's state, what came with the question. */
    summary: string;
    /** The workspace's file titles: a line naming one the ask does not is dropped. */
    files?: string[];
  } & MomentOpts
): Promise<{
  /** Null only from a test's scripted voice; voiceStart always has one. */
  ack: RunAck | null;
  voiced: boolean;
  call: CallResult | null;
  dropped?: VoiceDrop;
}> {
  const material = `WORKSPACE\n${input.summary.slice(0, ackWorkspaceChars())}\n\nQUESTION\n${input.question.slice(0, ackQuestionChars())}`;
  const r = await ask("start", material, { maxTokens: ackMaxTokens(), ...input });
  if (!r) return { ack: plainAck(), voiced: false, call: null, ...noReply("start") };
  const w = reasonOf();
  const ack = cleanAck(r.message.content, material, w.why, input.files);
  return ack
    ? { ack, voiced: true, call: r }
    : {
        ack: plainAck(),
        voiced: false,
        call: r,
        dropped: drop("start", w.reason(), r.message.content),
      };
}

/**
 * How the voice sees an action's name: put_in_report is the simpledoc's, so the voice is never handed the word
 * "report" to phrase it with. INTERNAL_NAMES keeps either name off the screen.
 */
const shownActionName = (name: string): string =>
  name === "put_in_report" ? "put_in_simpledoc" : name;

/* ───────────────────────── round ───────────────────────── */

/** The source and fact ids a round's calls name as a whole argument ({"source": "S6"}): ids, never words. */
export function callIds(calls: readonly RoundCall[]): string[] {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      if (REF_ID_ONLY.test(v.trim())) out.push(v.trim());
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  for (const c of calls) walk(c.args);
  return out;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * A round's line as the strip shows it, or null: plain text, no figure or name not in `material`, no workspace file
 * (`files.titles`) that `files.given` (the question, the round's arguments and titles) does not name.
 */
const roundLineChars = defineNumber("setting:voice.round_line_chars", 160);
const roundMaxTokens = defineNumber("setting:voice.round_max_tokens", 40);
const roundArgsChars = defineNumber("setting:voice.round_args_chars", 300);
const roundQuestionChars = defineNumber("setting:voice.round_question_chars", 600);
const roundTitleChars = defineNumber("setting:voice.round_title_chars", 160);
/**
 * A database record id (a UUID's first three blocks, any hyphen: the voice wrote R5's with non-breaking ones): never
 * words for the analyst.
 */
const RECORD_ID = /\b[0-9a-f]{8}[-‐-―][0-9a-f]{4}[-‐-―][0-9a-f]{4}\b/i;

export function cleanRoundLine(
  text: string | null | undefined,
  material = "",
  why?: Why,
  files: { titles: string[]; given: string } = { titles: [], given: "" },
  /** The ids the round's calls name ("S6"): never shown (walk 11 Nov: "Reading S6 quarterly report"). */
  ids: readonly string[] = []
): string | null {
  const t = cleanLine(text, roundLineChars(), why, lineRules(), ids);
  if (!t) return null;
  const line = t.replace(/[….]+$/, "").trim();
  if (!line) return no(why, "empty");
  // A record id copied from the round's arguments (regression set 13 Nov, R5: "Reading the "Key numbers" section of
  // document <id>" stood four minutes): the round's own fact line stands instead.
  if (RECORD_ID.test(line)) return no(why, "an internal record id");
  if (callsItAReport(line, files.given || material)) return no(why, 'calls the simpledoc "report"');
  if (!onlyGivenFigures(line, material)) return no(why, "a figure the actions do not hold");
  const name = strayName(line, material);
  if (name) return no(why, `names "${name}", which the actions do not`);
  const stray = strayFile(line, files.titles, files.given);
  if (stray) return no(why, `names the file "${stray}", which the round does not`);
  return line;
}

/**
 * One round's line, phrased while its calls run. `line` is null when the call failed, was too slow or wrote something
 * unusable: the round's raw fact line (tools.ts roundLine) then stands.
 */
export async function voiceRound(
  input: {
    question: string;
    calls: RoundCall[];
    /** The titles of the pages the round reads (run.ts RoundStart.titles). */
    titles: string[];
    /** The voice's last two or three lines this run, so it does not repeat itself. */
    recent: string[];
    /** The workspace's file titles: a line naming one the round does not is dropped. */
    files?: string[];
  } & MomentOpts
): Promise<{ line: string | null; call: CallResult | null; dropped?: VoiceDrop }> {
  if (!input.calls.length) return { line: null, call: null };
  const argsChars = roundArgsChars();
  const titleChars = roundTitleChars();
  const actions = input.calls
    .map((c) => `- ${shownActionName(c.name)}: ${clip(JSON.stringify(c.args), argsChars)}`)
    .join("\n");
  const given =
    `QUESTION\n${input.question.slice(0, roundQuestionChars())}\n\nACTIONS\n${actions}` +
    (input.titles.length
      ? `\n\nPAGES\n${input.titles.map((t) => `- ${clip(t, titleChars)}`).join("\n")}`
      : "");
  const material =
    given +
    (input.recent.length
      ? `\n\nRECENT LINES\n${input.recent
          .slice(-3)
          .map((l) => `- ${l}`)
          .join("\n")}`
      : "");
  const r = await ask("round", material, { maxTokens: roundMaxTokens(), ...input });
  if (!r) return { line: null, call: null, ...noReply("round") };
  const w = reasonOf();
  const line = cleanRoundLine(
    r.message.content,
    material,
    w.why,
    { titles: input.files ?? [], given },
    callIds(input.calls)
  );
  return line
    ? { line, call: r }
    : { line: null, call: r, dropped: drop("round", w.reason(), r.message.content) };
}

/* ───────────────────────── so far ───────────────────────── */

/** The facts the "so far" moment reads: the newest this many. */
export const SOFAR_MAX_FACTS = 40;
const sofarMaxFacts = defineNumber("setting:voice.sofar_max_facts", SOFAR_MAX_FACTS);
const sofarLineChars = defineNumber("setting:voice.sofar_line_chars", 300);
const sofarMaxTokens = defineNumber("setting:voice.sofar_max_tokens", 120);
const sofarQuestionChars = defineNumber("setting:voice.sofar_question_chars", 600);
const sofarFactChars = defineNumber("setting:voice.sofar_fact_chars", 200);

/** A "so far" line as the strip shows it, or null: not cut short, no figure the material does not hold. */
export function cleanSofar(
  text: string | null | undefined,
  material = "",
  why?: Why
): string | null {
  const t = cleanLine(text, sofarLineChars(), why);
  if (!t) return null;
  if (t.endsWith("…")) return no(why, "too long");
  if (callsItAReport(t, material)) return no(why, 'calls the simpledoc "report"');
  if (!onlyGivenFigures(t, material)) return no(why, "a number the cited facts do not hold");
  return t;
}

/** One step of the run as code recorded it (run.ts Activity), as one fact line; an empty field reads "none". */
export function sofarFact(a: {
  kind: string;
  text: string;
  detail?: string;
  count?: number;
}): string {
  const none = (v: string | number | undefined) =>
    v === undefined || v === "" ? "none" : String(v).replace(/\s+/g, " ").trim();
  if (a.kind === "search") return `search: query "${none(a.detail)}"; results ${none(a.count)}`;
  if (a.kind === "read")
    return /^Read /.test(a.text)
      ? `read: ${none(a.text.slice(5))}`
      : `read failed: ${none(a.text)}`;
  if (a.kind === "calc") return `worked out: ${none(a.text.replace(/^Worked out /, ""))}`;
  return `${a.kind}: ${none(a.text)}`;
}

/**
 * plainSofar's words: its parts and the whole line (the plurals stay code). No time: the strip never counts up (F1
 * rule); the turn's time, when there is one, is the strip's estimate from recent turns.
 */
const PLAIN_SOFAR_DEFAULTS = {
  searched_once: "searched once",
  searched_twice: "searched twice",
  searched_many: "searched {{count}} times",
  read_one: "read 1 page",
  read_many: "read {{count}} pages",
  line: "{{parts}} so far.",
};
const plainSofarWords = defineTable("copy:voice.PLAIN_SOFAR", PLAIN_SOFAR_DEFAULTS);

/**
 * The line's template. A Bench edit made before the time was taken out still holds `{{time}}`: it is an old line, not
 * one with a blank to fill, so the default stands until the Bench is edited again.
 */
function sofarLine(line: string): string {
  return line.includes("{{time}}") ? PLAIN_SOFAR_DEFAULTS.line : line;
}

/**
 * "Searched 6 times, read 3 pages so far.": code's own line, from code's counts. Empty before the run has searched or
 * read anything: there is nothing true to say yet, and the strip keeps the line it has.
 */
export function plainSofar(run: { searches: number; reads: number }): string {
  const w = plainSofarWords();
  const searched =
    run.searches === 1
      ? w.searched_once
      : run.searches === 2
        ? w.searched_twice
        : fill(w.searched_many, { count: String(run.searches) });
  const read = run.reads === 1 ? w.read_one : fill(w.read_many, { count: String(run.reads) });
  const parts = [run.searches ? searched : "", run.reads ? read : ""].filter(Boolean);
  if (!parts.length) return "";
  const line = fill(sofarLine(w.line), { parts: parts.join(", ") }).trim();
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** "I" and its contractions, the first person the comms skill asks for: never a name. */
const FIRST_PERSON = /^I(?:['’](?:m|ve|ll|d))?$/;

/**
 * Proper names and other capitalised words of a line, sentence-first words and "I" ("I'm", "I've", "I'll", "I'd")
 * aside: "BWP", "Vaillant".
 */
function namesIn(line: string): string[] {
  const out: string[] = [];
  for (const sentence of line.split(/(?<=[.!?])\s+/)) {
    const words = sentence.split(/\s+/).slice(1);
    for (const w of words) {
      const bare = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").replace(/['’]s$/, "");
      if (bare && !FIRST_PERSON.test(bare) && /^\p{Lu}/u.test(bare)) out.push(bare);
    }
  }
  return out;
}

/** The currency's names in words, by ISO code, for the currencies a fact may spell out ("US dollars", "rupees"). */
const CURRENCY_WORDS: Record<string, RegExp> = {
  USD: /\bdollars?\b/i,
  INR: /\brupees?\b/i,
  EUR: /\beuros?\b/i,
  GBP: /\b(?:pounds?|sterling)\b/i,
  JPY: /\byen\b/i,
  CNY: /\b(?:yuan|renminbi)\b/i,
};

/** The ISO code a capitalised token writes as a currency ("USD", "Rs", "US$1.3"), or null when it is not one. */
function currencyOfName(name: string): string | null {
  const m = /^(us\$|rs\.?|[a-z]{3})(?=[\d.,]|$)/i.exec(name);
  return m ? (CURRENCY_ISO[m[1]!.toLowerCase()] ?? null) : null;
}

/**
 * True when `text` mentions the currency `iso` in any form: a code or mark from CURRENCY_ISO ("USD", "$", "₹", "Rs")
 * or its name in words ("dollars", "rupees").
 */
function mentionsCurrency(text: string, iso: string): boolean {
  const lower = text.toLowerCase();
  const marks = Object.entries(CURRENCY_ISO)
    .filter(([, code]) => code === iso)
    .map(([mark]) => mark);
  const written = marks.some((mark) =>
    /^[a-z.]+$/.test(mark)
      ? new RegExp(`(?<![a-z])${mark.replace(".", "\\.")}(?![a-z])`).test(lower)
      : lower.includes(mark)
  );
  return written || (CURRENCY_WORDS[iso]?.test(text) ?? false);
}

/** The so-far reply: the line and the ids of the facts it rests on. */
function parseSofar(text: string | null): { line: string | null; used: string[] } {
  const s = (text ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").replace(/```(?:json)?/g, "");
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return { line: null, used: [] };
  try {
    const parsed = JSON.parse(s.slice(a, b + 1)) as { line?: unknown; used?: unknown };
    return {
      line: typeof parsed.line === "string" ? parsed.line : null,
      used: Array.isArray(parsed.used)
        ? parsed.used.filter((u): u is string => typeof u === "string").map((u) => u.trim())
        : [],
    };
  } catch {
    return { line: null, used: [] };
  }
}

/**
 * The voice's so-far line tested against the facts it cites, or why it is dropped: it must cite facts that exist, and
 * every name and number in it must be in those facts.
 */
export function checkSofar(
  raw: string | null,
  facts: Map<string, string>
): { line: string } | { reason: string } {
  const reply = parseSofar(raw);
  const cited = reply.used.map((id) => facts.get(id));
  if (!reply.used.length) return { reason: "cites no fact" };
  if (cited.some((f) => f === undefined)) return { reason: "cites a fact that does not exist" };
  const text = cited.join("\n");
  const w = reasonOf();
  const line = cleanSofar(reply.line, text, w.why);
  if (!line) return { reason: w.reason() };
  const lower = text.toLowerCase();
  // A currency written another way than the facts write it ("USD" for "$", "Rs" for "₹") is the same currency; its
  // amount is still checked against the facts' figures above (cleanSofar).
  const held = (n: string) => {
    if (lower.includes(n.toLowerCase())) return true;
    const iso = currencyOfName(n);
    return iso !== null && mentionsCurrency(text, iso);
  };
  const stray = namesIn(line).find((n) => !held(n));
  if (stray) return { reason: `names "${stray}", which the cited facts do not` };
  return { line };
}

/**
 * What the run has found so far and what it is doing now, from code's record of the run (`facts`, oldest first, one
 * per line: sofarFact). The voice sees the newest SOFAR_MAX_FACTS with ids (f1 oldest) and the sources found so far
 * (never the time: the strip does not count up), and writes a line citing the ids it used; code checks the line against those facts (checkSofar). `line` is
 * the voice's line when it passes, else code's own (plainSofar), so the strip always says something true; `dropped`
 * says why the voice's line was not used.
 */
export async function voiceSofar(
  input: {
    question: string;
    /** The run's steps so far, oldest first, as sofarFact wrote them. */
    facts: string[];
    /** Sources the answer can cite so far. */
    sources: number;
  } & MomentOpts
): Promise<{
  line: string;
  voiced: boolean;
  call: CallResult | null;
  dropped?: VoiceDrop;
}> {
  const plain = plainSofar({
    searches: input.facts.filter((f) => f.startsWith("search:")).length,
    reads: input.facts.filter((f) => f.startsWith("read:")).length,
  });
  // No time among the facts: the line says what Moe has found and is doing, never how long it has taken.
  const listed = [...input.facts.slice(-(sofarMaxFacts() - 1)), `sources found: ${input.sources}`];
  const facts = new Map(listed.map((f, i) => [`f${i + 1}`, f]));
  const factChars = sofarFactChars();
  const material =
    `QUESTION\n${input.question.slice(0, sofarQuestionChars())}\n\nTHE FACTS (one per line, by id; newest last)\n` +
    [...facts].map(([id, f]) => `${id} ${clip(f, factChars)}`).join("\n");
  const r = await ask("sofar", material, { maxTokens: sofarMaxTokens(), json: true, ...input });
  if (!r) return { line: plain, voiced: false, call: null, ...noReply("sofar") };
  const checked = checkSofar(r.message.content, facts);
  if ("line" in checked) return { line: checked.line, voiced: true, call: r };
  return {
    line: plain,
    voiced: false,
    call: r,
    dropped: drop("sofar", checked.reason, r.message.content),
  };
}

/* ───────────────────────── answer ───────────────────────── */

const ID = "[SFCI]\\d+(?:\\.\\d+)?";
/** A citation tag as answerToSegments reads it: "[S3.1]", "[S3.1, S7.2]", "[C1; F2.1]". */
const MARKER = new RegExp(`\\[(\\s*${ID}(?:\\s*[,;]\\s*${ID})*\\s*)\\]`, "g");

/**
 * Every form a citation tag takes (cite.ts cleanCitations) written as the bracket form the chat reads: "【S3】" and
 * "(S3.1, S4)" become "[S3]" and "[S3.1, S4]", a range "[S11–S13]" its list "[S11, S12, S13]".
 */
function bracketMarkers(text: string): string {
  return expandRanges(
    text
      .replace(/【([^】]+)】/g, "[$1]")
      .replace(new RegExp(`\\((\\s*${ID}(?:\\s*[,;]\\s*${ID})*\\s*)\\)`, "g"), "[$1]")
  );
}

/** The citation ids of a text, once per mention, in every form the tags take. */
function citationIds(text: string): string[] {
  return [...bracketMarkers(text).matchAll(MARKER)].flatMap((m) =>
    m[1]!.split(/[,;]/).map((x) => x.trim())
  );
}

function stripMarkers(text: string): string {
  return bracketMarkers(text).replace(MARKER, " ");
}

/** Words of a text: runs with a letter or digit (table pipes, rules and bullets are not words); tags left out. */
function wordCount(text: string): number {
  return stripMarkers(text)
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

const sameList = (a: string[], b: string[]) => {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((v, i) => v === y[i]);
};

/**
 * Code's check that a re-flow changed the layout only: the same citation ids and the same figures (each as often as
 * before, any order), and a word count within 10% of the original's.
 */
export function sameFacts(before: string, after: string): boolean {
  if (!sameList(citationIds(before), citationIds(after))) return false;
  if (!sameList(figuresIn(before), figuresIn(after))) return false;
  const a = wordCount(before);
  const b = wordCount(after);
  return Math.abs(b - a) <= Math.max(1, 0.1 * a);
}

const HEADING = /^\s{0,3}#{1,6}\s/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s+\S/;
const FENCE = /^\s*(```|~~~)/;
/** A table's separator row: "|---|:--:|". */
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/** Pipes outside inline code and not escaped. */
const pipeCount = (line: string) =>
  (
    line
      .replace(/`[^`]*`/g, "")
      .replace(/\\\|/g, "")
      .match(/\|/g) ?? []
  ).length;
/** A line that is, or tries to be, a table row: two pipes or more. */
const rowLike = (line: string) => pipeCount(line) >= 2;
const cellsOf = (line: string) =>
  line.trim().replace(/^\|/, "").replace(/\|$/, "").replace(/\\\|/g, "").split("|").length;

/** A block of table rows that renders as a table: a header, its separator, and rows with as many cells. */
function wellFormedTable(rows: string[]): boolean {
  if (rows.length < 2 || !TABLE_RULE.test(rows[1]!)) return false;
  const n = cellsOf(rows[0]!);
  return rows.every((r) => cellsOf(r) === n);
}

/** Inline code and web addresses, which may hold anything. */
const LITERAL = /`[^`]*`|\S*(?:https?:\/\/|www\.)\S*/g;

/** A paragraph longer than this, with no break, reads as a wall of text. */
const LONG_PARAGRAPH = 900;
const longParagraphChars = defineNumber("setting:voice.long_paragraph_chars", LONG_PARAGRAPH);

/**
 * True when Moe's markdown will not read well as it stands, so the voice re-flows it (code, no model):
 *   - table rows with raw pipes outside a well-formed table;
 *   - unbalanced ** or backticks (or code fences);
 *   - a heading, list or table with no blank line before it;
 *   - a run-on like "sales.China's" (a lowercase letter, a full stop, a capital, no space);
 *   - a paragraph over ~900 characters with no break.
 * Anything else: no call.
 */
export function needsReflow(markdown: string): boolean {
  const longChars = longParagraphChars();
  const all = markdown.replace(/\r\n?/g, "\n").split("\n");
  if (all.filter((l) => FENCE.test(l)).length % 2) return true;
  // Code blocks are left as they are: their lines stand in as plain, non-blank text.
  let inFence = false;
  const lines = all.map((l) => {
    if (FENCE.test(l)) {
      inFence = !inFence;
      return "\u0000";
    }
    return inFence ? "\u0000" : l;
  });
  const blank = (l: string | undefined) => l === undefined || !l.trim();

  // Tables: every run of row-like lines must be a well-formed table.
  for (let i = 0; i < lines.length; ) {
    if (!rowLike(lines[i]!)) {
      i++;
      continue;
    }
    const rows: string[] = [];
    while (i < lines.length && rowLike(lines[i]!)) rows.push(lines[i++]!);
    if (!wellFormedTable(rows)) return true;
  }

  // A heading, list or table right under a line of another kind.
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i]!;
    const prev = lines[i - 1];
    if (blank(l) || blank(prev) || l === "\u0000") continue;
    if (HEADING.test(l)) return true;
    if (LIST_ITEM.test(l) && !LIST_ITEM.test(prev!) && !/^\s+\S/.test(prev!)) return true;
    if (rowLike(l) && !rowLike(prev!)) return true;
  }

  // Paragraphs: bold and code marks in pairs, no run-on sentences, no wall of text.
  const blocks: string[][] = [[]];
  for (const l of lines) {
    if (blank(l)) blocks.push([]);
    else if (l !== "\u0000") blocks[blocks.length - 1]!.push(l);
  }
  for (const block of blocks) {
    if (!block.length) continue;
    const text = block.join("\n");
    if ((text.match(/\*\*/g) ?? []).length % 2) return true;
    if ((text.match(/`/g) ?? []).length % 2) return true;
    if (/[a-z]\.[A-Z]/.test(text.replace(LITERAL, " "))) return true;
    // A paragraph runs until a heading, a list item or a table row; a list item is measured on its own.
    const long = (ls: string[]) => stripMarkers(ls.join(" ")).length > longChars;
    let run: string[] = [];
    for (const l of block) {
      if (HEADING.test(l) || rowLike(l) || LIST_ITEM.test(l)) {
        if (long(run) || (LIST_ITEM.test(l) && long([l]))) return true;
        run = [];
      } else run.push(l);
    }
    if (long(run)) return true;
  }
  return false;
}

/** The model's markdown without a fence wrapped round all of it. */
function unwrap(text: string | null | undefined): string {
  const t = (text ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const m = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/.exec(t);
  return (m ? m[1]! : t).trim();
}

/** The re-flow call's room: min(cap, characters / chars-per-token + room); its temperature in hundredths. */
const answerMaxTokens = defineNumber("setting:voice.answer_max_tokens", 8_000);
const answerCharsPerToken = defineNumber("setting:voice.answer_chars_per_token", 3);
const answerTokenRoom = defineNumber("setting:voice.answer_token_room", 400);
const answerTemperaturePct = defineNumber("setting:voice.answer_temperature_pct", 0);

/**
 * Moe's answer re-flowed for reading, or null when it stands as written: it needs no re-flow (no call is made), the
 * call failed or was too slow, the reply changed nothing, or code did not find the same facts in it. Citation tags in
 * the reply are written in the bracket form the chat reads.
 */
export async function voiceAnswer(
  input: { markdown: string } & MomentOpts
): Promise<{ text: string | null; call: CallResult | null; reason?: string; dropped?: VoiceDrop }> {
  const before = input.markdown.trim();
  if (!before || !needsReflow(before)) return { text: null, call: null, reason: "not needed" };
  const r = await ask("answer", before, {
    // The same text back, with room for the table and list marks it adds.
    maxTokens: Math.min(
      answerMaxTokens(),
      Math.ceil(before.length / answerCharsPerToken()) + answerTokenRoom()
    ),
    temperature: answerTemperaturePct() / 100,
    ...input,
  });
  if (!r) {
    const off = noReply("answer");
    return {
      text: null,
      call: null,
      reason: off.dropped ? "no reply in time" : "voice off",
      ...off,
    };
  }
  const after = bracketMarkers(unwrap(r.message.content));
  const reason = !after
    ? "empty"
    : after === before
      ? "unchanged"
      : !sameFacts(before, after)
        ? "not the same citations, figures and length"
        : null;
  if (reason)
    return { text: null, call: r, reason, dropped: drop("answer", reason, r.message.content) };
  return { text: after, call: r };
}

/* ───────────────────────── outcome ───────────────────────── */

type OutcomeKind = "file made" | "file failed" | "edit declined" | "filing refused";

/** What code knows about how a file or a filing turned out. */
export type OutcomeFacts = {
  kind: OutcomeKind;
  /** What it is: "Excel workbook", "slides", "Word file", "the answer". */
  what: string;
  /** Counts as code has them: "slides made" → 12. */
  counts?: Record<string, number>;
  /** What the analyst was charged, in cents; null when nothing was charged. */
  cents?: number | null;
  /** The file was made but its cost could not be recorded: never say "nothing charged". */
  chargeUnknown?: boolean;
  /** The checks still unresolved, in code's words ("Revenue FY25 (sheet P&L, C12) couldn't be traced"). */
  unresolved?: string[];
  /** Code's own line: the fallback, and what the voice re-words. */
  line: string;
};

/** Claims of a clean result, never made while a check is unresolved. */
const CLAIMS_CLEAN =
  /\b(nothing (?:left )?to fix|no (?:problems|issues)|all (?:figures|totals|checks)|every (?:figure|total|check))\b/i;

/** The material's own headings and labels, echoed back by a model that copied its input instead of writing a line. */
const ECHOED_LABEL = {
  asLabel: /\b(?:outcome|code'?s line|kind|charged|what|counts|unresolved)\s*:|^outcome\b/i,
  asHeading: /\b(?:CODE'S LINE|KIND|CHARGED|UNRESOLVED|COUNTS)\b/,
};

/** Charge talk: a charge, a bill or a free ride said in a line. */
const CHARGE_TALK = /\bcharg(?:e|es|ed)\b|\bbilled\b|\bfree of charge\b|\bno fee\b|¢/i;

/** An outcome line as the chat shows it, or null: not cut short, no figure or claim the facts lack. */
function cleanOutcome(
  text: string | null | undefined,
  facts: OutcomeFacts,
  material: string,
  why?: Why
): string | null {
  const t = cleanLine(text, 400, why);
  if (!t) return null;
  if (t.endsWith("…")) return no(why, "too long");
  if (ECHOED_LABEL.asLabel.test(t) || ECHOED_LABEL.asHeading.test(t))
    return no(why, "echoes the material's headings");
  // Money is for a real amount: with nothing charged the line says nothing of charges (never "no charges applied").
  if (!facts.cents && CHARGE_TALK.test(t)) return no(why, "charge talk when nothing was charged");
  if (/\bcode(?:'s)?\b/i.test(t)) return no(why, "mentions code");
  if (!onlyGivenFigures(t, material)) return no(why, "a figure the facts do not hold");
  if (facts.unresolved?.length && CLAIMS_CLEAN.test(t))
    return no(why, "claims a clean result while a check is open");
  // Every count stays: the analyst reads the same numbers the code line gave.
  const said = new Set(figuresIn(t));
  for (const n of Object.values(facts.counts ?? {}))
    if (n > 0 && !said.has(String(n))) return no(why, `drops the count ${n}`);
  return t;
}

/**
 * How a file or a filing turned out, in plain words. `line` is the voice's line, or code's own (`facts.line`) when the
 * call failed, was too slow or wrote something unusable; `voiced` says which.
 */
export async function voiceOutcome(
  input: { facts: OutcomeFacts } & MomentOpts
): Promise<{ line: string; voiced: boolean; call: CallResult | null; dropped?: VoiceDrop }> {
  const f = input.facts;
  const counts = Object.entries(f.counts ?? {})
    .map(([k, v]) => `${k} ${v}`)
    .join("; ");
  const material = [
    `KIND\n${f.kind}`,
    `WHAT\n${f.what}`,
    counts ? `COUNTS\n${counts}` : "",
    `CHARGED\n${f.chargeUnknown ? "not known yet; do not say it was free or that nothing was charged" : f.cents ? `${f.cents}¢` : "nothing"}`,
    f.unresolved?.length
      ? `UNRESOLVED\n${f.unresolved
          .slice(0, 8)
          .map((u) => `- ${clip(u, 200)}`)
          .join("\n")}`
      : "",
    `CODE'S LINE\n${f.line.slice(0, 700)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const r = await ask("outcome", material, { maxTokens: 120, ...input });
  if (!r) return { line: f.line, voiced: false, call: null, ...noReply("outcome") };
  const w = reasonOf();
  const line = cleanOutcome(r.message.content, f, material, w.why);
  return line
    ? { line, voiced: true, call: r }
    : {
        line: f.line,
        voiced: false,
        call: r,
        dropped: drop("outcome", w.reason(), r.message.content),
      };
}

/* ───────────────────────── suggestion chips (workspace, Home) ───────────────────────── */

/**
 * True when the voice can be asked at all: it is on (MOE_VOICE) and its host has a key (or, with VOICE_PROVIDER=groq,
 * Groq does).
 * The suggestion routes show the fixed sets when it cannot.
 */
export function voiceReady(): boolean {
  if (!voiceOn()) return false;
  if (onGroq()) return true;
  return callHosts(modelFor(DEFAULT_TIER, "voice")).some((h) => providerKey(h));
}

/** Added to the second ask of a refresh whose first reply repeated what was shown. */
export const RETRY_NOTE =
  "YOUR LAST CHIPS REPEATED WHAT WAS SHOWN: take other subjects or angles from the material.";

/**
 * Three suggestion chips for the workspace's empty document panel or Home: the same fast voice call as the chat's next
 * questions (fastCall, its host and reasoning off), with the place's own brief (suggestions.ts suggestionsBrief: the
 * suggestions skill only, not the voice's character) and its own room and time limit. On Home, `workspaces` are the
 * labelled workspaces in the context: a chip naming one carries its id (suggestions.ts repairChips).
 *
 * Nothing in `shown` comes back (compared on every entry, not only those the prompt lists). With `retryOnRepeat`, a
 * reply left short because it repeated what was shown is asked once more (RETRY_NOTE, a little warmer), told about
 * the chips already kept too; with
 * `partialOnRepeat`, what is new after that is given even when it is fewer than three (a refresh never gives back the
 * set it replaces). Otherwise `chips` is the chip count (setting:suggestions.chip_count, three) or at least
 * MIN_USABLE_CHIPS of it (two good chips are shown, never a broken one), or empty when the call failed, was too slow or
 * wrote fewer usable ones. `calls` holds every host answer, so the caller can
 * account for each. Throws only when the suggestions skill cannot be read. The time limit and room are the bench's
 * too (setting:suggestions.timeout_ms, setting:suggestions.max_tokens).
 */
export async function voiceChips(
  input: {
    where: SuggestPlace;
    /** The place's material (suggestions.ts workspaceContext / homeContext). */
    context: string;
    /** Labels and messages on screen now or shown before, most important first: none comes back. */
    shown: string[];
    today?: Date;
    retryOnRepeat?: boolean;
    /** The place's workspace names: a chip that is mostly one, or quotes one cut off mid-sentence, is left out. */
    names?: string[];
    partialOnRepeat?: boolean;
    /** Home: the workspaces the context lists by label (W1, …); a chip naming one opens it. */
    workspaces?: WorkspaceLabel[];
  } & MomentOpts
): Promise<{
  chips: SuggestionChip[];
  call: CallResult | null;
  calls: CallResult[];
  repeated: boolean;
  dropped?: VoiceDrop;
}> {
  const system = suggestionsBrief(input.where);
  // The bench's numbers (setting:suggestions.*), read once per set.
  const want = chipCount();
  const maxTokens = suggestionsMaxTokens();
  const avoid = [...input.shown];
  const calls: CallResult[] = [];
  let chips: SuggestionChip[] = [];
  let repeated = false;
  let dropped: VoiceDrop | undefined;
  const tries = input.retryOnRepeat ? 2 : 1;
  for (let attempt = 0; attempt < tries; attempt++) {
    const listed = avoid.slice(0, SHOWN_PROMPT_MAX);
    const r = await fastCall({
      ...(input.tier ? { tier: input.tier } : {}),
      messages: [
        { role: "system", content: system },
        {
          role: "user",
          content:
            `MOMENT: ${input.where}\n\n` +
            `TODAY\n${(input.today ?? new Date()).toISOString().slice(0, 10)}\n\n` +
            `${input.context}\n\n` +
            `SHOWN ALREADY\n${listed.map((q) => `- ${q.slice(0, 200)}`).join("\n") || "(none)"}` +
            // The second ask, after a reply that repeated what was shown (walk H3: the same three subjects again).
            (attempt > 0 ? `\n\n${RETRY_NOTE}` : ""),
        },
      ],
      maxTokens,
      timeoutMs: input.timeoutMs ?? suggestionsTimeoutMs(),
      temperature: attempt > 0 ? 0.9 : 0.7,
      json: true,
      call: input.call,
      signal: input.signal,
    });
    if (!r) {
      dropped = noReply(input.where).dropped;
      break;
    }
    calls.push(r);
    const raw = parseChips(r.message.content);
    const stats = { repeated: 0 };
    const got = repairChips(
      raw,
      avoid,
      stats,
      want - chips.length,
      chips.map((c) => c.kind),
      input.names ?? [],
      input.workspaces ?? null
    );
    chips = [...chips, ...got];
    if (stats.repeated) repeated = true;
    if (chips.length >= want) {
      dropped = undefined;
      break;
    }
    dropped = drop(
      input.where,
      raw.length
        ? `${chips.length} usable chips of ${raw.length} written${stats.repeated ? `, ${stats.repeated} shown already` : ""}`
        : "no chips in the reply",
      r.message.content
    );
    if (!stats.repeated) break;
    // Told again, with the chips kept so far counted as shown too.
    avoid.unshift(...got.flatMap((c) => [c.text, c.fill]));
  }
  // A full set, or at least MIN_USABLE_CHIPS good ones (never more than the count asks for); a refresh that kept
  // repeating gives what is new.
  const ok =
    chips.length >= Math.min(want, MIN_USABLE_CHIPS) ||
    (!!input.partialOnRepeat && repeated && chips.length > 0);
  // A set shown is not a drop; a short one is counted by the route's generation line (its `chips`).
  if (ok) dropped = undefined;
  return {
    chips: ok ? chips : [],
    call: calls.at(-1) ?? null,
    calls,
    repeated,
    ...(dropped ? { dropped } : {}),
  };
}

/** The voice's moments as one object: the chat shell takes it whole, and tests swap single moments. */
export const chatVoice = {
  start: voiceStart,
  round: voiceRound,
  sofar: voiceSofar,
  answer: voiceAnswer,
  outcome: voiceOutcome,
};
export type ChatVoice = typeof chatVoice;
