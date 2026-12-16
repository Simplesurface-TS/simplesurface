/**
 * The hand-off catalogue: where a workflow's result goes. Hand-offs are the only place a workflow touches anything
 * outside itself, and every target is a thin adapter over a maker that already exists (CEO, 22 Oct: no new makers):
 *   moe                the result back to Moe, as the tool's result;
 *   simpledoc_new      a NEW document in the workspace (the document maker, createSimpleDocFromMarkdown), named from
 *                      the result; never overwrites;
 *   simpledoc_current  into the chat's document, through the filing engine (putContent);
 *   canvas             a block on the workspace canvas (the turn's canvas placer: a turn-mode workflow only);
 *   offer_slides / offer_file   an offer card for slides or a file (the Document Engine's offer); its file job starts
 *                      from its own Start button.
 * The makers are reached through `RunPlace.writers`, which the route layer fills (routes/moe/workflow-jobs.ts for a
 * job, the orchestrator for a turn); a run with no place (a bare draft run in tests) fails the step plainly.
 */
import type {
  HandoffTargetId,
  WorkflowDefinition,
  WorkflowItemResult,
} from "@simplesurface/shared";
import type { EvidenceStore } from "../../moe-next/evidence.js";
import type { Tier } from "../../moe-next/models.js";
import type { TurnRecord } from "../../moe-next/trace.js";
import { wfCopy } from "../keys.js";

/** The existing makers a hand-off writes through, bound to one chat. Each one present is a target that works. */
export type Writers = {
  /** A new document in the workspace: the document maker. */
  newDocument?(title: string, markdown: string): Promise<{ documentId: string; title: string }>;
  /** Into the chat's document: the filing engine (put_in_report's content path). Returns its filed line. */
  intoChatDocument?(markdown: string, title: string, ev: EvidenceStore): Promise<{ line: string }>;
  /** A block on the canvas: the turn's placer. */
  canvas?(title: string, markdown: string): Promise<{ line: string }>;
  /** An offer card for a file: the Document Engine's offer (no job starts). */
  offerFile?(format: "pptx" | "docx" | "xlsx"): Promise<{ line: string }>;
};

/** Who the run is for: what a writer needs to put the result somewhere. Absent in a bare draft run (tests, evals). */
export type RunPlace = {
  userId: string;
  workspaceId: string;
  /** The chat (moe_runs.id) Moe called the workflow from. */
  threadId: string;
  /** The person's company, when they are in one (the per-company job limit). */
  orgId?: string | null;
  /** The chat's simple.doc, when it has one (simpledoc_current). */
  documentId?: string | null;
  writers?: Writers;
};

export type HandoffContext = {
  workflowId: string;
  def: WorkflowDefinition;
  /** The step's `title` wire, resolved: what a new simpledoc is named. */
  title?: string;
  tier: Tier;
  place?: RunPlace;
  /** The run's shared evidence store (what its helpers read). */
  evidence?: EvidenceStore;
  signal: AbortSignal;
  record: TurnRecord;
};

export type HandoffResult = {
  /** What Moe is told (the tool result's text, or a line naming where the result went). */
  text: string;
  /** Anything the caller shows (a document id, a segment). */
  data?: unknown;
};

export type HandoffTarget = {
  id: HandoffTargetId;
  run(value: unknown, ctx: HandoffContext): Promise<HandoffResult>;
};

/** A value as Moe reads it: text stays text; anything else is JSON. */
export function asText(value: unknown): string {
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 1);
}

type Cited = WorkflowItemResult["cited"];

/** Passage ids ([S3.1], [S3.1, S7.2]) as links to their pages, for a document (the ids mean nothing there). */
export function linkCitations(markdown: string, cited: Cited): string {
  if (!cited) return markdown;
  return markdown.replace(
    /\[([A-Z]\d+(?:\.\d+)?(?:\s*,\s*[A-Z]\d+(?:\.\d+)?)*)\]/g,
    (whole, ids: string) => {
      const links = [
        ...new Map(
          ids
            .split(/\s*,\s*/)
            .map((id) => cited[id])
            .filter((c): c is NonNullable<typeof c> => !!c?.url)
            .map((c) => [c.url!, c])
        ).values(),
      ].map((c) => `[${(c.title || new URL(c.url!).hostname).replace(/[[\]]/g, "")}](${c.url})`);
      return links.length ? `(${links.join("; ")})` : whole;
    }
  );
}

type MergedItem = { key: string; value: unknown; cited?: Cited };

/**
 * A result as simpledoc markdown: a merge's items as sections (a section's title and text), else text or JSON. What a
 * section could not find is never written on the simpledoc's face (CEO, 22 Oct): Moe is told it (gapsOf) instead.
 */
