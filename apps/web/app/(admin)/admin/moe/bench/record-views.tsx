"use client";

/**
 * What one recorded row holds beyond its summary, drawn as the spec draws it (Steps board, Model and Tool inspectors):
 * the prompt as collapsible messages with their sizes (the system message open), the reply (its text or its tool
 * calls, an error in red), and a tool call's arguments, result and the check that decided it. Bodies the polled reads
 * left out are read whole the first time they are opened. A body is laid out only once it is open.
 */

import { useState } from "react";
import type {
  TraceCapabilities,
  TraceMessage,
  TracePrompt,
  TraceReply,
  TraceToolOffer,
} from "@simplesurface/shared";

import { Caps, Icon, Pill } from "./bench-ui";
import { useWholeStep, type StepSource } from "./step-bodies";
import { parsedArguments, promptChars, stepDetail, type StepDetail } from "./trace-shapes";

export function pretty(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const PRE =
  "m-0 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-[var(--bench-code-bg)] p-2 font-mono text-xs leading-[18px] text-[var(--bench-ink)]";

export const VALUE_COPY = {
  copyJson: "Copy JSON",
  copied: "Copied",
  empty: "(empty)",
} as const;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A nested object or array: collapsed, its JSON built only once it has been opened. */
function NestedJson({ name, value }: { name: string; value: unknown }) {
  const [open, setOpen] = useState(false);
  const size = Array.isArray(value)
    ? `[${value.length}]`
    : `{${Object.keys(value as object).length}}`;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer text-xs text-[var(--bench-ink-3)]">
        {name} <span className="opacity-70">{size}</span>
      </summary>
      {open ? <pre className={`mt-1 ${PRE}`}>{pretty(value)}</pre> : null}
    </details>
  );
}

/** "Copy JSON": the raw value, as the record holds it. */
function CopyJson({ value }: { value: unknown }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void Promise.resolve(navigator.clipboard?.writeText(pretty(value)))
          .then(() => setDone(true))
          .catch(() => undefined);
      }}
      className="h-6 self-start rounded border border-[var(--bench-line)] bg-white px-2 text-xs text-[var(--bench-ink-2)]"
    >
      {done ? VALUE_COPY.copied : VALUE_COPY.copyJson}
    </button>
  );
}

/**
 * A recorded payload as text: a string as it is (real line breaks), an object as key and value (strings as plain
 * preformatted text, scalars inline, nested objects and arrays collapsed JSON), anything else pretty-printed.
 * Never HTML: model text is shown as text. "Copy JSON" keeps the raw form.
 */
export function ValueView({ value }: { value: unknown }) {
  if (!isPlainObject(value)) return <pre className={PRE}>{pretty(value)}</pre>;
  const keys = Object.keys(value);
  return (
    <div className="flex flex-col gap-1.5" data-testid="value-view">
      {keys.length === 0 ? (
        <span className="text-xs text-[var(--bench-ink-3)]">{VALUE_COPY.empty}</span>
      ) : null}
      {keys.map((k) => {
        const v = value[k];
        if (typeof v === "string")
          return (
            <div key={k}>
              <div className="text-xs text-[var(--bench-ink-3)]">{k}</div>
              <pre className={PRE}>{v}</pre>
            </div>
          );
        if (typeof v === "object" && v !== null) return <NestedJson key={k} name={k} value={v} />;
        return (
          <div key={k} className="text-xs">
            <span className="text-[var(--bench-ink-3)]">{k}</span>{" "}
            <span className="font-mono">{String(v)}</span>
          </div>
        );
      })}
      <CopyJson value={value} />
    </div>
  );
}

/** A disclosure whose body (the value as text) is built only once it has been opened. */
export function Payload({ title, value }: { title: string; value: unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="mt-1" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer text-xs text-[var(--bench-ink-3)]">{title}</summary>
      {open ? (
        <div className="mt-1">
          <ValueView value={value} />
        </div>
      ) : null}
    </details>
  );
}

