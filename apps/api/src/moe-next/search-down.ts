import { defineText } from "../moe-content/store.js";

/**
 * The one plain line under an answer when Exa does not answer. Code decides when it shows (not a prompt seed: the
 * model is told separately, and often says nothing); its words are content since H3 (copy:run.SEARCH_DOWN_LINE).
 */
export const SEARCH_DOWN_LINE =
  "Web search is down right now, so this answer doesn't include a fresh search.";
export const searchDownLine = defineText("copy:run.SEARCH_DOWN_LINE", SEARCH_DOWN_LINE);

/** Append the line once when a search could not run. */
export function withSearchDownLine(answer: string, down: boolean): string {
  if (!down) return answer;
  const line = searchDownLine();
  if (answer.includes(line)) return answer;
  const body = answer.trim();
  return body ? `${body}\n\n${line}` : line;
}
