import OpenAI from "openai";
import { OPENAI_DEFAULT_MODEL } from "../providers/openai.js";
import { CLASSIC_INVENTORY } from "./match-capabilities.js";
import type { Fit, InterpretationMode, SlotMapping } from "./types.js";

export type { InterpretationMode };

export type SlideSeed = {
  n: number;
  rawTitle: string;
  excerpt: string;
  heuristic: SlotMapping;
};

export type InterpretInput = {
  deckTitle: string;
  sourceKind: "zip" | "pptx";
  slides: SlideSeed[];
  /** Existing deck-level fields from deterministic parse (zip runtime / pptx defaults). */
  seed: {
    corePrinciple: string | null;
    disciplines: string[];
    intake: string[];
    bans: string[];
  };
};

export type InterpretResult = {
  mode: InterpretationMode;
  model?: string;
  corePrinciple: string | null;
  disciplines: string[];
  intake: string[];
  bans: string[];
  slots: SlotMapping[];
  error?: string;
};

type LlmSlide = {
  n?: unknown;
  title?: unknown;
  role?: unknown;
  fit?: unknown;
  skeleton?: unknown;
  blocks?: unknown;
  message?: unknown;
  note?: unknown;
};

type LlmJson = {
  corePrinciple?: unknown;
  disciplines?: unknown;
  intake?: unknown;
  bans?: unknown;
  slides?: LlmSlide[];
};

const FIT = new Set<Fit>(["supported", "approximate", "unsupported"]);
const SKELETONS = new Set<string>(CLASSIC_INVENTORY.skeletons);
const BLOCKS = new Set<string>(CLASSIC_INVENTORY.blocks);
const MESSAGES = new Set<string>(CLASSIC_INVENTORY.messages);

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function asStringList(v: unknown, max = 8): string[] {
  if (!Array.isArray(v)) return [];
  return v.map(asString).filter(Boolean).slice(0, max);
}

function fitOf(v: unknown, fallback: Fit): Fit {
  const s = asString(v).toLowerCase();
  return FIT.has(s as Fit) ? (s as Fit) : fallback;
}

/** Enforce Classic inventory on one LLM slide row; fall back to heuristic. */
export function validateSlide(llm: LlmSlide | undefined, heuristic: SlotMapping): SlotMapping {
  if (!llm) return heuristic;
  const title = asString(llm.title) || heuristic.title;
  let fit = fitOf(llm.fit, heuristic.fit);
  const notes: string[] = [];
  const role = asString(llm.role);
  if (role) notes.push(`role:${role}`);

  let skeleton = asString(llm.skeleton) || heuristic.classic.skeleton;
  if (skeleton && !SKELETONS.has(skeleton)) {
    notes.push(`dropped unknown skeleton "${skeleton}"`);
    skeleton = heuristic.classic.skeleton;
    fit = fit === "supported" ? "approximate" : fit;
  }

  const rawBlocks = Array.isArray(llm.blocks)
    ? llm.blocks.map(asString).filter(Boolean)
    : (heuristic.classic.blocks ?? []);
  const blocks: string[] = [];
  for (const b of rawBlocks) {
    if (BLOCKS.has(b)) blocks.push(b);
    else {
      notes.push(`dropped unknown block "${b}"`);
      fit = "unsupported";
    }
  }
  if (!blocks.length && heuristic.classic.blocks?.length) {
    blocks.push(...heuristic.classic.blocks);
    if (fit === "unsupported" && notes.some((n) => n.startsWith("dropped unknown block"))) {
      // keep unsupported if model invented blocks; otherwise inherit
    } else if (!notes.some((n) => n.startsWith("dropped unknown block"))) {
      fit = heuristic.fit;
    }
  }

  let message = asString(llm.message) || heuristic.classic.message;
  if (message && !MESSAGES.has(message)) {
    notes.push(`dropped unknown message "${message}"`);
    message = heuristic.classic.message;
    if (fit === "supported") fit = "approximate";
  }

  const modelNote = asString(llm.note);
  const note = [modelNote || heuristic.classic.note, ...notes].filter(Boolean).join(" ");

  return {
    n: heuristic.n,
    title,
    sourceFile: heuristic.sourceFile,
    fit,
    classic: {
      skeleton,
      blocks: blocks.length ? blocks : undefined,
      message,
      note,
    },
  };
}

