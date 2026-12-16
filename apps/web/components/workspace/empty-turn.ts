import type { ChatMessage } from "./moe-prompt";

/**
 * An assistant turn with nothing in it: no words, no card, no line, no file. It would paint only Moe's name above
 * blank space (seen after a reload, wave 1 point 67), so the chat leaves it out. A turn still streaming is never empty
 * (its working strip and "Thinking" live in it), and neither is a filing that has started ("Adding to the report…").
 */
export function isEmptyAssistantTurn(msg: ChatMessage, streaming: boolean): boolean {
  if (msg.role !== "assistant" || streaming) return false;
  return !(
    msg.content.trim() ||
    hasAnswerSegments(msg) ||
    msg.isError ||
    msg.toolCalls?.length ||
    msg.sources?.length ||
    msg.document ||
    msg.updateCard ||
    msg.isUpdateOutcome ||
    (msg.filing && msg.filing.kind !== "pending") ||
    msg.answerNext ||
    msg.answerReplies ||
    msg.work ||
    msg.fileOfferIds?.length ||
    msg.offerPointerIds?.length ||
    msg.fileJobId ||
    msg.canvasBlockIds?.length ||
    msg.cancelled ||
    msg.incompleteStream
  );
}

/** True when a saved answer's segments hold words or a citation: a text segment of only blanks is not an answer. */
function hasAnswerSegments(msg: ChatMessage): boolean {
  return (msg.segments ?? []).some((s) =>
    s.type === "text" ? typeof s.text === "string" && s.text.trim().length > 0 : true
  );
}

/**
 * A run that has ended with no answer text and nothing else to show: it ran (it has its working strip), but no words, no
 * card, no file, no filing, and the analyst did not stop it. The chat must not paint an empty answer box for it; it shows the error line in its place
 * (item 2: "no empty message box ever"). A turn still streaming never counts.
 */
export function endedWithoutAnswer(msg: ChatMessage, streaming: boolean): boolean {
  if (msg.role !== "assistant" || streaming || msg.isError) return false;
  if (msg.content.trim() || hasAnswerSegments(msg)) return false;
  // Only a run that actually ran: it has its working strip (or its sources). A turn with nothing at all in it
  // is left out of the chat, never given an error line (see isEmptyAssistantTurn).
  if (!(msg.work || msg.sources?.length)) return false;
  return !(
    msg.toolCalls?.length ||
    msg.document ||
    msg.updateCard ||
    msg.isUpdateOutcome ||
    msg.filing ||
    msg.answerNext ||
    msg.answerReplies ||
    msg.fileOfferIds?.length ||
    msg.offerPointerIds?.length ||
    msg.fileJobId ||
    msg.canvasBlockIds?.length ||
    msg.cancelled ||
    msg.incompleteStream
  );
}
