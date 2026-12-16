/**
 * Moe's `make_file` tool (LEAD-CONTRACT.md §3): it creates an offer under Moe's line and runs nothing. The analyst
 * starts the file with one click; the job runner makes it in the background (lib/file-jobs.ts).
 *
 * Excel is made from the chat (apps/api/src/file-maker): from an answer, the analyst's uploads, or both, by code the
 * model writes and runs in a locked box. Slides are made from the outline the analyst agrees on the offer's card
 * (decks S2): one row per slide after the cover, each naming the answers and simpledoc parts it draws on. Word files are
 * made from the report. Moe passes on what the analyst said, in their words: what they want, which answers or uploads,
 * their assumptions; the slide maker's fields (outline, title, reader, edit) go to the offer as hints.
 *
 * The orchestrator binds `offer` to routes/moe/files.ts `makeFileOffer` for the turn's thread, puts the returned
 * `segment` on the answer's segments, and gives `text` back to the model as the tool result.
 */
import {
  addedPages,
  fileFormatSchema,
  MESSAGE_KINDS,
  SECTION_CHARS,
  sectionName,
  type FileFormat,
  type FileOffer,
  slidesPrefix,
} from "@simplesurface/shared";
import type { ToolSpec } from "../moe-next/llm.js";
import { specTexts, withSpecTexts } from "../moe-next/spec-text.js";
import { defineTable, derive, dynamicKeys, fill } from "../moe-content/store.js";
import { offeredDeckType, offeredDeckTypes } from "../simpleslides/bench/catalogue.js";
import { simpleslidesOn } from "../simpleslides/switch.js";
import { changeReach } from "../simpleslides/change-reach.js";
import { isWorkspaceLookId } from "../simpleslides/bench/workspace-looks.js";
import { offeredLooks } from "../simpleslides/bench/looks.js";
import { looksListed, offeredLook } from "../simpleslides/look-pick.js";
import type {
  MessageSegmentFileOffer,
  MessageSegmentOfferPointer,
} from "../routes/moe/persistence.js";
import { buttonOf, quoted } from "../moe-next/briefing.js";
import type { MakerRequest } from "../file-maker/material.js";
import type { SourcedFigure } from "../moe-next/sourced-figures.js";
import { FILE_OF_REPORT, madeFormats } from "./index.js";
import { maxSlides, outlineWithinCeiling } from "./pptx.js";
import {
  answerPartRefs,
  awaitedWritten,
  fileRefs,
  namesAnswer,
  type OutlineIn,
  type ReferenceFix,
} from "./deck-material.js";
import {
  deckEditOf,
  listWords,
  MAX_CHANGES,
  type DeckEditNote,
  type DeckEditProblem,
  type DeckEditRead,
  type DeckFileFix,
} from "./deck-edit.js";
import { documentUrl } from "../moe-next/evidence.js";
import type { DeckChange, FileHints } from "./types.js";
import { simpledocIdOf } from "../routes/moe/simpledoc-match.js";
import type { TemplateUse } from "../simpleslides/template-in-chat.js";

const EXCEL_LINE =
  "XLSX is built from the chat: from an answer, the analyst's uploads, or both, by code that runs and is " +
  "checked. It can hold working formulas, a model with the analyst's own assumptions as marked inputs, cleaned or " +
  "reshaped data, tables and charts, every figure traced to its source. It needs no simpledoc. ";
/** This server has no box for the Excel maker (file-maker/box.ts boxKind "none"). */
const NO_EXCEL_LINE =
  "XLSX files can't be made here yet: when the analyst asks for one, say so in one line and offer nothing. ";

/** The tool's description around the Excel line: before it, and after it. */
const OPENING =
  "Offer the analyst a file. It runs nothing and costs nothing now: it shows one card under your answer with what " +
  "the file is, and the analyst starts the file from that card with one click. ";
/** Looks S7: a deck in the analyst's own template (a look read from their .pptx/.potx, "Your templates"). */
const TEMPLATE_LINE =
  "When the analyst attached their own template (.pptx or .potx) or asks for their template, the deck's card is offered in the style read from it, under Your templates, and this tool's result says what of the template the card applies. Say in one line only what that result says was applied: never a colour, font or logo it does not name.";

const CLOSING =
  "A new deck (pptx) needs its `outline`: one row per slide after the cover, in the order agreed, each with its " +
  "`title` (the slide's point as a sentence) and `from` (the answer numbers and simpledoc part titles it is made " +
  "from). The count is the rows plus the cover. A row with nothing behind it is marked on the card, and the analyst " +
  "removes it or asks you to write it. A change to a deck made in this workspace (change, add or remove slides, or a " +
  "new title) goes in `edit`, on that same file; an `edit` call takes no outline. A change or a new slide names its " +
  "material in `from` as a row does: a change that uses figures from a newer answer names that answer, and an add " +
  "or a change can point at a part of any answer in the chat (`answerParts`: its number and the heading over the " +
  "part), so the cited sentences already written there reach the slide. " +
  "DOCX files are made from the chat's simpledoc: when the analyst asks for one and the chat has no simpledoc yet, " +
  "their ask is for the simpledoc too, so put the material into it first and offer the DOCX after, in the same turn " +
  "(for a large simpledoc, once they agreed its storyline). " +
  "Pass on what the analyst said, in their own words, and never invent any of it: `what` they asked for, which " +
  "`sources` to build from (answer numbers and upload names they named; leave out to use this answer), and the " +
  "`assumptions` they gave for a model. The figures you read in sources and cited go in `figures`, as the sources " +
  "state them: they reach the file with their source, never as assumptions. When a model needs an assumption they " +
  "have not given, ask them for it; one you add yourself is shown on the offer as yours. Give every file a short " +
  "`title` that names its subject. After the card, write one short line saying what the file will hold and what it " +
  "is made from.";

/**
 * The tool's words (prompt:make-file.SPEC): the description in its four parts (which Excel line goes in depends on the
 * server), then each parameter's by path (spec-text.ts). The schema stays code.
 */
const SPEC_KEY = "prompt:make-file.SPEC";
const T = {
  opening: "make_file",
  excel: "make_file (Excel)",
  noExcel: "make_file (no Excel)",
  closing: "make_file (end)",
  /** Looks S7: the line on a deck made in the analyst's own template (its words are the Bench's). */
  template: "make_file (your template)",
} as const;

/** The tool's spec for the formats this server makes: Excel is listed only where its box is. */
export function makeFileSpec(formats: FileFormat[] = madeFormats()): ToolSpec {
  const t = makeFileTexts();
  return withChangeReach(withLooks(withDeckTypes(withSpecTexts(specShape(formats, t), t, false))));
}

/**
 * chat-copy-1 (walk 8 Dec, slide 6): what a slide change can and cannot do, after `edit`'s words: the one statement the
 * slide writer reads too (simpleslides/change-reach.ts), and Moe's line on it. Appended by code, so a stored
 * `prompt:make-file.SPEC` never drops it. Only where the HTML deck path is on (its Style is the one named).
 */
function withChangeReach(spec: ToolSpec): ToolSpec {
  const props = (
    spec.function.parameters as { properties?: Record<string, { description?: string }> }
  ).properties;
  const p = props?.edit;
  if (!p || !simpleslidesOn()) return spec;
  const r = changeReach();
  const said = [r.reach, r.moe].map((x) => x.trim()).filter(Boolean);
  if (said.length) p.description = [p.description ?? "", ...said].filter(Boolean).join(" ");
  return spec;
}

/**
 * Looks (S4): the looks the Bench offers, each "id: when to use it", after `look`'s words, as withDeckTypes lists the
 * deck types (a look added on the Bench is offered with no deploy). Past LOOKS_LISTED_MAX looks only LOOKS_INLINE are
 * listed in full and every other one by its id alone (look-pick.ts looksListed), so any of them is still one word
 * away. No list when the HTML deck path is off or none is offered (a look named then is not kept: parseHints).
 */
function withLooks(spec: ToolSpec): ToolSpec {
  const props = (
    spec.function.parameters as { properties?: Record<string, { description?: string }> }
  ).properties;
  const p = props?.look;
  if (!props || !p) return spec;
  // The Bench's looks only: the spec is memoised for every workspace (makeFileSpecNow), so a workspace's own looks
  // (its templates, `ws-…`) are never listed here; the card offers them where they are in scope (Looks S7).
  const looks = simpleslidesOn() ? offeredLooks().filter((l) => !isWorkspaceLookId(l.id)) : [];
  if (!looks.length) return spec;
  const { inline, rest } = looksListed(looks);
  p.description = `${p.description ?? ""} ${inline.map((l) => `${l.id}: ${l.when}`).join(" | ")}`;
  if (rest.length)
    p.description += ` ${fill(LOOKS_MORE, { ids: rest.map((l) => l.id).join(", ") })}`;
  return spec;
}

/** The reach line after the looks listed in full, when there are more (code's words: a list, not a prompt). */
const LOOKS_MORE =
  "More styles, by id only (name one when the analyst asks for it, or for a style its id says): {{ids}}.";

/**
 * G2: the deck types the Bench offers, each "id: when to use it", after `deckType`'s words (the list is the records',
 * so a type added on the Bench is offered with no deploy). No list when none is offered or the HTML deck path is off
 * (a type named then is not kept: parseHints).
 */
function withDeckTypes(spec: ToolSpec): ToolSpec {
  const props = (
    spec.function.parameters as { properties?: Record<string, { description?: string }> }
  ).properties;
  const p = props?.deckType;
  if (!props || !p) return spec;
  const types = simpleslidesOn() ? offeredDeckTypes() : [];
  if (!types.length) return spec;
  p.description = `${p.description ?? ""} ${types.map((d) => `${d.id}: ${d.when}`).join(" | ")}`;
  return spec;
}

