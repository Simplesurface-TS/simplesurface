/**
 * The chat's "/": a suggestion list under the message box while the WHOLE message is one `/token`. It never takes
 * focus, so a stray "/" is a visible character and nothing more; anywhere else in a draft a "/" types literally.
 *
 * A command only puts the analyst's words in the box or opens something (shared commands.ts). The two opens that
 * existed before keep their old names: bare `/update` (filing) and `/docx` (the free DOCX copy). `/update` with words
 * after it is an ask: it goes to Moe as a normal turn, with the words.
 */
import { COMMAND_COPY, fillAsk } from "@simplesurface/shared";

/** The typed token when the whole message is `/` and letters, else null ("/usr/bin", "see /update", "/update now"). */
export function slashTokenOf(input: string): string | null {
  return /^\/[A-Za-z_]*$/.test(input) ? input : null;
}

/** `/update some words`: the ask Moe gets, or null when the message is anything else. */
export function updateAsk(text: string): string | null {
  const m = /^\/update\s+(\S[\s\S]*)$/i.exec(text.trim());
  return m ? fillAsk(COMMAND_COPY.update!.ask!, { words: m[1]!.trim() }) : null;
}
