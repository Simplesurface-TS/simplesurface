// The full record of every model call (the Moe bench, Move 2a G1): what a call was sent and what it sent back, taken at
// the one choke point every model call passes, `chat()` in llm.ts (chatJSON, filesChat and the voice's fastCall all go
// through it), so the 30-odd callers are recorded without being touched.
//
// Which record a call belongs to travels with the work, in an AsyncLocalStorage context:
//   - in a chat turn (`attachCalls`, the orchestrator): the call is captured and the turn's own model row (mirrored
//     from the cost trace: run.ts record, plan.ts, the orchestrator's voiceStep) carries it, so the row that already
//     holds the call's cost and tokens holds its prompt and reply too;
//   - in a record outside the turn (`recordCalls`: a file job, a filing, a next-questions or replies request): nobody
//     mirrors these calls, so the capture writes each as its own `model` row, labelled by `callLabel` where the work
//     names what the call is for.
// Off unless a record is on: without a context `chat()` does no capture work at all, and no context is ever made while
// MOE_TRACE is off (`attachCalls` / `recordCalls` return at once for the no-op record), so the storage is not even
// created. Captured text has anything that looks like a key or a bearer token taken out, and is cut to fit the row.
import { AsyncLocalStorage } from "node:async_hooks";
import type {
  TraceCapabilities,
  TracePrompt,
  TraceReply,
  TraceMessage,
  TraceToolCall,
  TraceToolOffer,
} from "@simplesurface/shared";
import { boxHealthFact } from "../file-maker/box-health.js";
import type { TurnRecord } from "./trace.js";

/** A model call's prompt and reply together are cut to fit this many bytes of JSON (one row). */
export const MAX_CALL_BYTES = 200 * 1024;
/** The reply's share: a reply longer than this is cut first (the prompt keeps the rest of the row). */
const MAX_REPLY_BYTES = 96 * 1024;
/** A tool's arguments or result text are each cut to this many characters. */
export const MAX_TOOL_CHARS = 64 * 1024;

type Ctx = {
  rec: TurnRecord;
  /** attach: a turn's mirror sites put the capture on their rows. write: the capture writes the row itself. */
  mode: "attach" | "write";
  /** The label of a row the capture writes (write mode). */
  label: string;
  parentSeq: number | null;
  /** The chat turn the work runs in (attach mode, and any record started inside it): a filing links to it. */
  roundId?: string | null;
};

/** Made on first use, so a process where no record is ever on never creates one. */
let storage: AsyncLocalStorage<Ctx> | null = null;
const als = (): AsyncLocalStorage<Ctx> => (storage ??= new AsyncLocalStorage<Ctx>());

/** The record the current work's model calls go to, if any. */
export function currentCallRecord(): Ctx | undefined {
  const c = storage?.getStore();
  return c?.rec.enabled ? c : undefined;
}

/**
 * The rest of this async flow (a chat turn) captures its model calls for its mirror sites. A no-op for the off
 * record. Uses `enterWith` because the turn handler is one long async body; the context dies with it.
 */
export function attachCalls(rec: TurnRecord, roundId: string): void {
  if (!rec.enabled) return;
  als().enterWith({ rec, mode: "attach", label: "call", parentSeq: null, roundId });
}

/** The chat turn the current work runs in, when its record is on (a record started inside it links to it). */
export function currentRoundId(): string | null {
  return currentCallRecord()?.roundId ?? null;
}

/** Runs `fn` with every model call it makes written to `rec` as a `model` row labelled `label`. */
export function recordCalls<T>(
  rec: TurnRecord,
  label: string,
  fn: () => T,
  parentSeq: number | null = null
): T {
  if (!rec.enabled) return fn();
  return als().run({ rec, mode: "write", label, parentSeq, roundId: currentRoundId() }, fn);
}

/** Names the calls `fn` makes (inside `recordCalls`): their rows carry `label`. Outside a record it only runs `fn`. */
export function callLabel<T>(label: string, fn: () => T): T {
  const c = currentCallRecord();
  if (!c || c.mode !== "write") return fn();
  return als().run({ ...c, label }, fn);
}

