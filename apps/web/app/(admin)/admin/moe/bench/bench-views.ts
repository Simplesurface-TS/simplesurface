/**
 * The bench's fixed lists, from the spec: the workflows the picker offers (and which nodes each one keeps lit), the
 * inspector's tab order and the subset each node type shows, the lane words on a node's chip, and a node box's
 * caption line. Pure; no React.
 */

import type { MoeNode, MoeNodeType } from "@simplesurface/shared";

export const WORKFLOWS = [
  "Chat turn",
  "Slides job",
  "Filing into a simpledoc",
  "Next questions",
] as const;
/** A fixed view, or a published workflow by its key (`workflow:<id>`): its nodes come from its definition. */
export type Workflow = (typeof WORKFLOWS)[number] | `workflow:${string}`;

/**
 * The nodes a workflow is about; the map fades the rest. `null` for the chat turn: every node is part of it.
 */
export function workflowMembers(
  nodes: readonly Pick<MoeNode, "id" | "stage">[],
  wf: Workflow,
  /** A published workflow's own nodes (workflow-steps.ts workflowNodeIds). */
  own?: ReadonlySet<string>
): ReadonlySet<string> | null {
  if (wf.startsWith("workflow:")) return own ?? new Set();
  switch (wf) {
    case "Chat turn":
      return null;
    case "Slides job":
      return new Set(
        nodes.filter((n) => n.stage === 5 || n.id === "screen.cards").map((n) => n.id)
      );
    case "Filing into a simpledoc":
      return new Set(nodes.filter((n) => n.stage === 4).map((n) => n.id));
    case "Next questions":
      return new Set([
        "chat.next_questions",
        "chat.replies",
        "skill.voice",
        "skill.character",
        "turn.voice.answer",
        "render.working",
      ]);
  }
  return null;
}

/**
 * The inspector's tabs, in their one fixed order: Prompt, Reply, Code, Model, Tools, Slots, Evals, Runs. "Slots" is the
 * id; it shows as "Parts" (INSPECTOR_TAB_WORDS).
 */
export type InspectorTab =
  | "Prompt"
  | "Reply"
  | "Code"
  | "Model"
  | "Tools"
  | "Slots"
  | "Evals"
  | "Runs";

/** What a tab reads on screen (the ease pass): only "Slots" has its own words, the rest show their id. */
export const INSPECTOR_TAB_WORDS: Partial<Record<InspectorTab, string>> = { Slots: "Parts" };
export const inspectorTabWords = (t: InspectorTab): string => INSPECTOR_TAB_WORDS[t] ?? t;

/** Each type's tabs, always in that order (Tokens §5). */
export const TABS_BY_TYPE: Record<MoeNodeType, readonly InspectorTab[]> = {
  model: ["Prompt", "Reply", "Model", "Tools", "Slots", "Evals", "Runs"],
  code: ["Code", "Slots", "Runs"],
  tool: ["Tools", "Slots", "Runs"],
  skill: ["Prompt", "Slots"],
  output: ["Reply", "Slots"],
  other: ["Code", "Slots", "Runs"],
};

/** The lane as a node's chip says it. */
export const LANE_WORD: Record<string, string> = {
  skill: "skill",
  code: "fixed code",
  tool: "tool",
  render: "on screen",
};

const TOOL_CAPTION: Record<string, string> = {
  "tool.search": "query → 6 results",
  "tool.read": "url or file → passages",
  "tool.calculate": "expression → 1 result",
  "tool.canvas": "text or table → 1 block",
  "tool.put_in_report": "answer or content → 1 change",
  "tool.make_file": "kind, count → 1 offer",
  "tool.image": "description → 1 picture",
};

const OUTPUT_CAPTION: Record<string, string> = {
  "job.docx": "the DOCX file",
  "turn.error": "the failure message",
  "screen.chat": "composer, strip, answer",
  "screen.cards": "job progress, finished file",
  "render.citations": "[S3] chips",
  "render.filing": "Added … · Show · Undo",
  "render.offer": "title, Make slides · Not now",
  "render.notice": "The slides stopped…",
  "render.working": "Worked … · not charged",
};

/** A node box's caption when nothing has run there: what a tool takes and gives, a screen part's words, or its file. */
export function nodeCaption(n: Pick<MoeNode, "id" | "type" | "path">): string {
  if (n.type === "tool") return TOOL_CAPTION[n.id] ?? "";
  if (n.type === "output") return OUTPUT_CAPTION[n.id] ?? "";
  return (n.path.split(/[ ·(]/)[0] ?? "")
    .replace(/^apps\/(api|web)\/(src|components)\//, "")
    .replace(/^packages\/shared\//, "");
}
