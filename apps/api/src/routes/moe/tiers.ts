/**
 * GET /moe/tiers: what each tier of a chat is, in words the chat's switch can show. The models come from the tier
 * table (moe-next/models.ts TIERS + MODELS) as display names, the speed from the tier's own research time, so the web never holds a model name or a number of its own. Any signed-in user may read it.
 */
import type { FastifyInstance } from "fastify";
import {
  MODELS,
  budgetFor,
  pickFor,
  TIER_NAMES,
  type Tier,
  type TierStep,
} from "../../moe-next/models.js";

/** What a tier is called on screen. The one place to change them. */
export const TIER_LABELS: Record<Tier, string> = { casual: "Everyday", serious: "In-depth" };

/** Which steps are shown under which plain heading, in the order shown. */
const ROLES: readonly { role: string; steps: readonly TierStep[] }[] = [
  { role: "Research and writing", steps: ["research", "slides", "maker"] },
  { role: "Planning and edits", steps: ["planner", "update"] },
  { role: "Quick lines", steps: ["voice"] },
  { role: "Checks", steps: ["check"] },
];

export type TierInfo = {
  id: Tier;
  label: string;
  models: { role: string; name: string }[];
  /** What to expect for cost, in relative words: no price is shown before a run. */
  cost: string;
  /** What to expect for speed. */
  speed: string;
};

const COST: Record<Tier, string> = {
  casual: "Quick and economical, for most questions and simpledocs.",
  serious: "Stronger models for deeper work; costs more each time.",
};

const SPEED: Record<Tier, (minutes: number) => string> = {
  casual: (m) => `Faster: a deep research pass is held to about ${m} minutes.`,
  serious: (m) => `Slower: a deep research pass is held to about ${m} minutes.`,
};

export function tierInfo(tier: Tier): TierInfo {
  return {
    id: tier,
    label: TIER_LABELS[tier],
    models: ROLES.map(({ role, steps }) => ({
      role,
      name: [...new Set(steps.map((s) => MODELS[pickFor(tier, s)].label))].join(" · "),
    })),
    cost: COST[tier],
    speed: SPEED[tier](budgetFor(tier, "deep").minutes),
  };
}

export const allTierInfo = (): TierInfo[] => TIER_NAMES.map(tierInfo);

export async function registerTiersRoute(fastify: FastifyInstance) {
  fastify.get("/moe/tiers", { onRequest: [fastify.authenticate] }, async (_request, reply) =>
    reply.send({ tiers: allTierInfo() })
  );
}