function specShape(formats: FileFormat[], t: Readonly<Record<string, string>>): ToolSpec {
  return {
    type: "function",
    function: {
      name: "make_file",
      description:
        t[T.opening] +
        (formats.includes("xlsx") ? t[T.excel] : t[T.noExcel]) +
        t[T.closing] +
        (t[T.template]?.trim() ? ` ${t[T.template].trim()}` : ""),
      parameters: {
        type: "object",
        properties: {
          format: {
            type: "string",
            enum: formats,
            description:
              "xlsx = spreadsheet, pptx = slides, docx = document. Leave out to let the engine choose.",
          },
          what: {
            type: "string",
            description:
              'What the analyst asked for, in their words (e.g. "a DCF of GSK India with my 8% growth").',
          },
          sources: {
            type: "object",
            description:
              "What to build from, as the analyst named it. Leave out to build from the answer this offer sits under.",
            properties: {
              answers: {
                type: "array",
                items: { type: "integer" },
                description: "Answer numbers as the history marks them ([Answer 2] is 2).",
              },
              uploads: {
                type: "array",
                items: { type: "string" },
                description:
                  "Names of workspace files the analyst uploaded, as listed in the briefing.",
              },
            },
          },
          assumptions: {
            type: "string",
            description:
              "The assumptions for a model: the analyst's own, in their words (growth rates, prices, discount rate). One you add yourself is shown on the offer as Moe's, so the analyst can check it. A figure you read in a source is not an assumption: it goes in `figures`.",
          },
          figures: {
            type: "string",
            description:
              'The figures the file takes from sources you read in this chat, one per clause, each as the source states it with what it is ("Compressor Technique 2024 revenue 78,259 MSEK; Group revenue 2024 176,771 MSEK"). Each is checked against what you read and goes on the file with its source and page, never as an assumption. Code finds that source and page itself, so write the figure and what it is, nothing more: the report\'s name, a page or a passage id here is not a figure, and the analyst would read it on the offer. One no source you read holds is shown on the offer as yours.',
          },
          outline: {
            type: "array",
            description:
              "Slides only: the deck's outline, one row per slide after the cover, in the order agreed (the cover is added). The count is the rows plus the cover.",
            items: {
              type: "object",
              properties: {
                title: {
                  type: "string",
                  description:
                    "The slide's point as one full sentence, its headline: the claim the slide proves. Once the row's material is written, the claim and key figure that material holds, and nothing it doesn't. A title the analyst wrote on the card is theirs: send it word for word on every later card, research included, unless they ask you in the chat to change it; when the material states another figure, keep their title and say so in one plain line in your reply.",
                },
                message: {
                  type: "string",
                  enum: [...MESSAGE_KINDS],
                  description:
                    "The kind of point the slide makes: change (over time), ranking, magnitude, part_to_whole, deviation, correlation, flow, sequence or structure. The card shows it in a word, and the slide maker picks an exhibit that fits it. Leave out when the title could be shown more than one way.",
                },
                section: {
                  type: "string",
                  description:
                    'The section of the deck the slide sits in: a short name for the part of the argument it serves ("The market", "Where we win"), the same on every row of the section, the rows of a section together. Give every row one on a deck of 13 slides or more, in three to seven sections, or when the analyst asked for sections (`sections`): the card shows such a deck section by section. Leave out on a shorter deck. On a deck of 20 slides or more (the rows plus the cover), or one the analyst asked to be in sections, the slide maker also adds an opener before each section and a summary at the end, when they fit in the most a deck holds: they are slides too, and the card, its count and its cost include them. When the analyst asked for a number of slides, the deck has that many: where the maker adds openers and a summary, send that number less the cover, the openers and the summary as rows; on a deck they did not ask to be in sections, leave the sections out instead when that would leave fewer than 19 rows.',
                },
                from: {
                  type: "object",
                  description:
                    "What the slide is made from: answers of this chat, the one you are writing included, parts of those answers, parts of the simpledoc, and the workspace's files you have read.",
                  properties: {
                    answers: {
                      type: "array",
                      items: { type: "integer" },
                      description:
                        "Answer numbers as the history marks them ([Answer 2] is 2); the answer you write this turn is the next number after the newest.",
                    },
                    parts: {
                      type: "array",
                      items: { type: "string" },
                      description: "Titles of parts of the simpledoc, as the briefing lists them.",
                    },
                    files: {
                      type: "array",
                      items: { type: "string" },
                      description:
                        "Names of the workspace's files, as the briefing lists them: the file's own text is the slide's material, its figures sourced to the file. Read a file before naming it.",
                    },
                    answerParts: {
                      type: "array",
                      description:
                        "Parts of answers: the answer's number and the heading you wrote over the part, as written. Only that part is the slide's material, not the rest of the answer.",
                      items: {
                        type: "object",
                        properties: {
                          answer: { type: "integer" },
                          part: { type: "string" },
                        },
                        required: ["answer", "part"],
                      },
                    },
                  },
                },
              },
              required: ["title", "from"],
            },
          },
          reader: {
            type: "string",
            description:
              'Slides only: who reads them, in the analyst\'s own words, exactly as they wrote them ("a client evaluating the UK market", "our lenders"). Never shorten or reword them, never make a label of them ("Client"), and never put the deck type here. Leave out when the analyst named no reader: the cover then names none. A card that replaces an open one keeps that card\'s reader when you leave this out. A reader the analyst set on a card is theirs: it stays on every later card, research included, whatever you name here, so send theirs or leave this out.',
          },
          title: {
            type: "string",
            description:
              'The file\'s title: one short name for the work that names its subject, as the analyst named it or as their words name it ("Atlas Copco revenue model 2024–2029", "The inference market in 2027"). One name only: no second part joined on with a dash or a colon (not "European residential heat pumps 2025–2030 — board pre-read"), and no deck type or kind of document in it ("board paper", "pre-read", "briefing", "deck": the card shows the deck type on its own line). Never the request itself (not "Make 15 slides on…", not "An .xlsx revenue model…"). It names the file; a deck\'s also goes on the cover and every slide\'s footer. The analyst can change a deck\'s on the offer.',
          },
          simpledoc: {
            type: "string",
            description:
              "DOCX only: the simpledoc of this workspace it is made from, by its document:// address from the briefing's files, when it is not this chat's own (an earlier piece of work on the subject). Leave out for this chat's simpledoc. A DOCX titled like one simpledoc of the workspace, in a chat with none, is made from that one.",
          },
          thesis: {
            type: "string",
            description:
              "Slides only: the deck's one answer, as one sentence the slides prove. The card shows it above the rows, the analyst can change it, and it becomes the cover's subtitle. It is not a row. On a first outline, the answer you expect, with no figure you have not found; once the rows' material is written, the answer it shows, with its key figure. Send it on every card you offer for the deck, an outline edit included. One the analyst changed on the card is theirs: send it word for word unless they ask you in the chat to change it; a different one you write is only shown beside it as a suggestion they can take. Leave out only when the slides make no single point.",
          },
          sections: {
            type: "boolean",
            description:
              "Slides only, a new deck: true when the analyst asked for the deck in sections (section openers, dividers or chapters). The slide maker then adds an opener before each section and a summary at the end at any length, and the card counts them: give every row its `section`. Send it on every card you offer for this deck. Leave out otherwise: from 20 slides they come anyway.",
          },
          deckType: {
            type: "string",
            description:
              "Slides only, a new deck: the deck type that fits it, by its id from the list below, chosen by each type's line on when to use it (who reads the deck and what they must decide). The card shows it and the analyst can change it. Once a card for the deck is open its deck type is the analyst's: it stays as the card shows it through research and every later card, and a different type you name here is only shown on the card as a suggestion they can accept. Leave out when none fits, and on a later card unless you have a reason to suggest another type.",
          },
          look: {
            type: "string",
            description:
              "Slides only, a new deck: the style it is drawn in (its colours, type and feel), by its id from the list below, chosen by each style's line on when to use it. Leave out unless the analyst asked for a style or for how the deck should feel: the card then shows the workspace's default style, else the deck type's, and the analyst can change it. A style the analyst picked on a card, or the workspace's default, is theirs: one you name here never replaces it, and is only shown on the card as a suggestion they can accept. Never say the deck's style changed. To the analyst it is a style, never a look.",
          },
          lookWhy: {
            type: "string",
            description:
              'Slides only, with `look`: why that style suits this deck, in a few words the card shows after the style\'s name, from who reads it or what it is for in this chat ("for a LinkedIn audience", "for a board pack"). Never the style\'s own line on when to use it, and never a reason the analyst did not give or the chat does not show.',
          },
          firstOutline: {
            type: "boolean",
            description:
              "Slides only: true on the first outline of a new deck, offered before any research, whose rows' material is written once the analyst signs it off. The card then marks no row and offers “Looks right, research it” instead of Make slides. Leave out once the rows are researched.",
          },
          another: {
            type: "boolean",
            description:
              "Slides only, a new deck: true when the analyst asks for another deck while a deck card is open in the chat and still wants that one (a second deck on another subject, or they say it is another deck). Only this marks a deck as another one. Its card is a new one under this answer, and the open card stays as it is, under its own answer, for its own deck. Leave out for the same deck again (its card after research, or a change the analyst asked to that card, even onto another subject: “no, make it about X instead”): that card then replaces the open one.",
          },
          edit: {
            type: "object",
            description:
              "Slides only: change a deck made earlier in this workspace (a deck viewed here or a PPTX), in that same file: change slides, add new slides, remove slides, move slides to another place, or give it a new title. The slides not named stay exactly as they are, the analyst's own edits included. One offer for everything the analyst asked for at once. Once the analyst has asked for a change, or said yes to one you proposed, never ask them to confirm it or its scope again: offer it. A new slide needs what it shows written: name what already holds it in its `from`, or write it in this turn under a heading of your answer and name that part (`answerParts`). Asked to tighten a deck to a number of slides (“tighten it to five”), count the cover in that number unless they say otherwise: remove the slides whose point the deck can lose or another slide already makes, and change a kept slide to carry a removed slide's key figure only when the argument needs it; say in one line which slides go and why. A deck already at or under that number is not changed: say so. A slide's source line, the cover's counts and the Sources slide are drawn by code from the sources the slides cite; a change can't alter them. When the analyst asks only for that, offer no change: say so in one line, and that citing another source on a slide is what changes them.",
            properties: {
              fileId: {
                type: "string",
                description: "The deck's document:// address, as the briefing lists it.",
              },
              changes: {
                type: "array",
                description: "Each change to the deck.",
                items: {
                  type: "object",
                  properties: {
                    kind: {
                      type: "string",
                      enum: ["change", "add", "remove", "move"],
                      description:
                        "change: change slide `slide`. add: a new slide after slide `slide` (the last slide's number to add at the end). remove: take slide `slide` out. move: put slide `slide` at place `to`, its words and figures as they are. Default change.",
                    },
                    to: {
                      type: "integer",
                      description:
                        "For move only: the slide's number once moved, as the deck will number it (2 is the first slide after the cover; the cover stays first).",
                    },
                    slide: {
                      type: "integer",
                      description: "The slide number as the file shows it (1 is the cover).",
                    },
                    change: {
                      type: "string",
                      description:
                        "For change: the change, in the analyst's words. When they give a slide's new title word for word, write it as set the title to “…” with their exact words in the quotes: it goes on the slide as given (on slide 1, it is the deck's new title). For add: what the new slide shows, in their words. Empty for remove. For move: their words for the move, or empty.",
                    },
                    headline: {
                      type: "string",
                      description:
                        "For add only: the new slide's point as one sentence, from what you found in this chat (it becomes its headline).",
                    },
                    from: {
                      type: "object",
                      description:
                        "For add and change: what the new slide, or the slide's new words, are made from, as an outline row's: answers of this chat, parts of those answers, parts of the simpledoc, and the workspace's files you have read. A change that uses figures or words from an answer the deck wasn't made from must name it here. A new slide, or a change naming a source, with nothing behind it is marked on the card, and the card waits. Leave out on a change that needs nothing new.",
                      properties: {
                        answers: {
                          type: "array",
                          items: { type: "integer" },
                          description:
                            "Answer numbers as the history marks them ([Answer 2] is 2); the answer you write this turn is the next number after the newest.",
                        },
                        parts: {
                          type: "array",
                          items: { type: "string" },
                          description:
                            "Titles of parts of the simpledoc, as the briefing lists them.",
                        },
                        files: {
                          type: "array",
                          items: { type: "string" },
                          description:
                            "Names of the workspace's files, as the briefing lists them: the file's own text is the slide's material, its figures sourced to the file. Read a file before naming it.",
                        },
                        answerParts: {
                          type: "array",
                          description:
                            "Parts of answers, any answer in this chat: the answer's number and the heading written over the part, as written. Only that part's cited sentences are the slide's material, not the rest of the answer. When what the slide shows is already cited under a heading in an earlier answer, name that part here.",
                          items: {
                            type: "object",
                            properties: {
                              answer: { type: "integer" },
                              part: { type: "string" },
                            },
                            required: ["answer", "part"],
                          },
                        },
                      },
                    },
                  },
                  required: ["slide", "change"],
                },
              },
              title: {
                type: "string",
                description:
                  "Only when the analyst asked for a new title (to rename the deck): the new title, for the cover, every slide's footer and the deck's name.",
              },
            },
            required: ["fileId"],
          },
        },
        required: ["what"],
      },
    },
  };
}