function systemPrompt(): string {
  return `You interpret an uploaded presentation so SimpleSurface can regenerate similar decks with its Classic slide engine.

Return ONLY JSON with this shape:
{
  "corePrinciple": string,
  "disciplines": string[],
  "intake": string[],
  "bans": string[],
  "slides": [
    {
      "n": number,
      "title": string,
      "role": "cover"|"thesis"|"exhibit"|"argument"|"appendix"|"other",
      "fit": "supported"|"approximate"|"unsupported",
      "skeleton": string|null,
      "blocks": string[],
      "message": string|null,
      "note": string
    }
  ]
}

Rules:
- title must be the slide's real claim or label — NOT repeated deck chrome, brand name, or master title reused on every page.
- Prefer distinct titles across content slides.
- skeleton must be one of: ${CLASSIC_INVENTORY.skeletons.join(", ")} (or null for cover chrome).
- blocks must be from: ${CLASSIC_INVENTORY.blocks.join(", ")}.
- message must be from: ${CLASSIC_INVENTORY.messages.join(", ")} (or null).
- fit=supported only if Classic can honour the slide with those skeleton/blocks.
- fit=approximate if a disclosed Classic alternative is needed.
- fit=unsupported if the layout cannot be promised (mockups, custom masters, exotic charts).
- disciplines: 2-4 irreducible editorial rules of THIS deck genre.
- intake: 2-5 questions the agent should ask before regenerating for a new topic.
- bans: things this deck must not do.
- Do not invent layouts outside the inventory.`;
}

function userPrompt(input: InterpretInput): string {
  const slides = input.slides.map((s) => ({
    n: s.n,
    rawTitle: s.rawTitle,
    excerpt: s.excerpt.slice(0, 800),
    heuristic: {
      fit: s.heuristic.fit,
      skeleton: s.heuristic.classic.skeleton ?? null,
      blocks: s.heuristic.classic.blocks ?? [],
      message: s.heuristic.classic.message ?? null,
    },
  }));
  return JSON.stringify(
    {
      deckTitle: input.deckTitle,
      sourceKind: input.sourceKind,
      seed: input.seed,
      inventory: {
        skeletons: CLASSIC_INVENTORY.skeletons,
        blocks: CLASSIC_INVENTORY.blocks,
        messages: CLASSIC_INVENTORY.messages,
      },
      slides,
    },
    null,
    0
  );
}

/** One OpenAI pass; on missing key / failure returns heuristic-only. */
export async function interpretDeck(input: InterpretInput): Promise<InterpretResult> {
  const heuristicSlots = input.slides.map((s) => s.heuristic);
  const fallback: InterpretResult = {
    mode: "heuristic",
    corePrinciple: input.seed.corePrinciple,
    disciplines: input.seed.disciplines,
    intake: input.seed.intake,
    bans: input.seed.bans,
    slots: heuristicSlots,
  };

  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return { ...fallback, error: "OPENAI_API_KEY missing" };
  }

  try {
    const client = new OpenAI({ apiKey });
    const model = OPENAI_DEFAULT_MODEL;
    const completion = await client.chat.completions.create({
      model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt() },
        { role: "user", content: userPrompt(input) },
      ],
    });
    const text = completion.choices[0]?.message?.content ?? "";
    const parsed = JSON.parse(text) as LlmJson;
    const byN = new Map<number, LlmSlide>();
    for (const s of Array.isArray(parsed.slides) ? parsed.slides : []) {
      const n = typeof s.n === "number" ? s.n : Number(s.n);
      if (Number.isFinite(n)) byN.set(n, s);
    }
    const slots = input.slides.map((seed) => validateSlide(byN.get(seed.n), seed.heuristic));
    return {
      mode: "openai",
      model,
      corePrinciple: asString(parsed.corePrinciple) || input.seed.corePrinciple,
      disciplines: asStringList(parsed.disciplines, 6).length
        ? asStringList(parsed.disciplines, 6)
        : input.seed.disciplines,
      intake: asStringList(parsed.intake, 8).length
        ? asStringList(parsed.intake, 8)
        : input.seed.intake,
      bans: asStringList(parsed.bans, 8).length ? asStringList(parsed.bans, 8) : input.seed.bans,
      slots,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ...fallback, error: message.slice(0, 240) };
  }
}

/** Compact excerpt for the model from HTML or PPTX haystack. */
export function excerptOf(text: string, max = 800): string {
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}
