/**
 * One name for the button that starts a file, the offer's lines and the briefing's kind words (audit registry findings
 * 2, 3 and 4; D1, D7).
 *
 * - `copy:files.BUTTON_NAME` is the one key for the action's name: one entry per kind of card, each as the card labels
 *   its button ("Make slides", "Change slides", ...). The briefing, the answer check's facts and make_file's result
 *   name each card's own button (edit walk, 4 Nov: "Make slides" was said for a change card).
 * - `prompt:briefing.KIND_WORDS` is the one list of the briefing's words for a file kind. The two maps disagree today
 *   (a pptx is "Slides" for a file job or offer, "PowerPoint" for a workspace file); both are kept, by entry.
 */
import { at, type QwKey, type QwSlot } from "./meta.js";

const API = "apps/api/src";
const BRIEFING = `${API}/moe-next/briefing.ts`;
const MAKE_FILE = `${API}/document-agents/make-file.ts`;

export const SLOTS: readonly QwSlot[] = [
  {
    node: "tool.make_file",
    id: "copy:button-name",
    kind: "copy",
    label: "The name of the button that starts a file",
    path: BRIEFING,
    anchor: "copy:files.BUTTON_NAME",
  },
  {
    node: "turn.brief",
    id: "copy:button-name",
    kind: "copy",
    label: "The name of the button that starts a file",
    path: BRIEFING,
    anchor: "copy:files.BUTTON_NAME",
  },
  {
    node: "turn.brief",
    id: "prompt:kind-words",
    kind: "prompt",
    label: "The briefing's word for each kind of file",
    path: BRIEFING,
    anchor: "prompt:briefing.KIND_WORDS",
  },
  {
    node: "turn.brief",
    id: "prompt:offer-line",
    kind: "prompt",
    label: "One open offer in the briefing",
    path: BRIEFING,
    anchor: "prompt:briefing.OFFER_LINE",
  },
  {
    node: "tool.make_file",
    id: "prompt:offer-line",
    kind: "prompt",
    label: "What Moe hears when an offer is shown",
    path: MAKE_FILE,
    anchor: "prompt:make-file.OFFER_LINE",
  },
  {
    node: "tool.make_file",
    id: "prompt:no-offer",
    kind: "prompt",
    label: "What Moe hears when no offer can be made",
    path: MAKE_FILE,
    anchor: "prompt:make-file.NO_OFFER",
  },
  {
    node: "tool.make_file",
    id: "prompt:no-box",
    kind: "prompt",
    label: "What the analyst hears when a format can't be made here",
    path: `${API}/file-maker/formats.ts`,
    anchor: "prompt:make-file.NO_BOX",
  },
];