/** The description's four parts; the parameters' words are read off the spec they build. */
const DESCRIPTION_TEXTS: Record<string, string> = {
  [T.opening]: OPENING,
  [T.excel]: EXCEL_LINE,
  [T.noExcel]: NO_EXCEL_LINE,
  [T.closing]: CLOSING,
  [T.template]: TEMPLATE_LINE,
};
const makeFileTexts = defineTable(SPEC_KEY, {
  ...DESCRIPTION_TEXTS,
  ...specTexts(specShape(["xlsx"], DESCRIPTION_TEXTS), false),
} as Record<string, string>);

/** The spec as the repo words it, for the formats this server makes right now (box health can flip). */
export const MAKE_FILE_SPEC = (): ToolSpec => makeFileSpec(madeFormats());
/**
 * The spec as the turn's content scope words it, for the formats this server makes right now.
 * Formats are part of the derive name so a box health flip is not frozen behind the content memo.
 */
export const makeFileSpecNow = (): ToolSpec => {
  const formats = madeFormats();
  // G2: the deck types' records and the HTML deck switch shape the spec too (withDeckTypes).
  // Looks (S4): and the looks' records (withLooks).
  const keys = [
    SPEC_KEY,
    "setting:slides.simpleslides",
    ...dynamicKeys(slidesPrefix("deck")),
    ...dynamicKeys("slides:look/"),
    // chat-copy-1: what a slide change can do, after `edit`'s words (withChangeReach).
    "prompt:slides.CHANGE_REACH",
  ];
  return derive(`make-file.SPEC:${formats.join(",")}`, keys, () => makeFileSpec(formats));
};

/** What the offer path gives back when there is no offer: the analyst's line, and for Moe what to fix (C3). */
export type NoOffer = {
  message: string;
  error?: string;
  /** A reference that does not resolve (lib/file-jobs.ts Refusal.fix): the lists Moe fixes the call with. */
  fix?: ReferenceFix | DeckFileFix;
};

export type MakeFileDeps = {
  /** Creates and stores the offer for this turn's thread; `message` when there can be none (no report). */
  offer: (
    format?: FileFormat,
    request?: MakerRequest,
    hints?: FileHints
  ) => Promise<
    | (FileOffer & {
        same?: true;
        toCome?: number;
        replacesEdited?: string;
        /** Looks S7: the analyst's template in this chat, as code read it. */
        template?: TemplateUse;
      })
    | NoOffer
  >;
  /**
   * A card a call of this turn stored before it threw (walk 5 Dec, N-B1): given back by placeOffer as the same card, it
   * is this turn's new card, worded and shown as one, never as the open card above.
   */
  takeBack?: (offerId: string) => boolean;
};

/** The most outline rows read, answers or parts one row names, and characters of a row's title. */
const MAX_ROWS = 200;
const ROW_REFS = 20;
const ROW_TITLE_CHARS = 300;
/** The most characters kept of the reader, the deck's title, the ask and the assumptions. */
const FIELD_CHARS = {
  reader: 120,
  title: 200,
  what: 1000,
  assumptions: 2000,
  thesis: 300,
  lookWhy: 80,
} as const;

/** What was cut to fit on make_file's call: said to Moe in the result; nothing on the card changes meaning. */
type CutNote =
  | { of: "field"; field: string; max: number }
  | {
      of: "row_title" | "row_answers" | "row_parts" | "row_section";
      slide: number;
      max: number;
    }
  | DeckEditNote;

/** The outline as read: the rows kept, the count asked when the ceiling bit, the rows left off, what was cut. */
type OutlineRead = {
  outline: OutlineIn[];
  asked?: number;
  /** Rows past the most one set holds, left off the card: how many, and the first few by slide number. */
  cut: { count: number; rows: { slide: number; title: string }[] };
  notes: CutNote[];
};

