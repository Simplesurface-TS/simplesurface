/**
 * "What made this?": which registry node drew a part of the docked chat. The chat carries no data-moe-node markers
 * yet (they belong in the chat's own components, a follow-up), so the bench reads the parts' existing test ids:
 * a click on one opens its node in the inspector (a control inside a part keeps its click to itself), and hovering outlines
 * it. Matched from the most specific id outwards (`closest`), so a citation inside an answer opens the citations, not the answer.
 */

import type { InspectorTab } from "./bench-views";

export type MadeBy = { node: string; tab: InspectorTab };

/** data-testid of a chat part → its node, and the inspector tab that shows what made it. */
export const PART_NODES: Readonly<Record<string, MadeBy>> = {
  "citation-marker": { node: "render.citations", tab: "Slots" },
  "citation-card": { node: "render.citations", tab: "Slots" },
  "moe-filing-next": { node: "chat.next_questions", tab: "Prompt" },
  "moe-reply-chips": { node: "chat.replies", tab: "Prompt" },
  "moe-filed-line": { node: "render.filing", tab: "Reply" },
  "moe-filing": { node: "render.filing", tab: "Reply" },
  "moe-filing-notice": { node: "render.filing", tab: "Reply" },
  "moe-file-offer": { node: "render.offer", tab: "Reply" },
  "moe-file-job-ended": { node: "render.notice", tab: "Reply" },
  "moe-file-job-running": { node: "screen.cards", tab: "Reply" },
  "moe-file-card": { node: "screen.cards", tab: "Reply" },
  "moe-working-done": { node: "render.working", tab: "Reply" },
  "moe-working-strip": { node: "render.working", tab: "Reply" },
  "moe-answer": { node: "turn.answer", tab: "Reply" },
};

const SELECTOR = Object.keys(PART_NODES)
  .map((id) => `[data-testid="${id}"]`)
  .join(",");

/** The node behind the part a click landed in, or null when it landed in none the bench knows. */
export function madeBy(target: EventTarget | null): MadeBy | null {
  if (!(target instanceof Element)) return null;
  const part = target.closest(SELECTOR);
  // A control inside the part (Undo, a next question, Make slides) does its own job only.
  const control = target.closest('button, a, input, textarea, select, [role="button"]');
  if (part && control && part.contains(control)) return null;
  const id = part?.getAttribute("data-testid");
  return id ? (PART_NODES[id] ?? null) : null;
}

/** Hover outlines for the known parts, scoped to the dock: a dashed teal box (layout untouched: outline only). */
export const PART_HOVER_CSS = Object.keys(PART_NODES)
  .map(
    (id) =>
      `.moe-dock-parts [data-testid="${id}"]:hover{outline:1.5px dashed #0E6B6B;outline-offset:3px;cursor:help}`
  )
  .join(" ");