export function markdownOf(value: unknown): string {
  const section = (v: unknown, cited?: Cited, key?: string): string => {
    if (typeof v === "string") return linkCitations(v, cited);
    const o = (v ?? {}) as { title?: unknown; markdown?: unknown; text?: unknown };
    const body =
      typeof o.markdown === "string" ? o.markdown : typeof o.text === "string" ? o.text : null;
    if (body === null) return "```json\n" + JSON.stringify(v, null, 2) + "\n```";
    const title = typeof o.title === "string" && o.title ? o.title : key;
    return `${title ? `## ${title}\n\n` : ""}${linkCitations(body, cited)}`;
  };
  const items = (value as { items?: unknown } | null)?.items;
  if (Array.isArray(items) && items.every((i) => i && typeof i === "object" && "value" in i))
    return (items as MergedItem[]).map((i) => section(i.value, i.cited, i.key)).join("\n\n");
  return section(value);
}

/** What the result's sections looked for and did not find (their `not_found` lists): for Moe's reply only. */
function gapsOf(value: unknown): string[] {
  const items = (value as { items?: unknown } | null)?.items;
  const values = Array.isArray(items)
    ? items.map((i) => (i && typeof i === "object" ? (i as { value?: unknown }).value : null))
    : [value];
  const gaps = values.flatMap((v) => {
    const nf = (v as { not_found?: unknown } | null)?.not_found;
    return Array.isArray(nf)
      ? nf.filter((x): x is string => typeof x === "string" && !!x.trim())
      : [];
  });
  return [...new Set(gaps)];
}

/** What Moe is told after a writer: the writer's line, then the gaps (prompt:wf.HANDOFF_GAPS) when there are any. */
function toMoe(line: string, value: unknown): string {
  const gaps = gapsOf(value);
  return gaps.length
    ? `${line}\n\n${wfCopy("HANDOFF_GAPS", { gaps: gaps.join("; ") }, "prompt")}`
    : line;
}

/** The simpledoc's name: the step's title wire, else the result's own title, else the workflow's. */
const titleOf = (value: unknown, ctx: HandoffContext): string => {
  const t = ctx.title ?? (value as { title?: unknown } | null)?.title;
  return (typeof t === "string" && t.trim() ? t.trim() : ctx.def.title).slice(0, 200);
};

const noPlace = (target: string) =>
  new Error(`the ${target} hand-off needs a chat to write into (a draft run has none)`);

const TARGETS: HandoffTarget[] = [
  { id: "moe", run: async (value) => ({ text: asText(value) }) },
  {
    id: "simpledoc_new",
    async run(value, ctx) {
      const w = ctx.place?.writers?.newDocument;
      if (!w) throw noPlace("new document");
      const made = await w(titleOf(value, ctx), markdownOf(value));
      return {
        text: toMoe(wfCopy("HANDOFF_NEW_DOC", { title: made.title }, "prompt"), value),
        data: { documentId: made.documentId },
      };
    },
  },
  {
    id: "simpledoc_current",
    async run(value, ctx) {
      const w = ctx.place?.writers?.intoChatDocument;
      if (!w || !ctx.evidence) throw noPlace("chat's document");
      const line = (await w(markdownOf(value), titleOf(value, ctx), ctx.evidence)).line;
      return { text: toMoe(line, value) };
    },
  },
  {
    id: "canvas",
    async run(value, ctx) {
      const w = ctx.place?.writers?.canvas;
      if (!w) throw new Error("the canvas takes a result only inside a chat turn");
      return { text: toMoe((await w(titleOf(value, ctx), markdownOf(value))).line, value) };
    },
  },
  {
    id: "offer_slides",
    async run(_value, ctx) {
      const w = ctx.place?.writers?.offerFile;
      if (!w) throw noPlace("slides offer");
      return { text: (await w("pptx")).line };
    },
  },
  {
    id: "offer_file",
    async run(_value, ctx) {
      const w = ctx.place?.writers?.offerFile;
      if (!w) throw noPlace("file offer");
      return { text: (await w("docx")).line };
    },
  },
];

const registry = new Map<HandoffTargetId, HandoffTarget>(TARGETS.map((t) => [t.id, t]));

/** Replaces a target (tests). */
export function registerHandoff(t: HandoffTarget): void {
  registry.set(t.id, t);
}

export const handoffTarget = (id: HandoffTargetId): HandoffTarget | undefined => registry.get(id);

export function __resetHandoffsForTests(): void {
  registry.clear();
  for (const t of TARGETS) registry.set(t.id, t);
}
