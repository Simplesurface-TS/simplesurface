/**
 * Looks S7: the workspace look a new deck's card suggests when the chat carries the analyst's own template. S4's offer
 * (make_file → the card's `lookSuggested`) calls this with what it has: the chat's attached file names, the analyst's
 * message, and the looks offered now (offeredLooks: the workspace's own first). Code's rule, no model call:
 *
 *   1. a .pptx/.potx attached to the chat whose name gives a workspace look's name (the look made from that file);
 *   2. else, a .potx attached or the analyst naming their own template ("my template", "our company template"): the
 *      workspace's newest look read from a template. A .pptx is as often an old deck as a template, and a passing "the
 *      template" ("follow the template we discussed") asks for nothing: neither switches the look;
 *   3. else none (the card keeps its own look).
 */
import type { LookSummary } from "./bench/looks.js";
import { isWorkspaceLookId, YOUR_TEMPLATE_TAG } from "./bench/workspace-looks.js";
import { lookNameOf } from "../template-reader/template-to-look.js";

const TEMPLATE_FILE = /\.(pptx|potx)$/i;
const POTX_FILE = /\.potx$/i;
/** The analyst naming their own template: "my template", "our company template". */
const OWN_TEMPLATE =
  /\b(?:my|our)(?:\s+(?:own|company|brand))?\s+(?:pptx\s+|powerpoint\s+)?template\b/i;
/** The analyst naming an attached file as the template: "this template", "the attached template", "as a template". */
const FILE_AS_TEMPLATE =
  /\b(?:(?:this|the\s+attached|attached)\s+(?:pptx\s+|powerpoint\s+)?template|as\s+(?:a|the|my|our)\s+template)\b/i;

/** True when the analyst's words ask for their own template ("use my template"). */
export const asksForTemplate = (message: string): boolean => OWN_TEMPLATE.test(message);

/**
 * True when the analyst's words make an attached .pptx their template ("use my template", "in this template", "as a
 * template"). Without them an attached .pptx is source material (a deck to make one from), never a look.
 */
export const asksForFileAsTemplate = (message: string): boolean =>
  OWN_TEMPLATE.test(message) || FILE_AS_TEMPLATE.test(message);

/** The workspace look to suggest for this chat, or null. */
export function templateLookFor(args: {
  attachments: readonly string[];
  message: string;
  looks: readonly LookSummary[];
}): LookSummary | null {
  const mine = args.looks.filter(
    (l) => isWorkspaceLookId(l.id) && l.tags.includes(YOUR_TEMPLATE_TAG)
  );
  if (!mine.length) return null;
  const templates = args.attachments.filter((n) => TEMPLATE_FILE.test(n));
  for (const file of templates) {
    const name = lookNameOf(file).toLowerCase();
    const hit = mine.find((l) => l.name.toLowerCase() === name);
    if (hit) return hit;
  }
  return templates.some((n) => POTX_FILE.test(n)) || asksForTemplate(args.message)
    ? mine[0]!
    : null;
}
