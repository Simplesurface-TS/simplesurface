/**
 * The lead line (LEAD-CONTRACT.md §1, §2): what Moe says under a filed answer besides where it went — at most one
 * nudge and 0–2 next questions. The filing call proposes them (one structured part of its reply); this module checks
 * each proposal against the workspace and applies the nudge budget in code. Nothing here calls a model.
 *
 * Budget: at most one nudge per answer. Nudges (next questions are not nudges) at most once per four answers. A
 * declined nudge of the same kind and subject never returns in the thread. Silent while a question is pending, on a
 * detour kept in the chat, when the answer found nothing, after a short follow-up (under 8 words), and while
 * exploring.
 *
 * Never a file: a file is offered only when the analyst asks for one (Moe's make_file tool). `make_file` records
 * and `report_reoffer` records from older threads stay readable (nothing is filed or offered after an answer by
 * itself any more: the analyst asks).
 */
import { z } from "zod";
import { type Nudge, type NudgeKind, type NudgeRecord } from "@simplesurface/shared";
import type { BriefingFile, ReportFacts } from "../briefing.js";
import { textOf, type ThreadMessage } from "../update/material.js";
import { defineNumber } from "../../moe-content/store.js";
import { defineRegexRule } from "../../moe-content/rules.js";

/** Nudges other than next questions: at most one per this many answers. */
const NUDGE_EVERY = 4;
/** A question shorter than this is a quick follow-up: Moe stays quiet. */
const SHORT_FOLLOW_UP_WORDS = 8;

const THREAD_CHARS = 6_000;

/** The newest answer's closing lines kept: where an answer puts its recommended next step. */
const LATEST_TAIL_CHARS = 700;

// --- content/quickwins: the lead's numbers are settings (setting:lead.*) and its make/change tests rules
// (rule:lead.*); today's are the defaults. `next_max_words` is new: 0 (the default) is no cap, as today. ---
const nudgeEvery = defineNumber("setting:lead.nudge_every", NUDGE_EVERY);
const shortFollowUpWords = defineNumber(
  "setting:lead.short_follow_up_words",
  SHORT_FOLLOW_UP_WORDS
);
const digestQuestionChars = defineNumber("setting:lead.digest_question_chars", 300);
const digestAnswerChars = defineNumber("setting:lead.digest_answer_chars", 500);
const digestLatestTailChars = defineNumber(
  "setting:lead.digest_latest_tail_chars",
  LATEST_TAIL_CHARS
);
const nextSlice = defineNumber("setting:lead.next_slice", 6);
const nextKept = defineNumber("setting:lead.next_kept", 2);
const nextMaxWords = defineNumber("setting:lead.next_max_words", 0);
const nudgeChars = defineNumber("setting:lead.nudge_chars", 300);

/**
 * The chat so far, short: each question and the first lines of its answer. The newest answer is marked, and kept with
 * its closing lines as well as its opening, because that is where it recommends what to do next. The lead
 * (`keep: "newest"`) reads what the analyst asked last, so a long chat keeps its newest turns.
 */
export function threadDigest(
  messages: ThreadMessage[],
  opts: { maxChars?: number; keep?: "oldest" | "newest" } = {}
): string {
  const max = opts.maxChars ?? THREAD_CHARS;
  const qChars = digestQuestionChars();
  const aChars = digestAnswerChars();
  const tail = digestLatestTailChars();
  const ordered = [...messages].sort((a, b) => a.sequenceNum - b.sequenceNum);
  const latest = ordered.filter((m) => m.role !== "user" && textOf(m)).at(-1);
  if (opts.keep === "newest") ordered.reverse();
  const lines: string[] = [];
  let used = 0;
  for (const m of ordered) {
    const text = textOf(m);
    if (!text) continue;
    const flat = text.replace(/\s+/g, " ").trim();
    const line =
      m.role === "user"
        ? `Q: ${text.slice(0, qChars)}`
        : m === latest
          ? `A (the latest answer): ${
              flat.length > aChars + tail
                ? `${flat.slice(0, aChars)} [...] ${tail > 0 ? flat.slice(-tail) : ""}`
                : flat
            }`
          : `A: ${flat.slice(0, aChars)}`;
    if (used + line.length > max) break;
    lines.push(line);
    used += line.length;
  }
  if (opts.keep === "newest") lines.reverse();
  return lines.join("\n");
}

