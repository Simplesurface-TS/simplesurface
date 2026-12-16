/**
 * What one model call cost us (provider US$), as metered on its CallResult and from there on metered_usage_events, the
 * job's spend, its cap and the analyst's charge.
 *
 * The host's own figure when it reports one, else our list price (models.ts) on the call's tokens. On OpenRouter the
 * report is `usage.cost` (what OpenRouter charged our credits) plus, on a call served with our own provider key (BYOK:
 * `usage.is_byok`), `usage.cost_details.upstream_inference_cost` (what the provider bills us directly). Until 26 Nov
 * only `cost` was read: Claude Sonnet 5.5 (simpleslides' look and edit steps) is served on our Anthropic key, so
 * `cost` was OpenRouter's BYOK fee (0 inside the free allowance) and every such call was metered at $0.
 *
 * A reported total of 0 on a call that used tokens of a model with a list price is never trusted: the call is priced at
 * the list price and the gap is logged (moe.cost.zero), so a paid call is never metered at $0.
 */
import { opsLog } from "../lib/ops-log.js";
import { costUsd, type Host, type ModelKey, type Price } from "./models.js";

/** The usage fields a host may report its cost in (OpenRouter's usage accounting). */
export type ReportedUsage = {
  cost?: number;
  is_byok?: boolean;
  cost_details?: { upstream_inference_cost?: number | null } | null;
};

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

/** The host's reported cost of the call in US$, or null when it reports none. */
export function reportedCostUsd(host: Host, usage: ReportedUsage | undefined): number | null {
  if (host !== "openrouter" || !usage) return null;
  const cost = num(usage.cost);
  const upstream = num(usage.cost_details?.upstream_inference_cost);
  if (cost === null && upstream === null) return null;
  // BYOK: the provider bills us the upstream cost and OpenRouter its fee on top. A reply that leaves out is_byok but
  // carries an upstream cost with no charge of its own is the same case.
  if (usage.is_byok === true || (!(cost !== null && cost > 0) && upstream !== null))
    return (cost ?? 0) + (upstream ?? 0);
  return cost;
}

export function callCostUsd(a: {
  host: Host;
  model: ModelKey;
  price: Price;
  usage: ReportedUsage | undefined;
  inTok: number;
  cachedTok: number;
  outTok: number;
}): number {
  const listed = costUsd(a.price, a.inTok, a.cachedTok, a.outTok);
  const reported = reportedCostUsd(a.host, a.usage);
  if (reported !== null && (reported > 0 || !(listed > 0))) return reported;
  if (!(listed > 0) && a.inTok + a.outTok > 0)
    // A model with no list price (models.ts): models-priced.test.ts keeps this from shipping; this catches the rest.
    opsLog("warn", "moe.cost.zero", {
      provider: a.host,
      model: a.model,
      inTok: a.inTok,
      outTok: a.outTok,
      what: "unpriced",
    });
  else if (reported === 0 && listed > 0)
    opsLog("warn", "moe.cost.zero", {
      provider: a.host,
      model: a.model,
      inTok: a.inTok,
      outTok: a.outTok,
      listedUsd: listed,
      byok: a.usage?.is_byok ?? null,
    });
  return listed;
}
