/**
 * Report review — Moe checks a PowerPoint the analyst has open and leaves its findings as slide comments.
 *
 * `POST /documents/:id/review` (routes/documents/review.ts) reads the last saved copy of the deck, picks the slides
 * worth checking and starts `runReview` in the background — the API runs with CPU always allocated, as Moe's streamed
 * runs already rely on. Progress and findings are ONE JSON object in the workspace's GCS prefix, rewritten after every
 * slide; the browser polls it and adds each finding to the open deck as a comment through the OnlyOffice bridge. One
 * writer (the runner) and one review per document keep this simple. Which findings the browser has put on the deck
 * lives in a second object beside it that only the browser's mark-posted call writes, because the runner rewrites the
 * review from its own in-memory copy. Deleting the workspace deletes both with the workspace's other objects
 * (lib/gcs-cleanup.ts). A review cut off by a restart (every deploy restarts the API)
 * resumes from the slides it had not reached.
 *
 * The engine is the open-model Moe in src/moe-next: DeepSeek V4 Pro researching with Exa, a model from another lab
 * checking every citation. Cost is settled once when the review ends, as one credit-ledger line.
 */
import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { readDeck, slidePassages, slideWords, type DeckSlide } from "../moe-next/deck.js";
import {
  REVIEWER,
  crossCheck,
  findingsFrom,
  issueComment,
  toCommentText,
  type ConsistencyIssue,
} from "../moe-next/review.js";
import { runAgentTurn } from "../moe-next/run.js";
import { chatJSON } from "../moe-next/llm.js";
import { providerKey } from "../moe-next/keys.js";
import type { AgentConfig } from "../moe-next/agent.js";
import { characterBrief } from "../moe-next/chat-kit.js";
import { withRLS } from "../db/with-rls.js";
import { recordAndSettleStandaloneUsage } from "./credits/metered-usage.js";
import { resolvePayer } from "./credits/payer.js";

const BUCKET_NAME = process.env.GCS_BUCKET_NAME || "GCS_BUCKET_NAME_NOT_SET";
/** Slides researched at once. The model host's own queue (moe-next/llm.ts) is shared across reviews. */
const PARALLEL = 6;
/** Slides with fewer words (dividers, contents, end pages) are not researched; the whole-deck check still reads them. */
export const MIN_WORDS = 25;
// Measured in the deck POC on the 70-slide Ammonia report (2026-09-12): 6–8¢ and 45–100 s per slide; the whole-deck
// check runs two passes of ~8¢ each.
const USD_PER_SLIDE = 0.075;
const USD_DECK_CHECK = 0.16;
/** A running review that has not saved for this long was cut off (the runner saves at least every minute). */
const STALE_MS = 10 * 60_000;

export type ReviewFinding = {
  id: string;
  /** 1-based slide number. */
  slide: number;
  /** "slide" = from that slide's research; "deck" = from the whole-deck consistency check. */
  kind: "slide" | "deck";
  label: string;
  /** The comment text, ready to post. */
  comment: string;
};

export type ReviewState = {
  documentId: string;
  workspaceId: string;
  userId: string;
  title: string;
  status: "running" | "done" | "failed";
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  slideCount: number;
  toReview: number[];
  reviewed: number[];
  failedSlides: number[];
  deckCheck: "running" | "done" | "failed";
  findings: ReviewFinding[];
  /** Ids of findings ever put on the deck as a comment — so a reload never re-posts one the analyst deleted. Read from
   * the side object (postedObjectKey) plus any ids older reviews saved here; never trust the runner's copy of it. */
  posted: string[];
  usd: number;
  credits?: number;
  error?: string;
};

const reviewObjectKey = (workspaceId: string, documentId: string) =>
  `workspaces/${workspaceId}/reviews/${documentId}.json`;
const postedObjectKey = (workspaceId: string, documentId: string) =>
  `workspaces/${workspaceId}/reviews/${documentId}.posted.json`;