/* ───────────────────────── the filing call's lead reply ───────────────────────── */

const nextItem = z.union([
  z
    .string()
    .max(300)
    .transform((q) => ({ q, startsPart: null as string | null })),
  z.object({
    q: z.string().max(300),
    startsPart: z
      .string()
      .max(64)
      .nullish()
      .transform((v) => v ?? null),
  }),
]);

/** The lead fields of the filing planner's reply (update/prompts.ts plannerSystem("filing")). */
export const leadReplySchema = z.object({
  next: z.array(nextItem).nullish(),
  nudge: z
    .object({
      kind: z.string().max(40),
      text: z.string().max(400),
      subject: z.string().max(128),
      composer: z.string().max(500).nullish(),
    })
    .nullish(),
  foundNothing: z.boolean().nullish(),
});

export type NextQuestion = { q: string; startsPart: string | null };
export type RawNudge = { kind: string; text: string; subject: string; composer?: string | null };
export type LeadReply = { next: NextQuestion[]; nudge: RawNudge | null; foundNothing: boolean };
export const NO_LEAD: LeadReply = { next: [], nudge: null, foundNothing: false };

export function leadOf(reply: z.infer<typeof leadReplySchema>): LeadReply {
  return {
    next: (reply.next ?? [])
      .slice(0, nextSlice())
      .map((n) => ({ q: n.q, startsPart: n.startsPart })),
    nudge: reply.nudge ?? null,
    foundNothing: reply.foundNothing === true,
  };
}

/* ───────────────────────── checking what the model proposed ───────────────────────── */

/**
 * True when a question asks Moe to make or add something (a report, slides, a file, a part) instead of asking for
 * research: "Can you add this to the report?", "Draft the silicon-share slide next?". It reads what the question asks
 * Moe to do, so a research question that mentions slides, a presentation or a report ("How do suppliers price
 * presentation templates?") stays.
 */
const MAKING_DEFAULT =
  /^(?:(?:and |also |now |then |next |ok(?:ay)?,? |so )*)(?:(?:can|could|would|will|shall|should) (?:you|we|i)(?: please)?|(?:do )?you want me to|want me to|shall we|should we|let's|please)?\s*(?:make|create|build|draft|write up|write|add|put|turn|generate|produce|prepare|start|open|export|convert|save|send|share|insert|include|file|append|update)\b/i;
const CHANGING_DEFAULT =
  /^(?:should|shall|can|could|do we need to|does it need to)\b.*\b(?:be|get)\s+(?:corrected|added|updated|changed|fixed|filed|put|drafted|made|written|moved|removed|rewritten)\b/i;
const MAKING = defineRegexRule("rule:lead.MAKING", MAKING_DEFAULT);
const CHANGING = defineRegexRule("rule:lead.CHANGING", CHANGING_DEFAULT);
export function asksToMake(q: string): boolean {
  const t = q.trim();
  return MAKING().test(t) || CHANGING().test(t);
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

/**
 * 0–2 next questions: research questions (none asks Moe to make something), not asked already in the thread, each once.
 * A question over the word cap (setting:lead.next_max_words; 0 = none) is dropped, never cut: a chip with half a
 * question asks nothing.
 */
export function cleanNext(next: NextQuestion[], asked: string[]): NextQuestion[] {
  const seen = new Set(asked.map(norm));
  const out: NextQuestion[] = [];
  const kept = nextKept();
  const maxWords = nextMaxWords();
  for (const n of next) {
    const q = n.q.replace(/\s+/g, " ").trim();
    if (!q || asksToMake(q)) continue;
    if (maxWords > 0 && wordCount(q) > maxWords) continue;
    const k = norm(q);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ q, startsPart: n.startsPart });
    if (out.length === kept) break;
  }
  return out;
}

/**
 * The model's nudge, if it is literally true of this workspace: a file it names exists and Moe has not read it; a
 * thin part is empty; "unseen" needs three or more new blocks. Anything else is dropped.
 */