/** One message of a prompt: a row with its role and size; its text laid out only once it is opened. */
function MessageBlock({
  message,
  index,
  defaultOpen,
}: {
  message: TraceMessage;
  index: number;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const size = message.toolCalls?.length
    ? n(message.toolCalls.length, "tool call", "tool calls")
    : `${message.content.length.toLocaleString()} chars`;
  const extra = [
    message.images ? n(message.images, "picture", "pictures") : null,
    message.toolCallId ? `answers ${message.toolCallId}` : null,
  ].filter(Boolean);
  const preview = message.toolCalls?.length
    ? message.toolCalls.map((c) => c.name).join(" · ")
    : message.content.slice(0, 160);
  return (
    <div
      data-testid={`prompt-message-${index}`}
      className="rounded-md border border-[var(--bench-line)] bg-white"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex h-[30px] w-full min-w-0 items-center gap-1.5 px-2 text-left text-xs"
      >
        <Icon name={open ? "chev" : "chevR"} size={12} />
        <b className="font-semibold">{message.role}</b>
        <span className="whitespace-nowrap text-[var(--bench-ink-3)]">{size}</span>
        {extra.length ? (
          <span className="whitespace-nowrap text-[var(--bench-ink-3)]">{extra.join(" · ")}</span>
        ) : null}
        {!open ? (
          <span className="min-w-0 flex-1 truncate text-[var(--bench-ink-2)]">{preview}</span>
        ) : null}
      </button>
      {open ? (
        <pre className={`mx-2 mb-2 ${PRE}`}>
          {message.content}
          {message.toolCalls?.length
            ? (message.content ? "\n\n" : "") +
              message.toolCalls
                .map((c) => `${c.name}(${pretty(parsedArguments(c.arguments))})`)
                .join("\n")
            : ""}
        </pre>
      ) : null}
    </div>
  );
}

export function PromptMessages({ prompt }: { prompt: TracePrompt }) {
  const facts = [
    `prompt.messages[${prompt.messages.length}]`,
    `${promptChars(prompt).toLocaleString()} chars`,
    prompt.maxTokens ? `maxTokens ${prompt.maxTokens}` : null,
    prompt.json ? "JSON" : null,
    prompt.effort ? `effort ${prompt.effort}` : null,
  ].filter(Boolean);
  const toolNames =
    prompt.toolOffers?.map((t) => t.name) ?? (prompt.tools?.length ? prompt.tools : null);
  return (
    <div data-testid="step-prompt" className="flex flex-col gap-1.5">
      <div className="text-xs text-[var(--bench-ink-3)]">
        {facts.join(" · ")}
        {prompt.cutChars ? (
          <span className="text-[var(--bench-amber-ink)]">{` · truncated · cut ${prompt.cutChars.toLocaleString()}`}</span>
        ) : null}
      </div>
      {toolNames?.length ? (
        <div className="text-xs text-[var(--bench-ink-3)]">{`tools: ${toolNames.join(", ")}`}</div>
      ) : null}
      {prompt.messages.map((m, i) => (
        <MessageBlock key={i} message={m} index={i} defaultOpen={m.role === "system" && i === 0} />
      ))}
    </div>
  );
}

/** One offered tool as recorded: description and parameter enums (read-only). */
function ToolOfferBlock({ offer }: { offer: TraceToolOffer }) {
  const [open, setOpen] = useState(false);
  const enumLine = offer.enums
    ? Object.entries(offer.enums)
        .map(([k, vals]) => `${k}: ${vals.join(", ")}`)
        .join(" · ")
    : null;
  return (
    <div data-testid="tool-offer" className="rounded-md border border-[var(--bench-line)] bg-white">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex h-[30px] w-full min-w-0 items-center gap-1.5 px-2 text-left text-xs"
      >
        <Icon name={open ? "chev" : "chevR"} size={12} />
        <b className="font-mono font-semibold">{offer.name}</b>
        {enumLine ? (
          <span className="min-w-0 flex-1 truncate text-[var(--bench-ink-3)]">{enumLine}</span>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[var(--bench-ink-2)]">
            {offer.description.slice(0, 120)}
          </span>
        )}
      </button>
      {open ? (
        <div className="mx-2 mb-2 flex flex-col gap-1.5">
          {enumLine ? (
            <div className="font-mono text-xs text-[var(--bench-ink-3)]">{enumLine}</div>
          ) : null}
          <pre className={PRE}>{offer.description}</pre>
        </div>
      ) : null}
    </div>
  );
}

/** Capability facts recorded with the turn's tools (xlsx, file box). */
export function CapabilitiesBlock({ capabilities }: { capabilities: TraceCapabilities }) {
  const { box } = capabilities;
  const check =
    box.checkedAt != null
      ? `checked ${box.checkedAt}${box.ok === true ? " · up" : box.ok === false ? " · down" : ""}`
      : box.kind === "cloud-run"
        ? "not checked yet"
        : null;
  return (
    <div
      data-testid="capabilities-this-turn"
      className="rounded-md border border-[var(--bench-line)] bg-[var(--bench-code-bg)] px-2.5 py-2 text-xs"
    >
      <div className="mb-1 font-semibold text-[var(--bench-ink-3)]">Capabilities this turn</div>
      <dl className="m-0 grid grid-cols-[72px_1fr] gap-x-2 gap-y-1">
        <dt className="text-[var(--bench-ink-3)]">xlsx</dt>
        <dd className="m-0 font-mono">{capabilities.xlsx ? "true" : "false"}</dd>
        <dt className="text-[var(--bench-ink-3)]">box</dt>
        <dd className="m-0 font-mono">
          {box.kind}
          {box.available ? " · available" : " · unavailable"}
          {check ? ` · ${check}` : ""}
        </dd>
      </dl>
    </div>
  );
}

/** Tools as offered this turn: each description and options, plus capability facts. Read-only. */
export function ToolOffersView({ prompt }: { prompt: TracePrompt }) {
  const offers = prompt.toolOffers;
  if (!offers?.length && !prompt.capabilities) return null;
  return (
    <div data-testid="tool-offers" className="flex flex-col gap-1.5">
      {prompt.capabilities ? <CapabilitiesBlock capabilities={prompt.capabilities} /> : null}
      {offers?.map((o) => (
        <ToolOfferBlock key={o.name} offer={o} />
      ))}
    </div>
  );
}

export function ReplyView({ reply }: { reply: TraceReply }) {
  const facts = [
    reply.finish ? `finish ${reply.finish}` : null,
    reply.reasoningChars
      ? `reasoning ${reply.reasoningChars.toLocaleString()} chars (not kept)`
      : null,
    reply.cutChars ? `cut ${reply.cutChars.toLocaleString()}` : null,
  ].filter(Boolean);
  return (
    <div data-testid="step-reply" className="flex flex-col gap-1.5">
      <span className="font-mono text-xs text-[var(--bench-ink-3)]">{facts.join(" · ")}</span>
      {reply.error ? (
        <div className="rounded-md border border-[var(--bench-red-line)] bg-[var(--bench-red-bg)] px-2.5 py-2 text-xs text-[var(--bench-red-ink)]">
          {reply.error}
        </div>
      ) : null}
      {reply.text !== null && reply.text !== "" ? (
        <pre className={PRE}>{reply.text}</pre>
      ) : (
        <div className="rounded-md border border-[var(--bench-line)] px-2.5 py-2 text-xs text-[var(--bench-ink-3)]">
          {reply.toolCalls?.length
            ? "reply.text is null: this call answered with tool calls."
            : "No text came back."}
        </div>
      )}
      {reply.toolCalls?.map((c, i) => (
        <div
          key={`${c.id}-${i}`}
          className="rounded-md border border-[var(--bench-line)] px-2.5 py-2"
        >
          <div className="text-xs font-semibold">{`reply.toolCalls[${i}] · ${c.name}`}</div>
          <pre className={`mt-1 ${PRE}`}>{pretty(parsedArguments(c.arguments))}</pre>
        </div>
      ))}
    </div>
  );
}

/** The check that decided a step; anything but a pass in red. */
export function DecisionLine({ decision }: { decision: NonNullable<StepDetail["decision"]> }) {
  const pass = decision.verdict === "pass";
  return (
    <div
      data-testid="step-decision"
      className="flex flex-wrap items-center gap-1.5 font-mono text-xs"
    >
      <span>{decision.guard}</span>
      <Pill tone={pass ? "ran" : "failed"}>{decision.verdict}</Pill>
      {decision.matched ? <span>{`matched "${decision.matched}"`}</span> : null}
      {decision.why ? (
        <span className="font-sans text-[var(--bench-ink-2)]">{decision.why}</span>
      ) : null}
    </div>
  );
}

/** What a row holds beyond its summary: prompt and reply side by side; a tool's args, result and decision. */
export function DetailPanels({ detail }: { detail: StepDetail }) {
  return (
    <div className="flex flex-col gap-3">
      {detail.prompt || detail.reply ? (
        <div className="grid gap-3.5 md:grid-cols-2">
          {detail.prompt ? (
            <div className="flex min-w-0 flex-col gap-1.5">
              <Caps>Prompt</Caps>
              <PromptMessages prompt={detail.prompt} />
            </div>
          ) : null}
          {detail.reply ? (
            <div className="flex min-w-0 flex-col gap-1.5">
              <Caps>Reply</Caps>
              <ReplyView reply={detail.reply} />
            </div>
          ) : null}
        </div>
      ) : null}
      {detail.toolArgs !== null || detail.toolResult !== null || detail.decision ? (
        <div className="grid gap-3.5 md:grid-cols-3">
          {detail.toolArgs !== null ? (
            <div className="min-w-0">
              <Caps>toolArgs (as the model sent them)</Caps>
              <pre data-testid="step-tool-args" className={`mt-1 ${PRE}`}>
                {pretty(detail.toolArgs)}
              </pre>
            </div>
          ) : null}
          {detail.toolResult !== null ? (
            <div className="min-w-0">
              <Caps>toolResult</Caps>
              <pre className={`mt-1 ${PRE}`}>{pretty(detail.toolResult)}</pre>
            </div>
          ) : null}
          {detail.decision ? (
            <div className="min-w-0">
              <Caps>decision</Caps>
              <div className="mt-1">
                <DecisionLine decision={detail.decision} />
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const kb = (bytes: number) => (bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`);

/**
 * The bodies a polled row left out (its prompt, reply, tool result), read whole the first time it is opened and kept
 * for the visit.
 */
export function FullRecord({
  source,
  seq,
  bodies,
  defaultOpen = false,
}: {
  source: StepSource | null;
  seq: number | null;
  bodies: { prompt?: number; reply?: number; toolResult?: number };
  /** Open (and read) at once: the row was opened to see it. */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const whole = useWholeStep(source, seq, open);
  const sizes = [
    bodies.prompt ? `prompt ${kb(bodies.prompt)}` : null,
    bodies.reply ? `reply ${kb(bodies.reply)}` : null,
    bodies.toolResult ? `tool result ${kb(bodies.toolResult)}` : null,
  ].filter(Boolean);
  const detail = whole.step ? stepDetail(whole.step) : null;
  return (
    <details
      className="mt-1"
      data-testid="step-full-record"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer text-xs text-[var(--bench-ink-3)]">{`Full record (${sizes.join(" · ")})`}</summary>
      {!open ? null : whole.error ? (
        <p role="alert" className="mt-1 text-xs text-[var(--bench-red-ink)]">
          {whole.error}
        </p>
      ) : detail ? (
        <div className="mt-2">
          <DetailPanels detail={detail} />
        </div>
      ) : (
        <p className="mt-1 text-xs text-[var(--bench-ink-3)]">Reading the row…</p>
      )}
    </details>
  );
}