async function getBucket() {
  const { Storage } = await import("@google-cloud/storage");
  return new Storage().bucket(BUCKET_NAME);
}

/** True when the model and search keys are configured (a review cannot run without them). */
export const reviewConfigured = () => !!(providerKey("fireworks") && providerKey("exa"));

export async function downloadDeck(storagePath: string): Promise<DeckSlide[]> {
  const [buf] = await (await getBucket()).file(storagePath).download();
  return readDeck(new Uint8Array(buf));
}

export const reviewableSlides = (slides: DeckSlide[]) =>
  slides.filter((s) => slideWords(s) >= MIN_WORDS).map((s) => s.n);

export function estimateReview(slidesToResearch: number) {
  return {
    usd: slidesToResearch * USD_PER_SLIDE + USD_DECK_CHECK,
    minutes: Math.ceil(slidesToResearch / PARALLEL) * 1.5 + 3,
  };
}

/** The saved review for a document. A "running" review that stopped saving was cut off, and is reported as such. */
export async function loadReview(
  workspaceId: string,
  documentId: string
): Promise<ReviewState | null> {
  const file = (await getBucket()).file(reviewObjectKey(workspaceId, documentId));
  const [exists] = await file.exists();
  if (!exists) return null;
  const [buf] = await file.download();
  const state = parseReviewJson(buf);
  const { ids } = await loadPostedIds(workspaceId, documentId);
  state.posted = unionIds(state.posted, ids);
  if (state.status === "running" && Date.now() - Date.parse(state.updatedAt) > STALE_MS) {
    return {
      ...state,
      status: "failed",
      error: "The review stopped before it finished. Start it again to check the remaining slides.",
    };
  }
  return state;
}

/** Parses a saved review, defaulting `posted` for reviews saved before that field existed. */
function parseReviewJson(buf: Buffer): ReviewState {
  const parsed = JSON.parse(buf.toString("utf8")) as Partial<ReviewState>;
  return { ...parsed, posted: parsed.posted ?? [] } as ReviewState;
}

async function saveReview(state: ReviewState) {
  await (await getBucket())
    .file(reviewObjectKey(state.workspaceId, state.documentId))
    .save(JSON.stringify(state), { contentType: "application/json", resumable: false });
}

const unionIds = (a: string[], b: string[]) => [...new Set([...a, ...b])];

/** The side object's ids and generation (0 when it doesn't exist yet, which GCS reads as "must not exist"). */
async function loadPostedIds(
  workspaceId: string,
  documentId: string
): Promise<{ ids: string[]; generation: number | string }> {
  const bucket = await getBucket();
  const path = postedObjectKey(workspaceId, documentId);
  try {
    const [metadata] = await bucket.file(path).getMetadata();
    const generation = metadata.generation ?? 0;
    const [buf] = await bucket.file(path, { generation }).download();
    const parsed = JSON.parse(buf.toString("utf8")) as { ids?: unknown };
    const ids = Array.isArray(parsed.ids)
      ? parsed.ids.filter((x): x is string => typeof x === "string")
      : [];
    return { ids, generation };
  } catch (err) {
    if ((err as { code?: number } | null)?.code === 404) return { ids: [], generation: 0 };
    throw err;
  }
}

/**
 * Marks findings as posted to the deck, so a reload never re-posts one the analyst deleted (the deck itself is not
 * the source of truth for "has this been shown", because a deleted comment simply isn't there any more).
 *
 * The ids live in their own object, which nothing else writes: the running review saves its in-memory copy of the
 * review every minute, so ids kept inside the review object were erased while a review ran. Here we read the side
 * object at a pinned generation, merge the new ids in, and write back only if that generation still matches — so two
 * tabs marking different findings at the same time both retry and land, instead of the second write erasing the
 * first. The list is additive and small (a few dozen ids), so a handful of retries is always enough.
 */