export function candidateNudge(
  raw: RawNudge | null,
  ctx: { files: BriefingFile[]; report: ReportFacts | null }
): Nudge | null {
  if (!raw) return null;
  const text = raw.text.replace(/\s+/g, " ").trim();
  if (!text || text.length > nudgeChars()) return null;
  const composer = (raw.composer ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
  const r = ctx.report;
  switch (raw.kind) {
    case "use_file": {
      // The model names the file as FILES shows it; its id is code's.
      const flat = (s: string) => s.replace(/"/g, "'").replace(/\s+/g, " ").trim();
      const name = flat(raw.subject.replace(/^"|"$/g, ""));
      const cut = name.endsWith("…") ? name.slice(0, -1) : null;
      const f = ctx.files.find(
        (x) =>
          x.documentId === name ||
          flat(x.name) === name ||
          (cut !== null && cut.length >= 20 && flat(x.name).startsWith(cut))
      );
      if (!f || f.readByMoe || f.documentId === r?.documentId) return null;
      return {
        kind: "use_file",
        text,
        subject: f.documentId,
        composer: { mentionDocumentId: f.documentId, text: composer },
        format: null,
      };
    }
    case "thin_part": {
      const p = r?.parts.find((x) => x.sid === raw.subject);
      if (!p || !p.empty || !composer.endsWith("?")) return null;
      return {
        kind: "thin_part",
        text,
        subject: p.sid,
        composer: { mentionDocumentId: null, text: composer },
        format: null,
      };
    }
    case "unseen":
      if (!r || r.unseen < 3) return null;
      return { kind: "unseen", text, subject: r.documentId, composer: null, format: null };
    default:
      return null;
  }
}

/* ───────────────────────── the budget ───────────────────────── */

const declined = (nudges: NudgeRecord[], kind: NudgeKind, subject: string) =>
  nudges.some((n) => n.kind === kind && n.subject === subject && n.outcome === "declined");

export type BudgetInput = {
  /** Answers in the thread so far, this one included. */
  answers: number;
  nudges: NudgeRecord[];
  exploring: boolean;
  /** This filing asks the analyst something (a figure clash, a detour). */
  questionPending: boolean;
  /** The analyst chose "Keep it in the chat" for the current detour. */
  keptInChat: boolean;
  /** The answer found nothing (the filing call says so). */
  foundNothing: boolean;
  /** The analyst's newest question; null when the filing has none (e.g. "Add to report"). */
  lastQuestion: string | null;
  /** In order of preference (the model's; never a file). */
  candidates: (Nudge | null)[];
};

/** The one nudge this answer may carry, or null. */
export function decideNudge(input: BudgetInput): Nudge | null {
  if (input.exploring || input.questionPending || input.keptInChat || input.foundNothing)
    return null;
  // A short follow-up ("and 2024?") stays quiet.
  const shortFollowUp =
    input.lastQuestion !== null && wordCount(input.lastQuestion) < shortFollowUpWords();
  const last = Math.max(-Infinity, ...input.nudges.map((n) => n.atAnswer));
  if (input.answers - last < nudgeEvery()) return null;
  for (const c of input.candidates) {
    // Never a file offer here: Moe offers a file only when the analyst asks for one.
    if (!c || c.kind === "report_reoffer" || c.kind === "make_file") continue;
    if (shortFollowUp) continue;
    if (declined(input.nudges, c.kind, c.subject)) continue;
    return c;
  }
  return null;
}

/** The thread's records with this nudge added as shown. */
export const recordShown = (
  nudges: NudgeRecord[],
  nudge: Nudge,
  answers: number
): NudgeRecord[] => [
  ...nudges,
  { kind: nudge.kind, subject: nudge.subject, atAnswer: answers, outcome: "shown" },
];

/** The analyst answered a nudge: its newest record takes the outcome. */
export function answerNudge(
  nudges: NudgeRecord[],
  nudge: Pick<Nudge, "kind" | "subject">,
  choice: "accepted" | "declined"
): NudgeRecord[] | "not_shown" | "already_answered" {
  let i = -1;
  nudges.forEach((n, k) => {
    if (n.kind === nudge.kind && n.subject === nudge.subject) i = k;
  });
  if (i < 0) return "not_shown";
  if (nudges[i]!.outcome !== "shown") return "already_answered";
  return nudges.map((n, k) => (k === i ? { ...n, outcome: choice } : n));
}
