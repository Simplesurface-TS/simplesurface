// Changing a plan (slice 3). Every change returns a new PlanState; the draft keeps each one as a
// version. A section that leaves the plan goes to `cut` whole, with its reason, so one click puts
// it back. A section carrying an analyst must-have never leaves.
import { parseOutline } from "../outline.js";
import { fromBriefPrompt, shapePrompt, type PlanModel } from "./plan-model.js";
import { inBlueprintOrder, normalizeReply, shapePlan, slug } from "./shape.js";
import type { CutSection, PlanRequest, PlanState } from "./types.js";

/** "Shorter" aims at about this share of the sections. */
export const SHORTER_SHARE = 0.6;

export const SHORTER_REASON = "Left out for a shorter report.";
export const SHAPE_REASON = "Left out by your change to the shape.";

export type CutRequest = { sectionId: string; reason: string; by: CutSection["by"] };

/** Takes sections out of a plan into `cut`, never one that carries a must-have. */
export function cutSections(state: PlanState, cuts: readonly CutRequest[]): PlanState {
  const byId = new Map(cuts.map((c) => [c.sectionId, c]));
  const keep: number[] = [];
  const out: CutSection[] = [];
  state.outline.sections.forEach((s, i) => {
    const meta = state.meta[i]!;
    const cut = byId.get(s.id);
    if (cut && meta.mustHaves.length === 0) {
      out.push({
        sectionId: s.id,
        title: s.title,
        reason: cut.reason,
        by: cut.by,
        section: s,
        meta,
      });
    } else keep.push(i);
  });
  if (out.length === 0) return state;
  return {
    ...state,
    outline: { ...state.outline, sections: keep.map((i) => state.outline.sections[i]!) },
    meta: keep.map((i) => state.meta[i]!),
    cut: [...state.cut.filter((c) => !byId.has(c.sectionId)), ...out],
  };
}

/** Puts cut sections back, in blueprint order. Unknown ids are ignored. */
export function restoreSections(state: PlanState, sectionIds: readonly string[]): PlanState {
  const want = new Set(sectionIds);
  const back = state.cut.filter((c) => want.has(c.sectionId));
  if (back.length === 0) return state;
  return inBlueprintOrder({
    ...state,
    outline: {
      ...state.outline,
      sections: [...state.outline.sections, ...back.map((c) => c.section)],
    },
    meta: [...state.meta, ...back.map((c) => c.meta)],
    cut: state.cut.filter((c) => !want.has(c.sectionId)),
  });
}

/**
 * "Shorter": about 60% of the sections. Optional sections go first, then core ones, each from the
 * end of the report backwards; a section carrying a must-have never goes, and neither does the
 * first section (the report's anchor: its size, or the economy).
 */
export function shorter(state: PlanState): PlanState {
  const n = state.outline.sections.length;
  const target = Math.max(1, Math.round(n * SHORTER_SHARE));
  const removable = (core: boolean) =>
    state.meta
      .map((m, i) => ({ m, i }))
      .filter(({ m, i }) => i > 0 && m.core === core && m.mustHaves.length === 0)
      .reverse()
      .map(({ m }) => m.id);
  const order = [...removable(false), ...removable(true)];
  const drop = order.slice(0, Math.max(0, n - target));
  return cutSections(
    state,
    drop.map((sectionId) => ({ sectionId, reason: SHORTER_REASON, by: "you" as const }))
  );
}

/** A plan from a model reply, held to the blueprint, under the draft's outline id: the subject's
 *  slug and the draft id's first 8 characters ("india-electric-two-wheelers-3f9a2c1b"). */
export function planFromReply(reply: unknown, request: PlanRequest, draftId: string): PlanState {
  const state = shapePlan({ reply, request, outlineId: `draft-${draftId.slice(0, 8)}` });
  const outline = parseOutline(
    { ...state.outline, id: `${slug(state.subject)}-${draftId.slice(0, 8)}` },
    "the plan"
  );
  return { ...state, outline };
}

/** A plan from a brief: one model call, then code holds it to the blueprint. The reply is kept
 *  (normalized) so later input changes re-plan without a call. */
export async function planFromBrief(
  request: PlanRequest,
  model: PlanModel,
  draftId: string
): Promise<{ state: PlanState; modelReply: unknown; usd: number; ms: number }> {
  const reply = await model(fromBriefPrompt(request));
  const modelReply = normalizeReply(reply.data, request.mustHaves);
  return {
    state: planFromReply(modelReply, request, draftId),
    modelReply,
    usd: reply.usd,
    ms: reply.ms,
  };
}

/**
 * The inputs changed but not the brief: no model call. The blueprint is applied again to the
 * model's last reply with the new inputs; the analyst's own cuts stay (where the section is still
 * in the plan and carries no must-have), the quick pass's are dropped (the scope changed).
 */
export function replan(
  modelReply: unknown,
  request: PlanRequest,
  draftId: string,
  before: PlanState
): PlanState {
  const next = planFromReply(modelReply, request, draftId);
  return cutSections(
    next,
    before.cut
      .filter((c) => c.by === "you")
      .map((c) => ({ sectionId: c.sectionId, reason: c.reason, by: c.by }))
  );
}

/**
 * "Change the shape": one model call with the plan and the instruction, held to the blueprint like
 * a new plan. The type and the analyst's must-haves stay; a section the change took out goes to
 * `cut` (restorable), and sections cut before stay cut unless the change brought them back.
 */
export async function reshapeByInstruction(
  request: PlanRequest,
  current: PlanState,
  instruction: string,
  model: PlanModel
): Promise<{ state: PlanState; modelReply: unknown; usd: number }> {
  const reply = await model(shapePrompt(request, current, instruction));
  const modelReply = normalizeReply(reply.data, request.mustHaves);
  const next = shapePlan({
    reply: modelReply,
    request: {
      ...request,
      type: current.type,
      region: current.outline.region,
      period: current.outline.period,
      currency: current.outline.currency,
    },
    outlineId: current.outline.id,
  });
  const nowIds = new Set(next.outline.sections.map((s) => s.id));
  const dropped = current.outline.sections
    .map((s, i) => ({ s, m: current.meta[i]! }))
    .filter(({ s }) => !nowIds.has(s.id))
    .map(
      ({ s, m }): CutSection => ({
        sectionId: s.id,
        title: s.title,
        reason: SHAPE_REASON,
        by: "you",
        section: s,
        meta: m,
      })
    );
  const stillCut = current.cut.filter((c) => !nowIds.has(c.sectionId));
  return {
    state: { ...next, cut: [...stillCut, ...dropped] },
    modelReply,
    usd: reply.usd,
  };
}
