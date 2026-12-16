/**
 * The chat kit (Joshua, 14 Oct), beside the document kits:
 *
 *   packages/shared/skills/chat/CHARACTER.md      who Moe is: the one character brief, loaded into every prompt that
 *                                                 writes text the analyst reads (characterBrief below)
 *   packages/shared/skills/chat/AGENT.md          the chat voice's role, under 150 words
 *   packages/shared/skills/chat/comms/SKILL.md    the lines around Moe's answer (start, round, sofar, outcome)
 *   packages/shared/skills/chat/format/SKILL.md   the layout of an answer in the chat: Moe writes by it (agent.ts
 *                                                 ANSWER FORMAT) and the voice re-flows an answer to it
 *
 * Found where the document kits are (document-agents/skills.ts skillsRoot) and read once per process, at load: a kit
 * that is missing or breaks the skill format throws before any model call, so a broken prompt never reaches a model.
 *
 * Each file is a content-store key (moe-content/store.ts): the file on disk is its default, and `chatKit()` parses the
 * four as the request's scope resolves them, once per version (derive). With an empty store that is the files as read.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSkill, type Skill } from "@simplesurface/shared/skills";
import { skillsRoot } from "../document-agents/skills.js";
import { defineText, derive } from "../moe-content/store.js";

/** In alphabetical order. */
type CommsMoment = "outcome" | "round" | "sofar" | "start";
const COMMS_MOMENTS: CommsMoment[] = ["outcome", "round", "sofar", "start"];
/**
 * Moments the voice no longer has (22 Oct: Moe writes the chips under its answer itself, chips.ts; 12 Nov: the
 * after-answer check went). A stored copy of the skill may still hold their paragraphs: they are left out, never added
 * to the moment before them.
 */
const RETIRED_MOMENTS = ["check", "replies", "suggest"];
const MOMENT_HEAD = new RegExp(`^(${[...COMMS_MOMENTS, ...RETIRED_MOMENTS].join("|")}):`);

export type ChatKit = {
  /** CHARACTER.md as written. Prompts take a slice of it (characterBrief), never a copy. */
  character: string;
  role: Skill;
  comms: Skill;
  format: Skill;
  /** The comms skill split by moment: each moment's own paragraphs, so a call carries one moment, never all. */
  moments: Record<CommsMoment, string>;
};

/**
 * The comms skill by moment: from a paragraph that opens with "<moment>:" to the next such paragraph. Every moment
 * must have one; a small model handed all five at once answers all five at once (gpt-oss-20b, 14 Oct).
 */
export function commsMoments(body: string): Record<CommsMoment, string> {
  const out: Partial<Record<CommsMoment, string>> = {};
  let current: CommsMoment | null = null;
  for (const raw of body.split(/\n\s*\n/)) {
    const block = raw.trim();
    if (!block) continue;
    const m = MOMENT_HEAD.exec(block);
    if (m) current = RETIRED_MOMENTS.includes(m[1]!) ? null : (m[1] as CommsMoment);
    if (!current) continue;
    out[current] = out[current] ? `${out[current]}\n\n${block}` : block;
  }
  const missing = COMMS_MOMENTS.filter((k) => !out[k]);
  if (missing.length)
    throw new Error(`The comms skill has no paragraph for: ${missing.join(", ")}`);
  return out as Record<CommsMoment, string>;
}

/** Which part of the character a prompt carries: Moe itself, the chat voice's lines, or a step that writes a document. */
export type CharacterSlice = "full" | "voice" | "makers";

/** The sections the slices are cut from; a CHARACTER.md without one throws at load. */
const CHARACTER_SECTIONS = [
  "What you care about, and why",
  "How you sound",
  "Uncertainty and disagreement",
  "Weak and good",
  "What stays hard",
] as const;
/** Asking before a large piece of work is Moe's own move in the chat; a step that writes a document comes after it. */
const ASKS_FIRST = "**The reader's decision.**";

/**
 * CHARACTER.md cut into the slices prompts load. `full` is the file (Moe's own brief, with what code checks). `voice`
 * is who Moe is and how Moe sounds, for the short lines around an answer. `makers` is the same character without the
 * ask-first paragraph and without the checks list, for the steps that write report text, slides and workbook notes:
 * their own prompts say what the step must return.
 */