const objectOf = (v: unknown): Record<string, unknown> =>
  (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;

/**
 * Slides: the outline as Moe passed it, one row per slide after the cover, held to the most one set holds
 * (setting:slides.max_slides, rows plus the cover). Every row keeps its place, a row with no title included, and every
 * answer number it names, so a reference that names nothing that exists is named back to Moe by its slide (C3).
 */
function outlineHints(raw: unknown): OutlineRead | null {
  if (!Array.isArray(raw) || !raw.length) return null;
  const notes: CutNote[] = [];
  const rows: OutlineIn[] = raw.slice(0, MAX_ROWS).map((r, i) => {
    const slide = i + 2;
    const row = objectOf(r);
    const title = typeof row.title === "string" ? row.title.replace(/\s+/g, " ").trim() : "";
    if (title.length > ROW_TITLE_CHARS)
      notes.push({ of: "row_title", slide, max: ROW_TITLE_CHARS });
    const from = objectOf(row.from);
    const named = Array.isArray(from.answers) ? [...new Set(from.answers.map(Number))] : [];
    if (named.length > ROW_REFS) notes.push({ of: "row_answers", slide, max: ROW_REFS });
    const allParts = strings(from.parts, Number.MAX_SAFE_INTEGER);
    if (allParts.length > ROW_REFS) notes.push({ of: "row_parts", slide, max: ROW_REFS });
    const answers = named.slice(0, ROW_REFS);
    const parts = allParts.slice(0, ROW_REFS);
    const allAnswerParts = answerPartRefs(from.answerParts);
    if (allAnswerParts.length > ROW_REFS) notes.push({ of: "row_answers", slide, max: ROW_REFS });
    const answerParts = allAnswerParts.slice(0, ROW_REFS);
    const allFiles = fileRefs(from.files);
    if (allFiles.length > ROW_REFS) notes.push({ of: "row_parts", slide, max: ROW_REFS });
    const files = allFiles.slice(0, ROW_REFS);
    // A message type nothing knows is dropped, never a failure (Phase 1).
    const message = MESSAGE_KINDS.find((k) => k === row.message);
    // 3.5.16: the section the row sits in (a long deck's card and its openers read it); a blank or non-string is none.
    const section = sectionName(typeof row.section === "string" ? row.section : "");
    // A name past the card's length is cut, and Moe is told so, as a title is (never cut unseen).
    if (
      typeof row.section === "string" &&
      row.section.replace(/\s+/g, " ").trim().length > SECTION_CHARS
    )
      notes.push({ of: "row_section", slide, max: SECTION_CHARS });
    return {
      title: title.slice(0, ROW_TITLE_CHARS),
      from: {
        ...(answers.length ? { answers } : {}),
        ...(parts.length ? { parts } : {}),
        ...(answerParts.length ? { answerParts } : {}),
        ...(files.length ? { files } : {}),
      },
      ...(message ? { message } : {}),
      ...(section ? { section } : {}),
    };
  });
  const kept = outlineWithinCeiling(rows);
  const last = kept.length + 1;
  const read: OutlineRead = {
    outline: kept,
    cut: {
      count: raw.length - kept.length,
      rows: rows.slice(kept.length, kept.length + 10).map((r, i) => ({
        slide: last + 1 + i,
        title: r.title,
      })),
    },
    notes: notes.filter((n) => !("slide" in n) || n.slide <= last),
  };
  return kept.length < raw.length ? { ...read, asked: raw.length + 1 } : read;
}

/** An `edit` Moe filled in (an empty object or one of empty strings is no edit: some models send one unasked). */
function editGiven(raw: unknown): boolean {
  const e = objectOf(raw);
  const text = (v: unknown) => typeof v === "string" && !!v.trim();
  return (
    text(e.fileId) ||
    text(e.title) ||
    (Array.isArray(e.changes) && e.changes.length > 0) ||
    e.slide !== undefined
  );
}

/** make_file's call as read for the offer: the hints, the change as read, the outline's cut rows and what was cut. */
type CallRead = {
  hints?: FileHints;
  edit: DeckEditRead | null;
  cutRows: OutlineRead["cut"] | null;
  cutChanges: DeckChange[];
  notes: CutNote[];
};

/** Slides: the outline, reader, title and changes, as Moe passed them; the ask and assumptions as cut to size. */
function readCall(raw: Record<string, unknown>): CallRead {
  const out: FileHints = {};
  const notes: CutNote[] = [];
  const outline = outlineHints(raw.outline);
  if (outline) {
    out.outline = outline.outline;
    // The ceiling bit (setting:slides.max_slides): the offer says so (copy:slides.LIMIT_NOTE).
    if (outline.asked && outline.asked > maxSlides()) out.slidesAsked = outline.asked;
    notes.push(...outline.notes);
  }
  const field = (name: keyof typeof FIELD_CHARS, words: string) => {
    if (words.length > FIELD_CHARS[name])
      notes.push({ of: "field", field: name, max: FIELD_CHARS[name] });
    return words.slice(0, FIELD_CHARS[name]);
  };
  if (typeof raw.reader === "string" && raw.reader.trim())
    out.reader = field("reader", raw.reader.trim());
  if (typeof raw.title === "string" && raw.title.trim())
    out.title = field("title", raw.title.replace(/\s+/g, " ").trim());
  // F1: a DOCX's simpledoc of the workspace, by its address (routes/moe/files.ts checks it is the workspace's).
  const simpledoc = simpledocIdOf(raw.simpledoc);
  if (simpledoc) out.simpledoc = simpledoc;
  if (typeof raw.thesis === "string" && raw.thesis.trim())
    out.thesis = field("thesis", raw.thesis.replace(/\s+/g, " ").trim());
  // CTO 5 Dec: the analyst asked for sections (the HTML deck path's openers and summary at any length, deck-split.ts).
  if (raw.sections === true && simpleslidesOn()) out.sectionsAsked = true;
  // G2: the deck type Moe proposes, kept only when the Bench offers it (the card then shows the default).
  if (typeof raw.deckType === "string" && offeredDeckType(raw.deckType.trim()))
    out.deckType = raw.deckType.trim();
  // Looks (S4): the look Moe proposes, kept only on the HTML deck path (the spec lists none otherwise) and when the
  // Bench offers it (the card then shows its own).
  const look = typeof raw.look === "string" && simpleslidesOn() ? offeredLook(raw.look) : null;
  if (look) out.look = look.id;
  // 3.5.5: Moe's reason for his look ("for a LinkedIn audience"), shown on the card after its name; only with a look.
  if (look && typeof raw.lookWhy === "string" && raw.lookWhy.trim())
    out.lookWhy = field(
      "lookWhy",
      raw.lookWhy
        .replace(/\s+/g, " ")
        .trim()
        .replace(/[.\s]+$/, "")
    );
  // Only a new deck's outline can be a first outline awaiting sign-off (a change card has none).
  if (raw.firstOutline === true && out.outline?.length && !editGiven(raw.edit))
    out.firstOutline = true;
  // Walk 26 Nov: another deck, asked apart from the chat's open deck card (lib/deck-line.ts).
  if (raw.another === true && out.outline?.length && !editGiven(raw.edit)) out.another = true;
  if (typeof raw.what === "string") field("what", raw.what.trim());
  if (typeof raw.assumptions === "string") field("assumptions", raw.assumptions.trim());
  // A change to slides made earlier: every change at once (a one-slide change in the older shape is read too).
  const edit = editGiven(raw.edit) ? deckEditOf(raw.edit) : null;
  if (edit?.edit) {
    out.edit = edit.edit;
    if (edit.cut.length) out.changesAsked = edit.edit.changes.length + edit.cut.length;
    notes.push(...edit.notes);
  }
  return {
    ...(Object.keys(out).length ? { hints: out } : {}),
    edit,
    cutRows: outline && outline.cut.count > 0 ? outline.cut : null,
    cutChanges: edit?.cut ?? [],
    notes,
  };
}

/** What a make_file call offered, for the turn's facts (turn-facts.ts OfferFact): the card's own counts. */
type OfferedFact = {
  /** The card's format. */
  format: FileFormat;
  /** A new deck's count as its card shows it: the rows plus the cover. */
  slides: number | null;
  /** No new card: the call matched the chat's open card, which is still open under its answer (C4b). */
  stillOpen?: true;
  /** A change to a deck made earlier, as its card lists it. */
  change: {
    title: string;
    changed: number;
    added: number;
    removed: number;
    retitled: boolean;
  } | null;
};

export type MakeFileResult = {
  /** The tool result the model reads. */
  text: string;
  /** Goes on the answer's segments so the offer shows under Moe's line, live and after a reload. */
  segment: MessageSegmentFileOffer | null;
  /** The chat's open card, unchanged (`same`): the answer points to it, under the earlier answer that holds it. */
  pointer?: MessageSegmentOfferPointer;
  /** The offer's counts, read off the card that was made (absent when none was). */
  fact?: OfferedFact;
  /**
   * The headings of the parts of the answer still being written that the card's rows and changes name (its `toCome`):
   * the run keeps each in the answer when Moe wrote it beside a tool call (deck-material.ts keepAwaitedParts).
   */
  awaits?: string[];
};

const strings = (v: unknown, max: number): string[] =>
  Array.isArray(v)
    ? v
        .filter((x): x is string => typeof x === "string" && !!x.trim())
        .map((x) => x.trim().slice(0, 200))
        .slice(0, max)
    : [];

/** What Moe passed on, kept to the shape the maker reads; any other field (the slide maker's) rides as `extra`. */
export function requestOf(args: unknown): MakerRequest {
  const raw = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  const src = (raw.sources && typeof raw.sources === "object" ? raw.sources : {}) as Record<
    string,
    unknown
  >;
  const answers = Array.isArray(src.answers)
    ? src.answers
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0)
        .slice(0, 20)
    : [];
  // Moe's `figures` are read by the offer (asks.ts offerArgs): what reaches the maker is the checked ones, with a source.
  const {
    format: _f,
    what: _w,
    sources: _s,
    assumptions: _a,
    figures: _g,
    sourcedFigures: _sf,
    ...extra
  } = raw;
  void _f;
  void _w;
  void _s;
  void _a;
  void _g;
  void _sf;
  const figures = sourcedOf(raw.sourcedFigures);
  return {
    what: typeof raw.what === "string" ? raw.what.trim().slice(0, 1000) : "",
    assumptions:
      typeof raw.assumptions === "string" && raw.assumptions.trim()
        ? raw.assumptions.trim().slice(0, 2000)
        : null,
    answers: answers.length ? answers : null,
    uploads: strings(src.uploads, 20).length ? strings(src.uploads, 20) : null,
    ...(figures.length ? { figures } : {}),
    ...(Object.keys(extra).length ? { extra } : {}),
  };
}

/** The figures read in a source, as the offer checked them (asks.ts offerArgs), kept to their shape and size. */
function sourcedOf(v: unknown): SourcedFigure[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter(
      (x): x is SourcedFigure =>
        !!x &&
        typeof x === "object" &&
        typeof (x as SourcedFigure).figure === "string" &&
        typeof (x as SourcedFigure).source === "string"
    )
    .slice(0, 60)
    .map((x) => ({
      figure: x.figure.slice(0, 300),
      source: x.source.slice(0, 200),
      ...(typeof x.url === "string" ? { url: x.url.slice(0, 2000) } : {}),
      ...(typeof x.page === "number" && Number.isInteger(x.page) ? { page: x.page } : {}),
    }));
}

/**
 * 'Offer shown: Slides of the report ("Coffee pods"), about 12 slides.' No price: what a file costs is said once it is
 * made, never before (Joshua, 14 Oct). A deck's outline card and a change card are given back as they render: every
 * row with its From label and flag, every change, the card's address (C3).
 */
