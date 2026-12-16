/**
 * The cards a chat message can carry for /update and /docx. A message holds at most one (`ChatMessage.updateCard`).
 * `key` names the card so a later step (the plan finished, a document was picked) can replace exactly that card.
 */

/** The tool-call name the API saves on the line it writes after an update is applied. */
export const UPDATE_RESULT_TOOL = "moe_update_result";

export type UpdateCardCommand = "update" | "docx";

export type UpdateCard =
  /** Moe is planning the update, or making the DOCX file. */
  | { kind: "working"; key: string; label: string }
  /** Neither an open nor an @-mentioned simple.doc says which document to use: ask. */
  | {
      kind: "choose";
      key: string;
      command: UpdateCardCommand;
      decided: boolean;
      /** Set once picked: the title of the document chosen ("New simpledoc" for a new one). */
      chosenTitle?: string;
    }
  /** A planned update from before Moe edited the simpledoc in place: retired, a saved one shows nothing. */
  | { kind: "proposal"; key: string; proposalId: string }
  /** A one-line note: why nothing happened. */
  | { kind: "note"; key: string; text: string }
  /** The DOCX file was made; the message's `document` is its file card. */
  | { kind: "word_done"; key: string };
