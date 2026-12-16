/**
 * The workflow runtime's bench keys (shared moe/workflow.ts WORKFLOW_KEYS): every default the runtime reads, as content.
 * Nothing here is enforced as a rule; code keeps only spend caps and billing, Stop and the helper tool allow-list.
 * This module is a content site: all-sites.ts imports it.
 */
import { WORKFLOW_KEYS, type WorkflowMode } from "@simplesurface/shared";
import { defineNumber, defineText, fill } from "../moe-content/store.js";
import type { Tier } from "../moe-next/models.js";

/** The defaults, by key. One table so the hand-back and the test list them from the same place. */
export const WORKFLOW_DEFAULTS = {
  "setting:wf.casual.enabled": 1,
  "setting:wf.serious.enabled": 1,
  "setting:wf.signoff_cents": 400,
  "setting:wf.casual.max_items": 25,
  "setting:wf.serious.max_items": 15,
  "setting:wf.cap_factor_pct": 150,
  "setting:wf.planning_cap_cents": 100,
  "setting:wf.helper_cents": 25,
  "setting:wf.fanout.at_once": 6,
  "setting:wf.fanout.item_deadline_s": 300,
  "setting:wf.fanout.deadline_s": 1_800,
  "setting:wf.check.gate_default": 0,
  "setting:wf.library.at_most": 3,
  "setting:wf.jobs.per_person": 1,
  "setting:wf.jobs.per_company": 3,
  "setting:wf.jobs.per_instance": 4,
  "prompt:wf.LIBRARY_PICKER": `You choose research skills for a helper. Each skill has a name and one line saying when to use it.
Pick the skills that fit the task, at most {{n}}, best first. Pick none if none fits.
Reply with JSON only: {"skills": ["name", ...]}`,
  "prompt:wf.TOOL_JOB":
    "{{title}} is ready: its Start card is under your answer, with what it will do and how long it takes. Say so in one line. It starts only when the analyst presses Start on the card; a typed yes does not start it.",
  "prompt:wf.TOOL_NO_CARD":
    "{{title}} runs as a background job with a Start card, which cannot be shown here. Answer from what you can do in this turn.",
  "prompt:wf.HANDOFF_NEW_DOC":
    "It is written up in a new simpledoc, {{title}}, in the analyst's files. Tell them in one line where it is; do not repeat it.",
  "prompt:wf.HANDOFF_GAPS":
    "Looked for and not found: {{gaps}}. Mention in your reply only the ones the analyst asked for, in a few words. None of this is written where the analyst reads the result.",
  "prompt:wf.TOOL_FAILED": "The {{title}} workflow could not finish: {{why}}.",
  "prompt:wf.TOOL_STOPPED": "Stopped.",
  "prompt:wf.TOOL_CAPPED": "Stopped at this turn's spend boundary.",
  "copy:wf.PROGRESS": "Writing {{total}} {{units}} · {{done}} done · {{elapsed}}",
  "copy:wf.ITEM_DONE": "{{name}}: done",
  "copy:wf.ITEM_WORKING": "{{name}}: writing",
  "copy:wf.ITEM_FAILED": "{{name}}: failed ({{why}})",
  "copy:wf.ITEM_NOT_STARTED": "{{name}}: not started",
  // Money M1: {{cost}} is the house text ("12¢", "12¢ · not charged"); {{charged}} is still filled for older edits.
  "copy:wf.DONE": "{{done}} of {{total}} {{units}} written in {{elapsed}}. {{cost}}.",
  "copy:wf.STOPPED": "Stopped. {{kept}} {{units}} kept. {{cost}}.",
  "copy:wf.CAPPED": "Stopped at its spending cap. {{kept}} {{units}} kept. {{cost}}.",
  "copy:wf.SOME_FAILED": "{{failed}} of {{total}} {{units}} failed: {{why}}.",
  "copy:wf.RESTARTED":
    "The server restarted. {{kept}} {{units}} are kept. {{cost}}. Start the rest?",
  "copy:wf.FAILED":
    "It could not finish: {{why}}. {{kept}} {{units}} are kept. {{cost}}. Start the rest?",
  "copy:wf.START_TITLE": "{{title}}",
  "copy:wf.START_LINE": "{{count}} {{units}}, about {{minutes}} minutes.",
  "copy:wf.SIGNOFF_LINE":
    "This one is larger than usual: it can cost up to {{cap}}. Sign off to start.",
  "copy:wf.START_BUTTON": "Start",
  "copy:wf.BUSY": "Busy right now. Try again in a minute.",
  "copy:wf.LIMIT_PERSON": "One of yours is already going. Its card shows how far it has got.",
  "copy:wf.LIMIT_COMPANY": "Your company has {{count}} going already. Try again when one finishes.",
} as const satisfies Record<string, number | string>;

type WfKey = keyof typeof WORKFLOW_DEFAULTS;

const num = Object.fromEntries(
  WORKFLOW_KEYS.filter((m) => m.kind === "setting").map((m) => [
    m.key,
    defineNumber(m.key, WORKFLOW_DEFAULTS[m.key as WfKey] as number),
  ])
) as Record<string, () => number>;
const text = Object.fromEntries(
  WORKFLOW_KEYS.filter((m) => m.kind === "copy" || m.kind === "prompt").map((m) => [
    m.key,
    defineText(m.key, WORKFLOW_DEFAULTS[m.key as WfKey] as string),
  ])
) as Record<string, () => string>;

/** A workflow setting's value in the current content scope. */
export const wfSetting = (name: string): number => {
  const get = num[`setting:wf.${name}`];
  if (!get) throw new Error(`no workflow setting ${name}`);
  return get();
};

/** A workflow copy line (or `prompt:` with `kind`), filled. */
export const wfCopy = (
  name: string,
  vars: Record<string, string | number> = {},
  kind: "copy" | "prompt" = "copy"
): string => {
  const get = text[`${kind}:wf.${name}`];
  if (!get) throw new Error(`no workflow copy ${name}`);
  return fill(get(), Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
};

/** Whether workflows are on for a tier (the bench switch), and for a definition's own tiers. */
export const workflowsOn = (tier: Tier): boolean => wfSetting(`${tier}.enabled`) === 1;

/** Items a job may have without the sign-off card, per tier. */
export const maxItemsWithoutSignOff = (tier: Tier): number => wfSetting(`${tier}.max_items`);

export type { WorkflowMode };