// --- content/quickwins: what Moe hears about an offer, and when there is none (templates with named placeholders) ---
const OFFER_LINE = defineTable("prompt:make-file.OFFER_LINE", {
  what_report_pptx: FILE_OF_REPORT.pptx,
  what_report_docx: FILE_OF_REPORT.docx,
  what_chat_pptx: "Slides from the chat",
  what_chat_xlsx: "XLSX workbook from the chat",
  head: "Offer shown: {{what}} ({{title}}).",
  head_units: "Offer shown: {{what}} ({{title}}), {{units}}.",
  to_come: '{{missing}} of {{total}} parts still say "To come".',
  thin: "{{note}} Say this plainly.",
  flagged:
    "{{count}} of the {{total}} slides have nothing behind them yet ({{slides}}): Make slides waits until the analyst removes them or asks you to write them. Say so in one line.",
  start: "The analyst starts it with {{button}}.",
  counts: "State these counts as given.",
  blocked: "It can't start yet: {{reason}}",
  same: 'This card is already open: {{address}}, under an earlier answer in this chat. Under this answer the analyst sees a link, "The card is above", that brings it into view; they start it with {{button}} on that card. No second card was made.',
  card: "Card shown ({{address}}): Slides {{title}}, {{count}} slides with the cover.",
  card_reader:
    "Card shown ({{address}}): Slides {{title}}, {{count}} slides with the cover, for {{reader}}.",
  // Walk 5 Dec: a long deck's pages the maker adds (deck-split.ts) are in the card's count; Moe is told which they are.
  card_added:
    "The {{count}} include {{added}} that the slide maker adds (slides {{pages}}): the card and its cost count them, and the rows below are numbered as the deck numbers them.",
  row: "{{slide}} {{title}} · {{from}}",
  row_flagged: "{{slide}} {{title}} · {{from}} · {{flag}}",
  // S6 (CEO 6 Nov): a first outline awaiting sign-off. Its rows are empty by design and carry no flag.
  first:
    "This is the first outline, before any research: the card marks no row and shows no Make slides yet. The analyst signs it off with {{button}}, or says go. What they change on the card is saved on it as they change it: the card in your briefing is the card as they left it. Then write each row's material and offer the card again, starting from their rows.",
  // S6: card edits are saved as they are made. A new card that replaces one the analyst had changed says so.
  replaces_edited:
    "This card replaces {{address}}, which the analyst had changed on the card. Their changes are kept there: read it, and say in one line what the new card keeps or drops of them.",
  first_button: "“Looks right, research it”",
  thesis: "The one sentence, the cover's subtitle: {{thesis}}",
  // 20 Nov: a card's deck type stays as the card showed it; a different one Moe names is a suggestion on the card.
  // Looks S7: the card's look is one read from the analyst's own template.
  template_look:
    "The card offers {{look}}, the style read from the analyst's own template (Your templates): say in one line that the deck will be drawn in their template's style, its fonts shown on screen in the nearest house face and kept as theirs in the PPTX.",
  type_suggested:
    "The card keeps its deck type, {{kept}}: it is the analyst's, and only they change it. Your {{suggested}} is shown on the card as a suggestion they can accept in one click. Say so in one line, and never say the deck type changed.",
  // Looks (S4): a card's look stays as the card showed it (the analyst's pick, the workspace's default); Moe's is a
  // suggestion on the card.
  look_suggested:
    "The card keeps its style, {{kept}}, as the analyst last saw it: only they change it. Your {{suggested}} is shown on the card as a suggestion they can accept in one click. Say so in one line, and never say the style changed.",
  // Looks S7 (walk 26 Nov): the analyst's template in this chat, as code read it (simpleslides/template-in-chat.ts).
  template_applied:
    "The card's style is {{look}}, read from the analyst's own template: the deck will be drawn in it.",
  template_not_applied:
    "{{look}}, read from the analyst's own template, is only a suggestion on the card: the card keeps {{kept}}, which the analyst picked. Say so, and never say the deck is in their template.",
  template_imported:
    "It was read just now from {{file}}, attached to this message, and added under Your templates.",
  template_fonts:
    "On screen its fonts are shown as {{fonts}}, the nearest faces here; the PPTX keeps the template's own fonts.",
  template_fonts_kept: "Its fonts are shown as the template has them.",
  template_colours:
    "{{count}} of its colours were made a little darker or lighter so text stays readable.",
  template_logo: "Its logo was read and is drawn on the slides.",
  template_no_logo: "No logo was found in it: never mention one.",
  template_say: "Say in one line what of their template the card applies, from these lines only.",
  template_unread:
    "{{file}} could not be used as a template: {{why}}. The card keeps its own style: say so in one line, and never say the deck is in their template.",
  template_none:
    "The analyst asked for their template, but none is attached and the workspace has none under Your templates, so the card keeps its own style. Say so in one line, and ask them to attach their .pptx or .potx.",
  // 28 Nov (live walk S2-S6): the analyst's own titles and reader, said as facts on every card that carries them.
  typed_titles:
    "The analyst wrote the titles of slides {{slides}} themselves: keep them word for word on every card you offer for this deck, unless they ask you in the chat to change one; never reword them. Where your research finds a figure other than theirs, the card keeps their words, but the deck will not show their figure: Make puts the one the slide's sources state in its place, or takes theirs out when the sources state none, and the made deck's card says which. Say that in one plain line with the figure the source states; never say the deck keeps their title as written. Where a slide's note on the card is given below, it is what the analyst reads under that row: say nothing that contradicts it.",
  // Live walk C5: the note the card shows under a title the analyst wrote, so Moe's line and the card say one thing.
  typed_note: "Slide {{slide}}'s note on the card: {{note}}",
  reader_kept:
    "The card is for {{reader}}: the analyst set that reader on the card, so it stays, and your {{named}} is not used. Never say the reader changed; if they asked in the chat for another reader, tell them to change it on the card.",
  // 23 Nov: the researched card keeps the titles the analyst signed off; Moe's different ones are suggestions on it.
  kept_titles:
    "The analyst signed this storyline off, so the card keeps their titles on slides {{slides}}; your new titles show under those rows as suggestions only they can take. Say so in one line, and never say the titles changed.",
  change_card:
    "Change card shown ({{address}}) for {{file}} {{title}}: {{changes}}. Nothing is changed yet: the change is made when the analyst presses the card's button, and the card then says what the saved deck shows. Never say the deck now shows or becomes something. If the analyst asked for anything this card does not hold (a footer, the Sources slide, the cover's counts, a slide you left off), say in one line what is not on it and why.",
  // fix-1416 (M3): the head when anything on the card waits, so it names no button the card doesn't show.
  change_card_held:
    "Change card shown ({{address}}) for {{file}} {{title}}: {{changes}}. Nothing is changed yet. Never say the deck now shows or becomes something. If the analyst asked for anything this card does not hold (a footer, the Sources slide, the cover's counts, a slide you left off), say in one line what is not on it and why.",
  change_row: "change slide {{slide}}: {{words}}",
  change_row_from: "change slide {{slide}}: {{words}} · {{from}}",
  change_row_flagged: "change slide {{slide}}: {{words}} · {{from}} · {{flag}}",
  add_row: "add after slide {{slide}}: {{words}}",
  add_row_from: "add after slide {{slide}}: {{words}} · {{from}}",
  add_row_flagged: "add after slide {{slide}}: {{words}} · {{from}} · {{flag}}",
  // chat-copy-1 (walk 8 Dec): the analyst already asked for the change; the card shows no button while it waits.
  change_flagged:
    "Nothing is behind the new slides after {{slides}} yet, so the card shows no button until you write what they show and offer the change again. The analyst already asked for this change: never ask them to confirm it or its scope again. Write what they show in this turn, under a heading each, and offer the change again naming those parts, before you write the answer. If you can't in this turn, say in one line, as a statement and never a question, what you write for them when the analyst next replies.",
  change_flagged_one:
    "Nothing is behind the new slide after {{slides}} yet, so the card shows no button until you write what it shows and offer the change again. The analyst already asked for this change: never ask them to confirm it or its scope again. Write what it shows in this turn, under a heading, and offer the change again naming that part, before you write the answer. If you can't in this turn, say in one line, as a statement and never a question, what you write for it when the analyst next replies.",
  slide_flagged:
    "Nothing is behind what the change to slide {{slides}} names yet, so the card shows no button until you write it and offer the change again. The analyst already asked for this change: never ask them to confirm it again. Write it in this turn, under a heading, and offer the change again naming that part, before you write the answer. If you can't in this turn, say in one line, as a statement and never a question, what you write for it when the analyst next replies.",
  /** chat-copy-1: the card line's "the analyst presses the card's button", on a card that waits and shows none. */
  change_card_waits:
    "This card shows no button yet: it can't be pressed until the change is offered again with what it needs.",
  // 5 Nov (decks d1 t1, d3 t3): the rows and changes that name the answer still being written, and what Start reads
  // from it once it is stored. Moe decides what to write; the card is stored as Start reads it when the turn ends.
  // 6 Nov (d3 t3 on staging): what an earlier answer already cites can be pointed at by its part instead.
  needs:
    "Waiting on the answer you are writing now: {{items}}. Start reads each from this answer once it is stored: a part only under a heading worded exactly as named here, and only the sentences that carry a citation mark (a sentence without one never reaches a slide). What this answer does not hold is flagged on the card when the turn ends, and its button waits for it. What an earlier answer already cites need not be written again: a row, a new slide or a change can point at a part of any answer in this chat (`answerParts`: its number and the heading over the part), and that part's cited sentences reach the slide.",
  needs_row: "slide {{slide}}, {{what}}",
  needs_add: "the new slide after {{slide}}, {{what}}",
  needs_change: "the change to slide {{slide}}, {{what}}",
  needs_part: "the part headed “{{part}}”",
  // Walk 10 Nov (offer d33ee65d): each part the card waits on, checked against what Moe has written so far this turn,
  // as Start will read it (deck-material.ts awaitedWritten). Advice: a part may still come in the last message.
  written_found: "Already written under a heading Start reads: {{items}}.",
  written_missing:
    "Not written under a heading worded as named yet: {{items}}. {{headings}} Start reads a part only from under its own heading line (a line starting with #), so bold or plain words over it are not its heading. Before you end the turn, write each one under a heading line worded as named, or offer the card again naming the part by a heading you wrote; else it is flagged on the card when the turn ends, and the card's button waits for it.",
  written_headings: "The heading lines you have written this turn: {{list}}.",
  written_none: "You have written no heading line this turn.",
  needs_whole: "this answer as a whole",
  needs_joiner: " and ",
  remove_row: "remove slide {{slide}}",
  retitle_row: "new title {{title}}",
  cut_rows: "Left off the card, past the most one set holds: {{count}} rows ({{rows}}).",
  cut_changes:
    "Left off the card, past the {{max}} changes one card holds: {{count}} ({{changes}}).",
  note: "Cut to fit: {{notes}}.",
  note_field: "the {{field}} to {{max}} characters",
  note_row_title: "the titles of slides {{slides}} to {{max}} characters",
  note_row_answers: "the answers named on slides {{slides}} to the first {{max}}",
  note_row_parts: "the parts named on slides {{slides}} to the first {{max}}",
  note_row_section:
    "the section names of slides {{slides}} to {{max}} characters (the card shows them cut: send shorter ones if those read wrong)",
  note_change_words: "the words of changes {{n}} to {{max}} characters",
  note_headline: "the headlines of changes {{n}} to {{max}} characters",
});
const NO_OFFER = defineTable("prompt:make-file.NO_OFFER", {
  no_report:
    "No offer: {{message}} When the analyst asked for a DOCX, that asks for the simpledoc too: put the material into it, then call make_file again. Otherwise tell the analyst that in one line, put nothing into the simpledoc unasked, and do not call make_file again this turn.",
  no_box:
    "No offer: {{message}} Tell the analyst that in one line. Do not call make_file again this turn.",
  no_outline:
    "No offer: slides need their outline. Call make_file again with `outline`: one row per slide after the cover, in the order agreed, each with its title (the slide's point as a sentence) and `from` (the answer numbers and simpledoc part titles it is made from).",
  other: "No offer: {{message}}",
  bad_reference:
    "No card was made: {{problems}}. {{answers}} {{parts}} Call make_file again with these.",
  ref_answer: "slide {{slide}} names answer {{n}}",
  ref_part: "slide {{slide}} names the simpledoc part {{part}}",
  ref_untitled: "slide {{slide}} has no title",
  ref_change_answer: "change {{change}} names answer {{n}}",
  ref_change_part: "change {{change}} names the simpledoc part {{part}}",
  ref_file: "slide {{slide}} names the file {{file}}, which this workspace does not have",
  ref_change_file: "change {{change}} names the file {{file}}, which this workspace does not have",
  files_list: "The workspace's files: {{list}}.",
  files_none: "This workspace has no files.",
  answers_list: "This chat has answers 1–{{count}}: {{list}}.",
  answers_none: "This chat has no answers yet.",
  answer_to_come:
    "The answer you are writing now, in this turn, can be named as answer {{n}}: a row that names it is made from it once it is written.",
  answer_item: "{{n}} {{label}}",
  parts_list: "The simpledoc's parts: {{list}}.",
  parts_zero: "The simpledoc has no parts yet.",
  parts_none: "This chat has no simpledoc.",
  bad_file:
    "No card was made: {{file}} is not a deck in this workspace. {{decks}} Call make_file again with one of these as the edit's fileId.",
  decks_list: "The decks this chat made: {{list}}.",
  deck_item: "{{address}} {{title}}, made {{when}}",
  decks_none: "This chat has made no deck yet.",
  bad_change: "No card was made: {{problems}}. Call make_file again with these fixed.",
  change_file: "the edit names no file",
  change_none: "the edit names no change and no new title",
  change_kind: "change {{n}} has the kind {{kind}}; the kinds are change, add, remove and move",
  change_to:
    "change {{n}} moves slide {{slide}} but gives no place for it: `to` is its number once moved, 2 the first after the cover",
  change_slide: "change {{n}} names slide {{slide}}; a slide is a whole number, 1 the cover",
  change_words: "change {{n}} says nothing to do",
});