export async function markFindingsPosted(
  workspaceId: string,
  documentId: string,
  ids: string[]
): Promise<string[]> {
  const wanted = ids.filter(Boolean);
  const bucket = await getBucket();
  const review = bucket.file(reviewObjectKey(workspaceId, documentId));
  const [exists] = await review.exists();
  if (!exists) return [];
  // Reviews saved before the side object existed kept their ids inside the review; they still count.
  const [buf] = await review.download();
  const legacy = parseReviewJson(buf).posted;
  const side = bucket.file(postedObjectKey(workspaceId, documentId));
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await loadPostedIds(workspaceId, documentId);
    const posted = new Set(current.ids);
    const before = posted.size;
    for (const id of wanted) posted.add(id);
    if (posted.size === before) return unionIds(legacy, current.ids);
    const next = [...posted];
    try {
      await side.save(JSON.stringify({ ids: next }), {
        contentType: "application/json",
        resumable: false,
        preconditionOpts: { ifGenerationMatch: current.generation },
      });
      return unionIds(legacy, next);
    } catch (err) {
      if ((err as { code?: number } | null)?.code !== 412 || attempt === 4) throw err;
      // Another tab saved between our read and our write — reload and merge again.
    }
  }
  return unionIds(legacy, wanted);
}

/**
 * A new review, or the continuation of one that was cut off: a review that did not finish keeps its findings and the
 * slides it already covered, and only the rest are researched.
 */
export function newReviewState(args: {
  documentId: string;
  workspaceId: string;
  userId: string;
  title: string;
  slides: DeckSlide[];
  previous: ReviewState | null;
}): ReviewState {
  const now = new Date().toISOString();
  const toReview = reviewableSlides(args.slides);
  const prev = args.previous;
  if (prev && prev.status === "failed" && prev.slideCount === args.slides.length) {
    return {
      ...prev,
      status: "running",
      updatedAt: now,
      error: undefined,
      toReview,
      failedSlides: [],
      deckCheck: prev.deckCheck === "done" ? "done" : "running",
      posted: prev.posted ?? [],
    };
  }
  return {
    documentId: args.documentId,
    workspaceId: args.workspaceId,
    userId: args.userId,
    title: args.title,
    status: "running",
    startedAt: now,
    updatedAt: now,
    slideCount: args.slides.length,
    toReview,
    reviewed: [],
    failedSlides: [],
    deckCheck: "running",
    findings: [],
    posted: [],
    usd: 0,
  };
}

const ISSUE_LABEL: Record<string, string> = {
  contradiction: "Contradiction",
  duplicate: "Copied between slides",
  wrong_subject: "Wrong subject",
  unfinished: "Unfinished",
};

function deckFindings(issues: ConsistencyIssue[]): ReviewFinding[] {
  return issues.flatMap((x) =>
    x.slides.map((n) => ({
      id: crypto.randomUUID(),
      slide: n,
      kind: "deck" as const,
      label: ISSUE_LABEL[x.kind] || "Consistency",
      comment: issueComment(x),
    }))
  );
}