// ── What the record keeps of a call ─────────────────────────────────────────────────────────────────────────────

const KEY_PATTERNS: [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, "Bearer [redacted]"],
  // A name that holds a key, a token or a secret, written as a pair: env style (EXA_API_KEY=…, RAZORPAY_KEY_SECRET=…,
  // CLERK_SECRET_KEY=…), JSON ("apiKey": "…"), a query (?api_key=…, client_secret=…, token=…). The name may carry a
  // prefix ending in "_", so there is no word boundary before it (EXA_API_KEY is caught).
  [
    /(?<![A-Za-z0-9])((?:[A-Za-z0-9]+_)*(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|client[_-]?secret|secret(?:[_-]?key)?|key[_-]?secret|password|passwd|authorization))(["']?\s*[:=]\s*["']?)[^\s"',;}&]{6,}/gi,
    "$1$2[redacted]",
  ],
  // A bare `token=` / `key=` (a query or an env pair) only with "=": "key: the market" in prose stays.
  [/(?<![A-Za-z0-9])((?:[A-Za-z0-9]+_)*(?:token|key))(=["']?)[^\s"',;}&]{6,}/gi, "$1$2[redacted]"],
  [/\bsk_(?:live|test)_[A-Za-z0-9]{10,}/g, "[redacted key]"],
  [/\bwhsec_[A-Za-z0-9+/=]{10,}/g, "[redacted key]"],
  [/\b(?:tvly|fc)-[A-Za-z0-9_-]{16,}/g, "[redacted key]"],
  [/\bsk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{16,}/g, "[redacted key]"],
  [/\b(?:fw|gsk|xai|pplx|tgp_v1)_[A-Za-z0-9_-]{16,}/g, "[redacted key]"],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "[redacted key]"],
  [/\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}/g, "[redacted key]"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, "[redacted key]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[redacted key]"],
  [/\brzp_(?:live|test)_[A-Za-z0-9]{10,}/g, "[redacted key]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted token]"],
];

/**
 * Text as the record keeps it: anything that looks like a key, a token or a password taken out. Narrower than the error
 * redaction (trace.ts redactErrorText) on purpose: links and source ids stay, the bench needs them.
 */
export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, to] of KEY_PATTERNS) out = out.replace(re, to);
  return out;
}

/** `text` cut to `max` characters, head and tail kept, with a marker saying how much went. */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.length - max;
  const head = Math.ceil(max * 0.7);
  return `${text.slice(0, head)}\n…[${cut} characters cut]…\n${text.slice(text.length - (max - head))}`;
}

/**
 * A tool's arguments or result as the record keeps them: a string cut to MAX_TOOL_CHARS (with a marker), anything
 * else kept as it is when its JSON fits, else as its cut JSON text. Keys are taken out of the text either way.
 */
export function clipValue(v: unknown, max = MAX_TOOL_CHARS): unknown {
  if (typeof v === "string") return fitString(redactSecrets(v), max, (t) => t);
  let json: string | undefined;
  try {
    json = JSON.stringify(v);
  } catch {
    return "[not serialisable]";
  }
  if (json === undefined) return null;
  const clean = redactSecrets(json);
  if (clean.length <= max) {
    if (clean === json) return v;
    try {
      return JSON.parse(clean) as unknown;
    } catch {
      return clean;
    }
  }
  return fitString(clean, max, (t) => ({ cut: true, json: t }));
}

/**
 * `text` cut (head and tail kept, with a marker) until what is stored, `wrap(text)` as JSON, fits `maxBytes`. Measured
 * after escaping: a string of JSON stored inside JSON has its quotes escaped again, and non-ASCII takes 2-3 bytes, so a
 * count of characters would let it overrun the row's cap and be replaced by a preview.
 */
export function fitString<T>(text: string, maxBytes: number, wrap: (t: string) => T): T {
  let limit = Math.min(text.length, maxBytes);
  let out = wrap(clipText(text, limit));
  for (let i = 0; i < 8; i++) {
    const bytes = Buffer.byteLength(JSON.stringify(out));
    if (bytes <= maxBytes || limit <= 200) break;
    limit = Math.max(200, Math.floor((limit * maxBytes) / bytes) - 64);
    out = wrap(clipText(text, limit));
  }
  return out;
}