export function characterSlices(text: string): Record<CharacterSlice, string> {
  const full = text.replace(/\r\n?/g, "\n").trim();
  const parts = full.split(/^## /m);
  const intro = parts.shift()!.trim();
  const section = new Map(parts.map((p) => [p.slice(0, p.indexOf("\n")).trim(), p]));
  const missing = CHARACTER_SECTIONS.filter((k) => !section.has(k));
  if (missing.length) throw new Error(`CHARACTER.md has no section for: ${missing.join(", ")}`);
  const pick = (k: (typeof CHARACTER_SECTIONS)[number]) => `## ${section.get(k)!.trim()}`;
  const care = pick("What you care about, and why")
    .split(/\n\s*\n/)
    .filter((p) => !p.startsWith(ASKS_FIRST))
    .join("\n\n");
  return {
    full,
    voice: [intro, pick("How you sound"), pick("Weak and good")].join("\n\n"),
    makers: [
      intro,
      care,
      pick("How you sound"),
      pick("Uncertainty and disagreement"),
      pick("Weak and good"),
    ].join("\n\n"),
  };
}

/** The kit's four files as text. */
type ChatKitTexts = { role: string; comms: string; format: string; character: string };

/** Reads the four files in `<root>/chat`. Throws when one is missing. */
function readChatKitTexts(root: string): ChatKitTexts {
  const dir = join(root, "chat");
  const read = (file: string): string => {
    try {
      return readFileSync(join(dir, file), "utf8");
    } catch {
      throw new Error(`No ${file} in ${dir}`);
    }
  };
  return {
    role: read("AGENT.md"),
    comms: read("comms/SKILL.md"),
    format: read("format/SKILL.md"),
    character: read("CHARACTER.md"),
  };
}

/** The kit from its four texts. Throws when a file breaks the skill format. */
function parseChatKit(t: ChatKitTexts): ChatKit {
  const files = {
    role: parseSkill(t.role),
    comms: parseSkill(t.comms, "comms"),
    format: parseSkill(t.format, "format"),
  };
  const broken = Object.entries(files).filter(([, s]) => s.problems.length);
  if (broken.length)
    throw new Error(
      `The chat kit's files break the format: ${broken
        .map(([k, s]) => `${k} (${s.problems.join("; ")})`)
        .join(", ")}`
    );
  characterSlices(t.character);
  return { ...files, character: t.character, moments: commsMoments(files.comms.body) };
}

/** Reads the kit in `<root>/chat`. Throws when a file is missing or breaks the skill format. */
export function readChatKit(root: string): ChatKit {
  return parseChatKit(readChatKitTexts(root));
}

function loadChatKitTexts(): ChatKitTexts {
  const root = skillsRoot();
  if (!root) throw new Error("The chat kit was not found (packages/shared/skills/chat)");
  return readChatKitTexts(root);
}

/** The files as read at load: the store's defaults. */
const DISK = loadChatKitTexts();
const KEYS = {
  role: "skill:chat/AGENT.md",
  comms: "skill:chat/comms/SKILL.md",
  format: "skill:chat/format/SKILL.md",
  character: "skill:chat/CHARACTER.md",
} as const;
const text = {
  role: defineText(KEYS.role, DISK.role),
  comms: defineText(KEYS.comms, DISK.comms),
  format: defineText(KEYS.format, DISK.format),
  character: defineText(KEYS.character, DISK.character),
};
const KIT_KEYS = Object.values(KEYS);

/** The chat kit in the request's scope: parsed once per version of its four files. */
export function chatKit(): ChatKit {
  return derive("chatKit", KIT_KEYS, () =>
    parseChatKit({
      role: text.role(),
      comms: text.comms(),
      format: text.format(),
      character: text.character(),
    })
  );
}

/** The chat kit as the repo has it, parsed at load (a broken kit throws here). Prompts read `chatKit()`. */
export const CHAT_KIT: ChatKit = parseChatKit(DISK);

/** The character brief for a prompt: the one source, CHARACTER.md, never a copy of it. */
export const characterBrief = (slice: CharacterSlice): string =>
  derive("characterSlices", [KEYS.character], () => characterSlices(text.character()))[slice];