/** Runs (or continues) a review to the end. Never throws: failures are recorded on the saved state. */
export async function runReview(
  fastify: FastifyInstance,
  args: { userId: string; orgId: string | null; slides: DeckSlide[]; state: ReviewState }
): Promise<void> {
  const { state, slides } = args;
  const log = fastify.log.child({ review: state.documentId, workspace: state.workspaceId });
  let saving = Promise.resolve();
  const save = () => {
    state.updatedAt = new Date().toISOString();
    const snapshot: ReviewState = JSON.parse(JSON.stringify(state));
    saving = saving
      .then(() => saveReview(snapshot))
      .catch((err) => log.error({ err }, "report review: save failed"));
    return saving;
  };
  await save();
  // Slides can take a couple of minutes each; a regular save keeps the review from looking cut off.
  const heartbeat = setInterval(() => void save(), 60_000);

  const deckName = state.title.replace(/\.pptx$/i, "");
  const outline = slides.map((s) => `${s.n}. ${s.title}`).join("\n");
  const byNumber = new Map(slides.map((s) => [s.n, s]));

  const deckTask =
    state.deckCheck === "done"
      ? Promise.resolve()
      : crossCheck(slides, REVIEWER.model, (c) => {
          state.usd += c.usd;
        })
          .then((issues) => {
            state.findings.push(...deckFindings(issues));
            state.deckCheck = "done";
          })
          .catch((err) => {
            state.deckCheck = "failed";
            log.warn({ err }, "report review: whole-deck check failed");
          })
          .then(save);

  const queue = state.toReview.filter((n) => !state.reviewed.includes(n));
  const worker = async () => {
    for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
      const slide = byNumber.get(n);
      if (!slide) continue;
      try {
        const turn = await runAgentTurn({
          agent: REVIEWER,
          depth: "review",
          rewrite: false,
          question: `Review slide ${n} ("${slide.title}") of the deck "${deckName}" for outdated or incorrect information.\n\nFor context, the deck's slides are:\n${outline}`,
          files: [
            {
              name: `Slide ${n} of ${deckName}`,
              reading: { ok: true, passages: slidePassages(slide) },
            },
          ],
        });
        state.usd += turn.usd;
        const { verdict, findings } = findingsFrom(turn.answer, turn.claims, turn.evidence);
        findings.forEach((f, k) =>
          state.findings.push({
            id: crypto.randomUUID(),
            slide: n,
            kind: "slide",
            label: f.label,
            comment: `${k === 0 && verdict ? `Moe review: ${verdict}\n\n` : ""}${f.text}${f.warning ? `\n\n${f.warning}` : ""}`,
          })
        );
        state.reviewed.push(n);
      } catch (err) {
        state.failedSlides.push(n);
        log.warn({ err, slide: n }, "report review: slide failed");
      }
      await save();
    }
  };

  try {
    await Promise.all([
      deckTask,
      ...Array.from({ length: Math.min(PARALLEL, queue.length) }, worker),
    ]);
    state.status = "done";
  } catch (err) {
    state.status = "failed";
    state.error = "The review could not finish.";
    log.error({ err }, "report review: run failed");
  } finally {
    clearInterval(heartbeat);
  }
  state.finishedAt = new Date().toISOString();

  // One ledger line for the whole review (a continued review settles what both parts spent, once).
  if (state.usd > 0) {
    try {
      // K6: the deck's workspace decides who pays (lib/credits/payer.ts).
      const who = { userId: args.userId, orgId: args.orgId };
      const payer = await resolvePayer(fastify, who, state.workspaceId);
      const settled = await payer.run((tx) =>
        recordAndSettleStandaloneUsage(
          tx,
          {
            idempotencyKey: `report_review:${state.documentId}:${state.startedAt}`,
            userId: args.userId,
            orgId: args.orgId,
            workspaceId: state.workspaceId,
            provider: "fireworks+exa",
            model: REVIEWER.model,
            tool: "report_review",
            operation: "moe_next.report_review",
            units: { slides: state.reviewed.length, findings: state.findings.length },
            providerCostUsd: state.usd,
            action: "report_review",
            description: `Slide review: ${deckName} (${state.reviewed.length} slides)`,
            metadata: { documentId: state.documentId },
          },
          { ensureAccount: fastify.ensureUserBillingAccount, payer }
        )
      );
      state.credits = settled.creditsCharged;
    } catch (err) {
      log.error({ err, usd: state.usd }, "report review: settlement failed");
    }
  }
  await save();
}

// ---------------------------------------------------------------- replies in a comment thread