type ContentPart = { type: string; text?: string };
type MsgLike = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentPart[] | null;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
};

const toolCallsOf = (m: { tool_calls?: MsgLike["tool_calls"] }): TraceToolCall[] | undefined =>
  m.tool_calls?.length
    ? m.tool_calls.map((t) => ({
        id: t.id,
        name: t.function.name,
        arguments: redactSecrets(t.function.arguments ?? ""),
      }))
    : undefined;

/** A message as kept: its text (pictures counted, never kept; reasoning left out), its tool calls. */
function messageOf(m: MsgLike): TraceMessage {
  const parts = Array.isArray(m.content) ? m.content : null;
  const text: string = parts
    ? parts
        .filter((p) => p.type === "text")
        .map((p) => p.text ?? "")
        .join("\n")
    : typeof m.content === "string"
      ? m.content
      : "";
  const images = parts ? parts.filter((p) => p.type !== "text").length : 0;
  const calls = toolCallsOf(m);
  return {
    role: m.role,
    content: redactSecrets(text),
    ...(images ? { images } : {}),
    ...(calls ? { toolCalls: calls } : {}),
    ...(m.tool_call_id ? { toolCallId: m.tool_call_id } : {}),
  };
}

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v));

/**
 * The longest texts cut (head and tail kept, with a marker) until the row fits: every text is held to one common
 * length, the longest that fits, found by halving. `over` is how many bytes the row is over its cap with the texts as
 * set. Returns the characters cut.
 */
function fitTexts(texts: { get(): string; set(s: string): void }[], over: () => number): number {
  const originals = texts.map((t) => t.get());
  const apply = (limit: number) => texts.forEach((t, i) => t.set(clipText(originals[i]!, limit)));
  let lo = 200;
  let hi = Math.max(lo, ...originals.map((s) => s.length));
  apply(lo);
  if (over() > 0) return originals.reduce((n, s) => n + Math.max(0, s.length - lo), 0);
  while (hi - lo > 64) {
    const mid = Math.floor((lo + hi) / 2);
    apply(mid);
    if (over() > 0) hi = mid;
    else lo = mid;
  }
  apply(lo);
  return originals.reduce((n, s) => n + Math.max(0, s.length - lo), 0);
}

/** A call's prompt and reply cut to fit one row (MAX_CALL_BYTES), the reply first to its own share. */
export function fitCall(prompt: TracePrompt, reply: TraceReply): void {
  if (reply.text && Buffer.byteLength(reply.text) > MAX_REPLY_BYTES) {
    const before = reply.text.length;
    reply.text = clipText(reply.text, Math.floor(MAX_REPLY_BYTES / 2));
    reply.cutChars = before - reply.text.length;
  }
  const over = () => bytes(prompt) + bytes(reply) - MAX_CALL_BYTES;
  if (over() <= 0) return;
  const texts = [
    ...prompt.messages.map((m) => ({
      get: () => m.content,
      set: (s: string) => {
        m.content = s;
      },
    })),
    ...prompt.messages.flatMap((m) =>
      (m.toolCalls ?? []).map((t) => ({
        get: () => t.arguments,
        set: (s: string) => {
          t.arguments = s;
        },
      }))
    ),
    ...(prompt.toolOffers ?? []).map((t) => ({
      get: () => t.description,
      set: (s: string) => {
        t.description = s;
      },
    })),
  ];
  const cut = fitTexts(texts, over);
  if (cut) prompt.cutChars = cut;
}

type ToolSpecLike = {
  function: { name: string; description?: string; parameters?: unknown };
};

