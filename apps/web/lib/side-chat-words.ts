/**
 * The analyst-facing words for side chats (a chat branched from an answer of another), in one place: one name,
 * "side chat", on every surface (the chat's breadcrumb and divider, History). Tunable wording.
 */

/** What a branched chat is called. */
export const SIDE_CHAT = "Side chat";
/** The line in a side chat's thread where it starts. */
export const SIDE_CHAT_MARKER = "Side chat starts here · the main chat is unchanged";
/** The link on that line back to the chat it was branched from. */
export const BACK_TO_MAIN_CHAT = "Back to main chat →";
/** The breadcrumb's link back to the chat it was branched from. */
export const BACK_TO_MAIN_CHAT_SHORT = "Back to main chat";
/** The breadcrumb's (and History's) action that makes the side chat the main one. */
export const MAKE_MAIN_CHAT = "Make this side chat the main chat";

/** A side chat's title in History: told apart from the main chat it shares its title with. */
export function sideChatTitle(title: string | null | undefined): string {
  const t = title?.trim();
  return t ? `${SIDE_CHAT} · ${t}` : SIDE_CHAT;
}
