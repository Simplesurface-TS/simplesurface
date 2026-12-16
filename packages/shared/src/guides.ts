/**
 * Comms (first-step guides): the three small cards shown once, in place, to someone who hasn't done the thing yet.
 *
 *   first-question  an empty Moe chat: how to ask a first question
 *   simpledoc       the first answer that could go into a simpledoc: what the simpledoc is and how adding works
 *   invite          a workspace with one member: how to invite a colleague
 *
 * GET /user/guides answers the ones to keep hidden: dismissed ("Got it"), or already done (read from the person's own
 * record, so it holds for someone who did the thing before guides existed).
 */

export const GUIDE_IDS = ["first-question", "simpledoc", "invite"] as const;

export type GuideId = (typeof GUIDE_IDS)[number];

export interface GuidesReply {
  hidden: GuideId[];
}

export function isGuideId(value: unknown): value is GuideId {
  return typeof value === "string" && (GUIDE_IDS as readonly string[]).includes(value);
}
