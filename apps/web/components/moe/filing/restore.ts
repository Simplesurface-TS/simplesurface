/**
 * Filings after a reload. A filing is stored on the thread as a `moe_file` tool call whose output is the Filing
 * (on its own assistant message, like a proposal, or on the answer's own row). The chat rebuilds the filed line
 * from it, and folds a filing-only message under the answer it was for (`forMessageId`: "Add to simpledoc", "Use as the
 * report's parts", Moe asked in the chat), else under the answer before it, so the line sits where it did live.
 */
import { filingSchema, type Filing } from "@simplesurface/shared";
import { FILING_TOOL, type FilingState } from "./types";
import { mergeIntoTurn } from "./turn";

type ToolCallLike = { name: string; output?: unknown };

/** The stored filing on a message's tool calls, or null. Accepts the Filing itself or `{ filing }`. */
export function filingFromToolCalls(
  toolCalls: ReadonlyArray<ToolCallLike> | undefined
): Filing | null {
  if (!toolCalls) return null;
  for (const tc of toolCalls) {
    if (tc.name !== FILING_TOOL || tc.output == null) continue;
    const raw = tc.output as { filing?: unknown };
    const candidate = raw.filing !== undefined ? raw.filing : tc.output;
    const parsed = filingSchema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  return null;
}

export function restoredFilingState(filing: Filing): FilingState {
  return {
    kind: "filed",
    key: `f-${filing.id}`,
    filing,
    // "Try again" asks for the same answer again.
    ...(filing.forMessageId ? { forceMessageId: filing.forMessageId } : {}),
  };
}

type FoldableMessage = {
  role: "user" | "assistant";
  messageId?: string;
  content: string;
  segments?: ReadonlyArray<unknown>;
  filing?: FilingState;
  isError?: boolean;
  /** The done line (a turn's run summary). */
  work?: unknown;
};

function isOnlyFiling(m: FoldableMessage): boolean {
  return (
    m.role === "assistant" && Boolean(m.filing) && !m.content.trim() && !(m.segments?.length ?? 0)
  );
}

/** A turn's done line with nothing of its own beside it: a turn that ended without an answer. */
function isOnlyDoneLine(m: FoldableMessage): boolean {
  return (
    m.role === "assistant" &&
    Boolean(m.work) &&
    !m.filing &&
    !m.isError &&
    !m.content.trim() &&
    !(m.segments?.length ?? 0)
  );
}

/**
 * A message that is only a stored filing (no text of its own) joins the answer it names (its filing joins the ones
 * that answer had: one turn, one line), before or after it: content Moe put in the report during a turn is stored before that turn's
 * answer. Else it joins the assistant answer right before it, when that answer has no filing yet; or, when it follows
 * the analyst's message (Moe's change to a simplesheet names no answer), the turn's answer right after it. Anything
 * else stays where it is. `raws` runs alongside `messages` (the saved rows they were made from) and loses the same entries, so the
 * two stay lined up.
 */
export function foldFilingPairs<M extends FoldableMessage, R>(
  messages: M[],
  raws: R[]
): { messages: M[]; raws: R[] } {
  const outM: M[] = [];
  const outR: R[] = [];
  const ids = new Set(messages.map((m) => m.messageId).filter(Boolean));
  /** Filings that name an answer further down, by its id. */
  const ahead = new Map<string, FilingState>();
  /**
   * Filings stored during a turn, before its answer, that name no answer: they join the turn's answer, next. Kept as
   * the first such message (and its row) so that, should no answer come, it stays where it was.
   */
  let carry: { m: M; raw: R } | undefined;
  const flush = () => {
    if (!carry) return;
    outM.push(carry.m);
    outR.push(carry.raw);
    carry = undefined;
  };
  messages.forEach((given, i) => {
    let m = given;
    if (carry && m.role === "user") flush();
    if (carry && m.role === "assistant" && !isOnlyFiling(m)) {
      const c = carry.m.filing!;
      m = { ...m, filing: m.filing ? mergeIntoTurn(c, m.filing) : c };
      carry = undefined;
    }
    const named =
      isOnlyFiling(m) && m.filing?.kind === "filed" ? m.filing.filing.forMessageId : undefined;
    const at = named ? outM.findIndex((x) => x.role === "assistant" && x.messageId === named) : -1;
    if (at >= 0) {
      outM[at] = { ...outM[at]!, filing: mergeIntoTurn(outM[at]!.filing, m.filing!) };
      return;
    }
    if (named && ids.has(named) && m.filing) {
      ahead.set(named, mergeIntoTurn(ahead.get(named), m.filing));
      return;
    }
    const held = m.messageId ? ahead.get(m.messageId) : undefined;
    if (held && m.role === "assistant") {
      outM.push({ ...m, filing: m.filing ? mergeIntoTurn(held, m.filing) : held });
      outR.push(raws[i] as R);
      return;
    }
    const prev = outM[outM.length - 1];
    // H7: a turn stopped before its answer saves its filing and then its done line, with nothing to name: the filing
    // goes under that done line, one turn under one header, as it showed live.
    if (isOnlyDoneLine(m) && prev && isOnlyFiling(prev)) {
      outM[outM.length - 1] = { ...m, filing: prev.filing };
      outR[outR.length - 1] = raws[i] as R;
      return;
    }
    if (isOnlyFiling(m) && prev && prev.role === "assistant" && !prev.filing && !prev.isError) {
      outM[outM.length - 1] = { ...prev, filing: m.filing };
      return;
    }
    // A filing Moe made during a turn that names no answer (a change to a simplesheet), stored after the analyst's
    // message and before the turn's answer: it goes under that answer, as it showed live, not in a bubble of its own.
    const next = messages[i + 1];
    if (
      isOnlyFiling(m) &&
      !named &&
      (!prev || prev.role === "user") &&
      next?.role === "assistant" &&
      !next.isError
    ) {
      carry = carry
        ? { ...carry, m: { ...carry.m, filing: mergeIntoTurn(carry.m.filing, m.filing!) } }
        : { m, raw: raws[i] as R };
      return;
    }
    outM.push(m);
    outR.push(raws[i] as R);
  });
  flush();
  return { messages: outM, raws: outR };
}

export function foldFilingMessages<M extends FoldableMessage>(messages: M[]): M[] {
  return foldFilingPairs(messages, messages).messages;
}