type OfferWords = ReturnType<typeof OFFER_LINE>;
type NoOfferWords = ReturnType<typeof NO_OFFER>;

/** A card's address as Moe names it. (C1 adds the shared address helpers beside documentUrl; this is the same form.) */
const offerAddress = (offerId: string) => `offer://${offerId}`;

/** A row's or change's words in the result, cut so a 39-row card stays readable (the card itself keeps them whole). */
const clip = (s: string, max: number) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/** "2", "2, 5", "2–40": numbers as one short list, runs as ranges. */
function runs(ns: number[]): string {
  const sorted = [...new Set(ns)].sort((a, z) => a - z);
  const out: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j]! + 1) j++;
    out.push(j > i ? `${sorted[i]}–${sorted[j]}` : String(sorted[i]));
    i = j + 1;
  }
  return out.join(", ");
}

/** What was cut, one line per kind: the slides or changes it applies to listed once, as runs. */
function notesWords(notes: CutNote[], t: OfferWords): string[] {
  const out: string[] = [];
  const at = (of: CutNote["of"]) => notes.filter((n) => n.of === of);
  for (const n of notes)
    if (n.of === "field") out.push(fill(t.note_field, { field: n.field, max: String(n.max) }));
    else if (n.of === "title")
      out.push(fill(t.note_field, { field: "new title", max: String(n.max) }));
  const bySlide = [
    ["row_title", t.note_row_title],
    ["row_answers", t.note_row_answers],
    ["row_parts", t.note_row_parts],
    ["row_section", t.note_row_section],
  ] as const;
  for (const [of, words] of bySlide) {
    const hit = at(of) as Extract<CutNote, { slide: number }>[];
    if (hit.length)
      out.push(fill(words, { slides: runs(hit.map((n) => n.slide)), max: String(hit[0]!.max) }));
  }
  const byChange = [
    ["change_words", t.note_change_words],
    ["headline", t.note_headline],
  ] as const;
  for (const [of, words] of byChange) {
    const hit = at(of) as Extract<CutNote, { n: number }>[];
    if (hit.length)
      out.push(fill(words, { n: runs(hit.map((n) => n.n)), max: String(hit[0]!.max) }));
  }
  return out;
}

function changeWords(c: DeckChange, t: OfferWords): string {
  const slide = String(c.slide);
  const words = quoted(c.kind === "add" && c.headline ? c.headline : c.change, 100);
  if (c.kind === "remove") return fill(t.remove_row, { slide });
  const add = c.kind === "add";
  // A new slide, or a change naming its material, as the card shows it (C3b): what it is made from, and its flag when
  // nothing is behind it.
  if (!c.fromLabel) return fill(add ? t.add_row : t.change_row, { slide, words });
  const [flagged, from] = add
    ? [t.add_row_flagged, t.add_row_from]
    : [t.change_row_flagged, t.change_row_from];
  return fill(c.flag ? flagged : from, {
    slide,
    words,
    from: clip(c.fromLabel, 160),
    // The card's line ends the list with its own stop.
    flag: clip(c.flag ?? "", 160).replace(/[.\s]+$/, ""),
  });
}

/** What the card's result adds to the card itself: the reader, what was left off or cut, said to Moe. */
type OfferMore = {
  reader?: string;
  /** 28 Nov: the reader this call named, when the card kept the analyst's own instead (carriedHints). */
  readerNamed?: string;
  cutRows?: OutlineRead["cut"] | null;
  cutChanges?: DeckChange[];
  notes?: CutNote[];
};

/**
 * A deck type Moe named that is not the card's: the card keeps its own and shows his as a suggestion, and he is told so
 * (20 Nov: the type changed after research with no word to the analyst). No line when the card shows no suggestion.
 */
function suggestedLine(offer: FileOffer, t: OfferWords): string[] {
  const name = (id: string | undefined) => offer.deckTypes?.find((d) => d.id === id)?.name;
  const kept = name(offer.deckType);
  const suggested = name(offer.deckTypeSuggested);
  // Looks (S4): the same for a look Moe named that the card did not take.
  const lookName = (id: string | undefined) => offer.looks?.find((l) => l.id === id)?.name;
  const keptLook = lookName(offer.look);
  const suggestedLook = lookName(offer.lookSuggested);
  return [
    ...(kept && suggested ? [fill(t.type_suggested, { kept, suggested })] : []),
    ...(keptLook && suggestedLook
      ? [fill(t.look_suggested, { kept: keptLook, suggested: suggestedLook })]
      : []),
    ...templateLookLine(offer, t),
  ];
}

/**
 * Looks S7: when the card suggests (S4's `lookSuggested`) or shows a look read from the analyst's own template (a
 * workspace look, `ws-<uuid>`), Moe is told so in one line.
 */
function templateLookLine(offer: FileOffer, t: OfferWords): string[] {
  // A card whose template code read this turn says what was applied instead (templateLines).
  if ((offer as { template?: TemplateUse }).template) return [];
  const id = [offer.lookSuggested, offer.look].find(isWorkspaceLookId);
  const look = id ? offer.looks?.find((l) => l.id === id)?.name : undefined;
  return look && t.template_look?.trim() ? [fill(t.template_look, { look })] : [];
}

/**
 * Looks S7 (walk 26 Nov): what of the analyst's template this card applies, from what code read (template-in-chat.ts):
 * the look on the card or only suggested, read just now or before, the faces shown on screen, the colours made
 * readable, the logo. Moe says only this. No lines when no template was in play.
 */
export function templateLines(
  offer: FileOffer,
  use: TemplateUse | undefined,
  t: OfferWords
): string[] {
  if (!use || !offer.outline?.length || offer.edit) return [];
  if (use.kind === "none") return [t.template_none];
  if (use.kind === "unread")
    return [fill(t.template_unread, { file: quoted(use.file), why: use.why })];
  const look = quoted(use.name);
  if (offer.look !== use.lookId) {
    const kept = offer.looks?.find((l) => l.id === offer.look)?.name ?? offer.look ?? "";
    return [fill(t.template_not_applied, { look, kept: quoted(kept) })];
  }
  return [
    fill(t.template_applied, { look }),
    ...(use.imported && use.file ? [fill(t.template_imported, { file: quoted(use.file) })] : []),
    ...(use.fontsShown === null
      ? []
      : use.fontsShown.length
        ? [fill(t.template_fonts, { fonts: use.fontsShown.join(" and ") })]
        : [t.template_fonts_kept]),
    ...(use.coloursAdjusted
      ? [fill(t.template_colours, { count: String(use.coloursAdjusted) })]
      : []),
    use.logo ? t.template_logo : t.template_no_logo,
    t.template_say,
  ];
}

/** The outline card as it renders: its address, title, count and reader, then every row with its From and flag. */
function cardHead(offer: FileOffer, t: OfferWords, more: OfferMore): string {
  const rows = offer.outline ?? [];
  const added = addedOf(offer);
  const slide = slideOf(added);
  const count = String(added?.total ?? rows.length + 1);
  const head = fill(more.reader ? t.card_reader : t.card, {
    address: offerAddress(offer.offerId),
    title: quoted(offer.title ?? offer.documentTitle),
    count,
    reader: more.reader ?? "",
  });
  const extra = added
    ? [fill(t.card_added, { count, added: added.what, pages: added.pages.join(", ") })]
    : [];
  const thesis = offer.thesis ? [fill(t.thesis, { thesis: quoted(offer.thesis, 300) })] : [];
  const type = suggestedLine(offer, t);
  // The rows that kept a signed-off title in place of the one this call wrote (23 Nov).
  const retitled = rows.flatMap((r, i) => (r.retitled ? [slide(i)] : []));
  if (retitled.length) type.push(fill(t.kept_titles, { slides: retitled.join(", ") }));
  // 28 Nov: the titles the analyst wrote themselves, and their reader, are facts Moe is told, not left to his memory.
  const typed = rows.flatMap((r, i) => (r.typed ? [slide(i)] : []));
  if (typed.length) type.push(fill(t.typed_titles, { slides: typed.join(", ") }));
  // Live walk C5: the card's own note under each of those rows (code's words), so Moe never says otherwise.
  rows.forEach((r, i) => {
    if (r.typed && r.note?.trim())
      type.push(fill(t.typed_note, { slide: slide(i), note: clip(r.note, 300) }));
  });
  if (more.reader && more.readerNamed)
    type.push(
      fill(t.reader_kept, { reader: quoted(more.reader), named: quoted(more.readerNamed) })
    );
  const lines = rows.map((r, i) =>
    fill(r.flag ? t.row_flagged : t.row, {
      slide: slide(i),
      title: quoted(r.title, 100),
      from: clip(r.fromLabel, 160),
      flag: clip(r.flag ?? "", 160),
    })
  );
  const cut = more.cutRows;
  const left = cut?.count
    ? [
        fill(t.cut_rows, {
          count: String(cut.count),
          rows: [
            ...cut.rows.map((r) => `${r.slide} ${quoted(r.title, 60)}`),
            ...(cut.count > cut.rows.length ? ["…"] : []),
          ].join(", "),
        }),
      ]
    : [];
  return [head, ...extra, ...thesis, ...type, ...lines, ...left].join("\n");
}