export const KEYS: readonly QwKey[] = [
  at("tool.make_file", "copy:button-name").copyTable(
    "files.BUTTON_NAME",
    "The button that starts a file, by the kind of card",
    {
      maxChars: 60,
      also: [{ node: "turn.brief", slot: "copy:button-name" }],
    }
  ),
  at("turn.brief", "prompt:kind-words").promptTable(
    "briefing.KIND_WORDS",
    "The briefing's word for each kind of file (jobs and offers; workspace files)"
  ),
  at("turn.brief", "prompt:kind-words").prompt(
    "briefing.SIMPLESHEET_KIND",
    "The briefing's word for a spreadsheet job that built a simplesheet",
    { maxChars: 40 }
  ),
  at("turn.brief", "prompt:offer-line").prompt(
    "briefing.OFFER_LINE",
    "One open offer in the briefing",
    { placeholders: ["kind", "title"] }
  ),
  at("tool.make_file", "prompt:offer-line").promptTable(
    "make-file.OFFER_LINE",
    "What Moe hears when an offer is shown",
    {
      entries: {
        what_report_pptx: [],
        what_report_docx: [],
        what_chat_pptx: [],
        what_chat_xlsx: [],
        head: ["what", "title"],
        head_units: ["what", "title", "units"],
        to_come: ["missing", "total"],
        thin: ["note"],
        flagged: ["count", "total", "slides"],
        start: ["button"],
        counts: [],
        blocked: ["reason"],
        same: ["address", "button"],
        card: ["address", "title", "count"],
        card_reader: ["address", "title", "count", "reader"],
        card_added: ["count", "added", "pages"],
        row: ["slide", "title", "from"],
        row_flagged: ["slide", "title", "from", "flag"],
        // Phase 1 S6: a first outline awaiting sign-off, and the deck's one sentence on the card.
        first: ["button"],
        first_button: [],
        // S6: a new card that replaced one the analyst had changed (their edits are saved on the card).
        replaces_edited: ["address"],
        thesis: ["thesis"],
        // 20 Nov: the card keeps its deck type; a different one Moe names is a suggestion on the card.
        type_suggested: ["kept", "suggested"],
        // Looks (S4): the card keeps its look; a different one Moe names is a suggestion on the card.
        look_suggested: ["kept", "suggested"],
        // Looks S7: the card's look is one read from the analyst's own template.
        template_look: ["look"],
        // Looks S7 (walk 26 Nov): what of the analyst's template in the chat the card applies, as code read it.
        template_applied: ["look"],
        template_not_applied: ["look", "kept"],
        template_imported: ["file"],
        template_fonts: ["fonts"],
        template_fonts_kept: [],
        template_colours: ["count"],
        template_logo: [],
        template_no_logo: [],
        template_say: [],
        template_unread: ["file", "why"],
        template_none: [],
        // 23 Nov: the researched card keeps the titles the analyst signed off; Moe's are suggestions on it.
        kept_titles: ["slides"],
        // 28 Nov (live walk S2-S6): the analyst's own titles, and their reader kept over the one Moe named.
        typed_titles: ["slides"],
        // Live walk C5: the card's note under a title the analyst wrote, as Moe hears it.
        typed_note: ["slide", "note"],
        reader_kept: ["reader", "named"],
        change_card: ["address", "file", "title", "changes"],
        // fix-1416 (M3): the change card's head when anything on it waits: no button is named.
        change_card_held: ["address", "file", "title", "changes"],
        change_row: ["slide", "words"],
        add_row: ["slide", "words"],
        add_row_from: ["slide", "words", "from"],
        add_row_flagged: ["slide", "words", "from", "flag"],
        change_flagged: ["slides"],
        // chat-copy-1: one new slide waiting, and the line that the waiting card shows no button.
        change_flagged_one: ["slides"],
        change_card_waits: [],
        // 5 Nov: the rows and changes that wait on the answer Moe is writing, and what Start reads from it.
        needs: ["items"],
        needs_row: ["slide", "what"],
        needs_add: ["slide", "what"],
        needs_change: ["slide", "what"],
        needs_part: ["part"],
        needs_whole: [],
        needs_joiner: [],
        // Walk 10 Nov: each awaited part, checked against what Moe has written so far this turn.
        written_found: ["items"],
        written_missing: ["items", "headings"],
        written_headings: ["list"],
        written_none: [],
        remove_row: ["slide"],
        retitle_row: ["title"],
        cut_rows: ["count", "rows"],
        cut_changes: ["max", "count", "changes"],
        note: ["notes"],
        note_field: ["field", "max"],
        note_row_title: ["slides", "max"],
        note_row_answers: ["slides", "max"],
        note_row_parts: ["slides", "max"],
        note_row_section: ["slides", "max"],
        note_change_words: ["n", "max"],
        note_headline: ["n", "max"],
      },
    }
  ),
  at("tool.make_file", "prompt:no-offer").promptTable(
    "make-file.NO_OFFER",
    "What Moe hears when no offer can be made",
    {
      entries: {
        no_report: ["message"],
        no_box: ["message"],
        no_outline: [],
        other: ["message"],
        bad_reference: ["problems", "answers", "parts"],
        ref_answer: ["slide", "n"],
        ref_part: ["slide", "part"],
        ref_untitled: ["slide"],
        ref_change_answer: ["change", "n"],
        ref_change_part: ["change", "part"],
        ref_file: ["slide", "file"],
        ref_change_file: ["change", "file"],
        files_list: ["list"],
        files_none: [],
        answers_list: ["count", "list"],
        answers_none: [],
        answer_to_come: ["n"],
        answer_item: ["n", "label"],
        parts_list: ["list"],
        parts_zero: [],
        parts_none: [],
        bad_file: ["file", "decks"],
        decks_list: ["list"],
        deck_item: ["address", "title", "when"],
        decks_none: [],
        bad_change: ["problems"],
        change_file: [],
        change_none: [],
        change_kind: ["n", "kind"],
        change_slide: ["n", "slide"],
        change_to: ["n", "slide"],
        change_words: ["n"],
      },
    }
  ),
  at("tool.make_file", "prompt:no-box").promptTable(
    "make-file.NO_BOX",
    "What the analyst hears when a format can't be made here",
    { entries: { xlsx: [], other: [] } }
  ),
];