/** Parameter enums from a tool's JSON schema (e.g. format: ["pptx","docx"]). */
export function enumsOf(parameters: unknown): Record<string, string[]> | undefined {
  if (!parameters || typeof parameters !== "object" || Array.isArray(parameters)) return undefined;
  const props = (parameters as { properties?: unknown }).properties;
  if (!props || typeof props !== "object" || Array.isArray(props)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [key, raw] of Object.entries(props as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const listed = (raw as { enum?: unknown }).enum;
    if (!Array.isArray(listed)) continue;
    const values = listed.filter((x): x is string => typeof x === "string");
    if (values.length) out[key] = values;
  }
  return Object.keys(out).length ? out : undefined;
}

/** One tool as the record keeps it: name, description, parameter enums. */
export function toolOfferOf(t: ToolSpecLike): TraceToolOffer {
  const enums = enumsOf(t.function.parameters);
  return {
    name: t.function.name,
    description: redactSecrets(t.function.description ?? ""),
    ...(enums ? { enums } : {}),
  };
}

/**
 * Capability facts for this turn: whether Excel can be made here now (the box is up — makerFormats is empty
 * without it), and the file box's health. Kept light: no import of formats.ts (its skill graph).
 */
export function turnCapabilities(): TraceCapabilities {
  const box = boxHealthFact();
  return {
    xlsx: box.available,
    box: {
      kind: box.kind,
      available: box.available,
      checkedAt: box.checkedAt,
      ok: box.ok,
    },
  };
}

/** What the call was asked: the messages, the tools as sent (names, descriptions, enums), capability facts. */
export function promptOf(o: {
  messages: MsgLike[];
  tools?: ToolSpecLike[];
  json?: boolean;
  maxTokens?: number;
  effort?: string;
}): TracePrompt {
  const toolOffers = o.tools?.length ? o.tools.map(toolOfferOf) : undefined;
  return {
    messages: o.messages.map(messageOf),
    ...(toolOffers?.length
      ? {
          tools: toolOffers.map((t) => t.name),
          toolOffers,
          capabilities: turnCapabilities(),
        }
      : {}),
    ...(o.json ? { json: true } : {}),
    ...(o.maxTokens ? { maxTokens: o.maxTokens } : {}),
    ...(o.effort ? { effort: o.effort } : {}),
  };
}

/** What came back: the text, the tool calls, how it finished; the reasoning only counted. */
export function replyOf(r: {
  message: {
    content: string | null;
    tool_calls?: MsgLike["tool_calls"];
    reasoning_content?: string;
  };
  finish: string;
}): TraceReply {
  const calls = toolCallsOf(r.message);
  return {
    text: r.message.content === null ? null : redactSecrets(r.message.content),
    ...(calls ? { toolCalls: calls } : {}),
    finish: r.finish,
    ...(r.message.reasoning_content ? { reasoningChars: r.message.reasoning_content.length } : {}),
  };
}

export type CallCapture = { prompt: TracePrompt; reply: TraceReply };

/** Captures by the call's result object: a mirror site reads its call's capture with `captureOf`. */
const captures = new WeakMap<object, CallCapture>();

/** The capture of a call made while a record was on; undefined for any other call. */
export function captureOf(call: object): CallCapture | undefined {
  return captures.get(call);
}

/** Keeps a finished call's capture: for the mirror site (attach), or as its own row (write, via `write`). */
export function keepCapture(
  ctx: Ctx,
  opts: Parameters<typeof promptOf>[0],
  result: Parameters<typeof replyOf>[0] & object,
  write: (c: CallCapture, ctx: Ctx) => void
): void {
  try {
    const capture = { prompt: promptOf(opts), reply: replyOf(result) };
    fitCall(capture.prompt, capture.reply);
    captures.set(result, capture);
    if (ctx.mode === "write") write(capture, ctx);
  } catch {
    // The record never breaks a call.
  }
}

/** A call that threw, in write mode: its prompt and the error (a turn's failed call has no mirrored row to carry it). */
export function keepFailedCall(
  ctx: Ctx,
  opts: Parameters<typeof promptOf>[0],
  error: string,
  write: (c: CallCapture, ctx: Ctx) => void
): void {
  if (ctx.mode !== "write") return;
  try {
    const capture: CallCapture = {
      prompt: promptOf(opts),
      reply: { text: null, finish: "error", error: redactSecrets(error).slice(0, 500) },
    };
    fitCall(capture.prompt, capture.reply);
    write(capture, ctx);
  } catch {
    // The record never breaks a call.
  }
}