/**
 * Walk 5 Dec: the pages the maker adds to a new deck's card (deck-split.ts addedPages, on the card's own ceiling
 * `deckMax`, as the card counts them); null when it adds none, or for a change card.
 */
const addedOf = (offer: FileOffer) =>
  offer.edit ? null : addedPages(offer.outline ?? [], offer.deckMax, !!offer.sectionsAsked);

/** A row's slide as the card numbers it: the cover is 1, and a long deck's openers take their own pages. */
const slideOf =
  (added: { rows: readonly number[] } | null) =>
  (i: number): string =>
    String(added?.rows[i] ?? i + 2);

/** The change card as it renders: its address, the file and its name, then every change in order. */
function changeHead(offer: FileOffer, t: OfferWords, more: OfferMore): string {
  const e = offer.edit!;
  const changes = [
    ...e.changes.map((c) => changeWords(c, t)),
    ...(e.title ? [fill(t.retitle_row, { title: quoted(e.title) })] : []),
  ];
  // Anything on the card that waits: the card shows no button, so the head names none (change_card_waits says so).
  const held = e.changes.some((c) => (c.kind === "add" ? c.flag : c.waits));
  const head = fill(held ? t.change_card_held : t.change_card, {
    address: offerAddress(offer.offerId),
    file: documentUrl(e.fileId),
    title: quoted(offer.documentTitle),
    changes: changes.join("; "),
  });
  const cut = more.cutChanges ?? [];
  return cut.length
    ? `${head} ${fill(t.cut_changes, {
        max: String(MAX_CHANGES),
        count: String(cut.length),
        changes: cut
          .slice(0, 10)
          .map((c) => changeWords(c, t))
          .concat(cut.length > 10 ? ["…"] : [])
          .join("; "),
      })}`
    : head;
}

/** The offer as make_file gets it: with `toCome` when its rows name the answer still being written (PlacedOffer). */
type OfferIn = FileOffer & { toCome?: number };

/**
 * What waits on the answer still being written (the card's `toCome`, its number-to-be): each outline row and each new
 * or changed slide that names it, with the parts it names by their headings, exactly as named, or the answer as a
 * whole. Null when nothing names it.
 */
function needsLine(offer: OfferIn, t: OfferWords): string | null {
  const n = offer.toCome;
  if (!n) return null;
  const what = (from: OutlineIn["from"] | undefined) =>
    [
      ...(from?.answerParts ?? [])
        .filter((p) => p.answer === n)
        .map((p) => fill(t.needs_part, { part: p.part.trim() })),
      ...(from?.answers?.includes(n) ? [t.needs_whole] : []),
    ].join(t.needs_joiner);
  const slide = slideOf(addedOf(offer));
  const items = [
    ...(offer.outline ?? []).flatMap((r, i) =>
      namesAnswer(r.from, n) ? [fill(t.needs_row, { slide: slide(i), what: what(r.from) })] : []
    ),
    ...(offer.edit?.changes ?? []).flatMap((c) =>
      c.kind !== "remove" && namesAnswer(c.from, n)
        ? [
            fill(c.kind === "add" ? t.needs_add : t.needs_change, {
              slide: String(c.slide),
              what: what(c.from),
            }),
          ]
        : []
    ),
  ];
  return items.length ? fill(t.needs, { items: items.join("; ") }) : null;
}

/**
 * Each part of the answer still being written that the card waits on, checked against what Moe has written beside his
 * calls so far this turn (`written`), as Start will read it: found, or not yet under a heading, with the headings he
 * did write. Null when the card waits on no part, or nothing was passed to check against. Advice only, never a refusal:
 * writing the part after the call, in the last message, is a way that works (walk 10 Nov, round bcb27fd6).
 */
export function writtenLine(
  offer: OfferIn,
  written: readonly string[] | undefined,
  t: OfferWords = OFFER_LINE()
): string | null {
  const n = offer.toCome;
  if (!n || !written) return null;
  // Each named part, said as needsLine says it: "slide 6, the part headed “Growth drivers”".
  const at = (from: OutlineIn["from"] | undefined, said: (what: string) => string) =>
    (from?.answerParts ?? [])
      .filter((p) => p.answer === n && p.part.trim())
      .map((p) => ({
        part: p.part.trim(),
        said: said(fill(t.needs_part, { part: p.part.trim() })),
      }));
  const slide = slideOf(addedOf(offer));
  const named = [
    ...(offer.outline ?? []).flatMap((r, i) =>
      at(r.from, (what) => fill(t.needs_row, { slide: slide(i), what }))
    ),
    ...(offer.edit?.changes ?? []).flatMap((c) =>
      c.kind === "remove"
        ? []
        : at(c.from, (what) =>
            fill(c.kind === "add" ? t.needs_add : t.needs_change, { slide: String(c.slide), what })
          )
    ),
  ];
  if (!named.length) return null;
  const check = awaitedWritten(
    named.map((x) => x.part),
    written
  );
  const items = (parts: string[]) =>
    named
      .filter((x) => parts.includes(x.part))
      .map((x) => x.said)
      .join("; ");
  const lines: string[] = [];
  if (check.found.length) lines.push(fill(t.written_found, { items: items(check.found) }));
  if (check.missing.length)
    lines.push(
      fill(t.written_missing, {
        items: items(check.missing),
        headings: check.headings.length
          ? fill(t.written_headings, {
              list: check.headings
                .slice(0, 20)
                .map((h) => quoted(h, 80))
                .join(", "),
            })
          : t.written_none,
      })
    );
  return lines.join(" ");
}

/** The headings of the answer still being written that the card's rows and changes name, once each, in order. */
function awaitedParts(offer: OfferIn): string[] {
  const n = offer.toCome;
  if (!n) return [];
  const froms = [
    ...(offer.outline ?? []).map((r) => r.from),
    ...(offer.edit?.changes ?? []).flatMap((c) => (c.kind === "remove" ? [] : [c.from])),
  ];
  const parts = froms.flatMap((f) =>
    (f?.answerParts ?? []).filter((p) => p.answer === n).map((p) => p.part.trim())
  );
  return [...new Set(parts.filter(Boolean))];
}

/** The card's button, as the card labels it: a change card's by its changes, a new file's by its format. */
function cardButton(offer: FileOffer): string {
  return buttonOf(
    offer.format,
    offer.edit ? offer.edit.changes.map((c) => c.kind ?? "change") : null
  );
}

export function offerLine(offer: OfferIn, more: OfferMore = {}): string {
  const t = OFFER_LINE();
  const chat = offer.documentId === null || offer.format === "xlsx";
  const what = !chat
    ? // An XLSX workbook is always of the chat (`chat` above), so a document's file is slides or DOCX.
      t[offer.format === "pptx" ? "what_report_pptx" : "what_report_docx"]
    : offer.format === "pptx"
      ? t.what_chat_pptx
      : t.what_chat_xlsx;
  const title = quoted(offer.documentTitle);
  // A deck's outline card and a change card: the card as it renders (C3). Other files: the line they always had.
  const head = offer.edit
    ? changeHead(offer, t, more)
    : offer.outline?.length
      ? cardHead(offer, t, more)
      : offer.units
        ? fill(t.head_units, { what, title, units: offer.units })
        : fill(t.head, { what, title });
  const notes = more.notes?.length
    ? [fill(t.note, { notes: notesWords(more.notes, t).join("; ") })]
    : [];
  const sep = offer.edit || offer.outline?.length ? "\n" : " ";
  if (offer.blocked)
    return `${head}${sep}${[...notes, fill(t.blocked, { reason: offer.blocked.text })].join(" ")}`;
  const parts: string[] = [...notes];
  if (!chat && offer.partsWithMaterial < offer.partsTotal)
    parts.push(
      fill(t.to_come, {
        missing: String(offer.partsTotal - offer.partsWithMaterial),
        total: String(offer.partsTotal),
      })
    );
  // A plain line on the offer (more slides asked than a set holds, Moe's assumption): Moe says it plainly.
  const note = [offer.limit?.text, offer.note].filter(Boolean).join(" ");
  if (note) parts.push(fill(t.thin, { note }));
  // A first outline awaiting sign-off: its empty rows carry no flag, and the card's link is the sign-off (S6).
  const first = !!offer.firstOutline && !!offer.outline?.length;
  if (first) parts.push(fill(t.first, { button: t.first_button }));
  // Rows with nothing to draw on yet: Make slides waits for them, and Moe says so.
  const added = addedOf(offer);
  const flagged = (offer.outline ?? []).flatMap((r, i) => (r.flag ? [slideOf(added)(i)] : []));
  if (flagged.length)
    parts.push(
      fill(t.flagged, {
        count: String(flagged.length),
        total: String(added?.total ?? (offer.outline?.length ?? 0) + 1),
        slides: flagged.join(", "),
      })
    );
  // A change card's new slides, and changes naming their material, with nothing to draw on yet: its button waits for
  // them too (C3b).
  const changes = offer.edit?.changes ?? [];
  const waiting = changes.filter((c) => c.kind === "add" && c.flag);
  // Each slide named once, in order (walk 8 Dec: 14 new slides after 11 read "after 11, 11, 11…").
  const slidesOf = (cs: typeof changes) =>
    listWords([...new Set(cs.map((c) => c.slide))].sort((a, z) => a - z));
  if (waiting.length)
    parts.push(
      fill(waiting.length === 1 ? t.change_flagged_one : t.change_flagged, {
        slides: slidesOf(waiting),
      })
    );
  const held = changes.filter((c) => c.kind !== "add" && c.waits);
  if (held.length) parts.push(fill(t.slide_flagged, { slides: slidesOf(held) }));
  if (waiting.length || held.length) parts.push(t.change_card_waits);
  // The rows and changes that wait on the answer Moe is writing: what Start will read from it (5 Nov).
  const needs = needsLine(offer, t);
  if (needs) parts.push(needs);
  // chat-copy-1: a change card that waits shows no button (change-offer.tsx), so Moe is not told of one.
  if (!first && !waiting.length && !held.length)
    parts.push(fill(t.start, { button: cardButton(offer) }));
  // The counts are the file's own: Moe states them as given, never "each with its source" when some have none.
  if (!chat && offer.units) parts.push(t.counts);
  return `${head}${sep}${parts.join(" ")}`;
}

