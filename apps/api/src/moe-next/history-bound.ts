/** Earlier turns kept for the model, in characters. Older turns drop first. This is not a summary. */
export const HISTORY_CHAR_BUDGET = 80_000;

/**
 * Keep the newest earlier turns that fit. When the newest turn alone is over the budget, `tooLong` is set and nothing
 * is sent: the chat says this chat is too long instead of a generic overflow.
 */
export function boundHistory<T extends { text: string }>(
  history: readonly T[],
  maxChars = HISTORY_CHAR_BUDGET
): { history: T[]; dropped: number; tooLong: boolean } {
  let used = 0;
  let start = history.length;
  for (let i = history.length - 1; i >= 0; i--) {
    const n = history[i]!.text.length;
    if (used === 0 && n > maxChars) return { history: [], dropped: history.length, tooLong: true };
    if (used > 0 && used + n > maxChars) break;
    used += n;
    start = i;
  }
  const kept = history.slice(start);
  return { history: [...kept], dropped: history.length - kept.length, tooLong: false };
}