const FOLLOW_UP: AgentConfig = {
  ...REVIEWER,
  id: "moe-review-follow-up",
  // Read per use, so the request's content scope decides who Moe is.
  get brief() {
    return `${characterBrief("makers")}

You reviewed a slide of a client report and left a comment; the analyst has asked you to look further. The slide's
content is given with passage ids like [F1.2]. Answer their question from current sources, citing them.`;
  },
};

type Edit = { find: string; replace: string };
type ReplyResult = { action: "edit" | "reply"; reply: string; edits: Edit[] };

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Keeps only edits whose `find` text is really on the slide (the bridge replaces exactly that text). */
export function verifyEdits(slide: DeckSlide, edits: Edit[]): Edit[] {
  const onSlide = squash(slidePassages(slide).join("\n"));
  return edits.filter(
    (e) => squash(e.find).length >= 3 && onSlide.includes(squash(e.find)) && e.find !== e.replace
  );
}

/** Answers the analyst's reply to one of Moe's comments: make the edit, look further, or just reply. */
export async function replyToComment(args: {
  slides: DeckSlide[];
  slide: number;
  comment: string;
  reply: string;
}): Promise<ReplyResult & { usd: number }> {
  const slide = args.slides[args.slide - 1];
  if (!slide)
    return { action: "reply", reply: "I can't find that slide any more.", edits: [], usd: 0 };
  let usd = 0;
  const content = slidePassages(slide).join("\n");
  const { data, calls } = await chatJSON<{
    action: string;
    reply: string;
    question: string;
    edits: { find?: unknown; replace?: unknown }[];
  }>({
    model: REVIEWER.model,
    effort: "low",
    maxTokens: 6000,
    messages: [
      {
        role: "system",
        content: `${characterBrief("makers")}

You left a review comment on a slide of the analyst's report and the analyst has replied in the comment thread. Decide
what to do:
- "edit": they want the slide changed ("go ahead", "update it", "use the 2024 figure"). Give the edits: each "find" is
  text copied exactly from the slide content (a short phrase, long enough to be unique) and "replace" its new wording.
  Change only what they agreed to, in the slide's own style.
- "research": they ask you to check, verify or look further into something. Put what to find out in "question".
- "reply": anything else — a question you can answer from the comment and the slide, thanks, disagreement.
Return JSON: {"action":"edit|research|reply","edits":[{"find":"...","replace":"..."}],"question":"...","reply":"<what you say back in the thread>"}`,
      },
      {
        role: "user",
        content: `Slide ${args.slide} content:\n${content}\n\nYour comment:\n${args.comment}\n\nThe analyst's reply:\n${args.reply}`,
      },
    ],
  });
  usd += calls.reduce((s, c) => s + c.usd, 0);
  const said = String(data.reply || "").trim();

  if (data.action === "research") {
    const turn = await runAgentTurn({
      agent: FOLLOW_UP,
      depth: "quick",
      rewrite: false,
      question: `Your comment on this slide:\n${args.comment}\n\nThe analyst asks: ${args.reply}${data.question ? `\n\nFind out: ${data.question}` : ""}`,
      files: [
        { name: `Slide ${args.slide}`, reading: { ok: true, passages: slidePassages(slide) } },
      ],
    });
    usd += turn.usd;
    return { action: "reply", reply: toCommentText(turn.answer, turn.evidence), edits: [], usd };
  }

  if (data.action === "edit") {
    const proposed = (Array.isArray(data.edits) ? data.edits : []).map((e) => ({
      find: String(e?.find ?? ""),
      replace: String(e?.replace ?? ""),
    }));
    const edits = verifyEdits(slide, proposed);
    if (edits.length) return { action: "edit", reply: said || "Done.", edits, usd };
    return {
      action: "reply",
      reply:
        "I couldn't match that wording on the slide exactly, so I haven't changed it. Could you tell me which text to replace, or edit it directly?",
      edits: [],
      usd,
    };
  }

  return { action: "reply", reply: said || "Noted.", edits: [], usd };
}