/** No card: the references that did not resolve, and the answers and parts a row can name instead (C3). */
function badReference(fix: ReferenceFix, t: NoOfferWords): string {
  const problems = fix.problems.map((p) => {
    const slide = String(p.slide);
    // A change card's new slide is named by its change, as bad_change names them (C3b).
    if (p.change !== undefined && p.of !== "untitled") {
      const change = String(p.change);
      return p.of === "answer"
        ? fill(t.ref_change_answer, { change, n: String(p.n) })
        : p.of === "file"
          ? fill(t.ref_change_file, { change, file: quoted(p.file, 80) })
          : fill(t.ref_change_part, { change, part: quoted(p.part, 80) });
    }
    if (p.of === "answer") return fill(t.ref_answer, { slide, n: String(p.n) });
    if (p.of === "part") return fill(t.ref_part, { slide, part: quoted(p.part, 80) });
    if (p.of === "file") return fill(t.ref_file, { slide, file: quoted(p.file, 80) });
    return fill(t.ref_untitled, { slide });
  });
  const answers = fix.answerCount
    ? fill(t.answers_list, {
        count: String(fix.answerCount),
        list: fix.answers
          .map((a) => fill(t.answer_item, { n: String(a.n), label: quoted(a.label) }))
          .join(", "),
      })
    : t.answers_none;
  // The answer this turn is writing can be named too, by its number-to-be (write, then offer).
  const toCome = fix.toCome ? ` ${fill(t.answer_to_come, { n: String(fix.toCome) })}` : "";
  const parts =
    fix.parts === null
      ? t.parts_none
      : fix.parts.length
        ? fill(t.parts_list, {
            list: fix.parts
              .slice(0, 30)
              .map((p) => quoted(p, 80))
              .join(", "),
          })
        : t.parts_zero;
  // The workspace's files, when a row names one it does not have (Phase 1 S3).
  const files = fix.problems.some((p) => p.of === "file")
    ? ` ${
        fix.files?.length
          ? fill(t.files_list, { list: fix.files.map((f) => quoted(f, 80)).join(", ") })
          : t.files_none
      }`
    : "";
  return fill(t.bad_reference, {
    problems: problems.join("; "),
    answers: answers + toCome,
    parts: parts + files,
  });
}

/** No card: the file named is not a deck of this workspace; the chat's decks, by address. */
function badFile(fix: DeckFileFix, t: NoOfferWords): string {
  const decks = fix.decks.length
    ? fill(t.decks_list, {
        list: fix.decks
          .map((d) =>
            fill(t.deck_item, {
              address: documentUrl(d.fileId),
              title: quoted(d.title),
              when: d.madeAt ?? "",
            })
          )
          .join("; "),
      })
    : t.decks_none;
  return fill(t.bad_file, { file: quoted(fix.fileId, 80), decks });
}

/** No card: what in the change can't be one, by its place in Moe's list. */
function badChange(problems: DeckEditProblem[], t: NoOfferWords): string {
  const said = problems.map((p) => {
    switch (p.of) {
      case "file":
        return t.change_file;
      case "none":
        return t.change_none;
      case "kind":
        return fill(t.change_kind, { n: String(p.n), kind: quoted(p.kind, 40) });
      case "slide":
        return fill(t.change_slide, { n: String(p.n), slide: quoted(p.slide, 40) });
      case "words":
        return fill(t.change_words, { n: String(p.n) });
      case "to":
        return fill(t.change_to, { n: String(p.n), slide: String(p.slide) });
    }
  });
  return fill(t.bad_change, { problems: said.join("; ") });
}

/** The card's counts for the turn's facts: a new deck's rows plus the cover, or a change card's changes by kind. */
function factOf(offer: FileOffer): OfferedFact {
  const e = offer.edit;
  const count = (k: NonNullable<DeckChange["kind"]>) =>
    e ? e.changes.filter((c) => (c.kind ?? "change") === k).length : 0;
  return {
    format: offer.format,
    slides: offer.outline?.length ? offer.outline.length + 1 : null,
    change: e
      ? {
          title: offer.documentTitle,
          changed: count("change"),
          added: count("add"),
          removed: count("remove"),
          retitled: !!e.title,
        }
      : null,
  };
}

/** The reader a deck card holds (its one-option `reader` question, lib/file-jobs.ts chatSlidesQuestions). */
const readerOf = (offer: FileOffer): string | null =>
  (offer.questions ?? []).find((q) => q.id === "reader")?.picked ?? null;

export function makeFileTool(
  deps: MakeFileDeps
): (args: unknown, written?: readonly string[]) => Promise<MakeFileResult> {
  // `written`: what Moe has written beside his calls so far this turn (run.ts), to check the parts a card waits on.
  return async (args, written) => {
    const raw = (args ?? {}) as { format?: unknown } & Record<string, unknown>;
    const format = fileFormatSchema.safeParse(raw.format);
    const request = requestOf(args);
    const call = readCall(raw);
    const hints = call.hints;
    // A change that can't be a card (an unknown kind, no slide, no words, no file): no card, and Moe is told what to
    // fix, in the same round (C3).
    if (call.edit?.problems.length)
      return { text: badChange(call.edit.problems, NO_OFFER()), segment: null };
    // A title alone does not make the file slides: an Excel or DOCX request may carry one too (it is not read there).
    const slideHints = !!hints && (hints.edit || hints.outline || hints.reader);
    // A new deck is made only from an outline the analyst can see and change first: without one, no offer, and Moe is
    // told to send it (prompt:make-file.NO_OFFER no_outline).
    const asksSlides =
      (format.success && format.data === "pptx") || (!format.success && slideHints);
    if (asksSlides && !hints?.edit && !hints?.outline)
      return { text: NO_OFFER().no_outline, segment: null };
    const out = hints
      ? await deps.offer(
          hints.edit ? "pptx" : format.success ? format.data : slideHints ? "pptx" : undefined,
          request,
          hints
        )
      : await deps.offer(format.success ? format.data : undefined, request);
    if ("message" in out) {
      const { error, fix } = out as NoOffer;
      const t = NO_OFFER();
      // A reference that names nothing that exists: no card, and the lists Moe fixes the call with (C3).
      if (fix?.of === "reference") return { text: badReference(fix, t), segment: null };
      if (fix?.of === "file") return { text: badFile(fix, t), segment: null };
      // Slides were suggested or asked for with no outline: Moe is told to send the one it agreed.
      if (error === "outline_needed") return { text: t.no_outline, segment: null };
      return {
        text: fill(error === "no_report" ? t.no_report : error === "no_box" ? t.no_box : t.other, {
          message: out.message,
        }),
        segment: null,
      };
    }
    // The parts of the answer being written that the card waits on: the same card asked again (a correction round)
    // waits on them too.
    const awaits = awaitedParts(out);
    // Each of those parts as Start will read it from what is written so far (walk 10 Nov): said now, while Moe can fix it.
    const checked = writtenLine(out, written);
    const check = checked
      ? `
${checked}`
      : "";
    // The same card as the chat's open one (lib/file-jobs.ts placeOffer): no second card. The new answer carries a
    // pointer to the open card (never a second copy of it), and Moe is told where the card is and what its button says.
    if (out.same && !deps.takeBack?.(out.offerId))
      return {
        text:
          [
            fill(OFFER_LINE().same, {
              address: offerAddress(out.offerId),
              button: cardButton(out),
            }),
            ...suggestedLine(out, OFFER_LINE()),
            ...templateLines(out, out.template, OFFER_LINE()),
          ].join("\n") + check,
        segment: null,
        pointer: { type: "offer_pointer", offerId: out.offerId },
        fact: { ...factOf(out), stillOpen: true },
        ...(awaits.length ? { awaits } : {}),
      };
    // A new card that replaced one the analyst had changed (S6): Moe is told, never replacing their work unseen.
    const replaced = out.replacesEdited
      ? `\n${fill(OFFER_LINE().replaces_edited, { address: offerAddress(out.replacesEdited) })}`
      : "";
    return {
      text:
        offerLine(out, {
          // The reader as the card holds it (the one kept from the card it replaced, when this call passed none).
          ...((readerOf(out) ?? hints?.reader)
            ? { reader: (readerOf(out) ?? hints?.reader)! }
            : {}),
          // 28 Nov: the reader this call named, when the card kept the analyst's own over it.
          ...(hints?.reader &&
          readerOf(out) &&
          readerOf(out) !== hints.reader.replace(/\s+/g, " ").trim()
            ? { readerNamed: hints.reader }
            : {}),
          cutRows: call.cutRows,
          cutChanges: call.cutChanges,
          notes: call.notes,
        }) +
        check +
        replaced +
        templateLines(out, out.template, OFFER_LINE())
          .map((l) => `\n${l}`)
          .join(""),
      segment: { type: "file_offer", offerId: out.offerId },
      fact: factOf(out),
      ...(awaits.length ? { awaits } : {}),
    };
  };
}
