/**
 * A file job on the $$ (serious) tier whose OpenAI call fails does not fail with it: that call, and every later call of
 * the job to a $$ model, goes to the $ (everyday) tier's model for the same step, and the job record says so.
 * Only a host that did not answer counts (the call's own failover in moe-next/llm.ts has already run): a reply the model
 * got wrong, or a Stop, is not a reason to change models.
 */
import { JSONReplyError, type CallOpts, type CallResult } from "../moe-next/llm.js";
import {
  MODELS,
  pickFor,
  TIERS,
  type ModelKey,
  type Tier,
  type TierStep,
} from "../moe-next/models.js";

/** The job record's note when a job fell back (the bench reads it; the analyst's card shows no note, CEO 22 Oct). */
export const FELL_BACK_NOTE = "Made on the everyday models: the $$ service didn't answer.";

export type TierFallback = {
  /** True once a call fell back. */
  used(): boolean;
  /** `chatJSON` with the fallback (the slide maker, the Word brief). */
  json<T extends { chatJSON: (o: never) => Promise<unknown> }>(inner: T): T;
  /** A plain `chat` with the fallback (the Excel maker). */
  chat(inner: (o: CallOpts) => Promise<CallResult>): (o: CallOpts) => Promise<CallResult>;
};

/** The model the $ tier uses for the step a $$ model was asked for, or null when `model` is not a $$ model. */
export function everydayModelFor(tier: Tier, model: ModelKey): ModelKey | null {
  if (tier !== "serious") return null;
  // The picks as the job's content scope has them (models.ts pickFor).
  const role = (Object.keys(TIERS.serious.models) as TierStep[]).find(
    (r) => pickFor("serious", r) === model
  );
  if (!role) return null;
  const down = pickFor("casual", role);
  return down !== model && MODELS[model].lab === "openai" ? down : null;
}

export function tierFallback(tier: Tier): TierFallback {
  let used = false;
  /** The call to make now: the $ model's once the job has fallen back, and the effort a $$ model needed dropped. */
  const rewrite = <O extends { model: ModelKey; effort?: unknown }>(o: O): O => {
    const down = used ? everydayModelFor(tier, o.model) : null;
    if (!down) return o;
    const { effort: _effort, ...rest } = o;
    void _effort;
    return { ...rest, model: down } as unknown as O;
  };
  const hostFailed = (e: unknown, o: { signal?: AbortSignal; model: ModelKey }) =>
    !o.signal?.aborted &&
    !(e instanceof JSONReplyError) &&
    everydayModelFor(tier, o.model) !== null;
  const wrap =
    <O extends { model: ModelKey; signal?: AbortSignal; effort?: unknown }, R>(
      inner: (o: O) => Promise<R>
    ) =>
    async (o: O): Promise<R> => {
      try {
        return await inner(rewrite(o));
      } catch (e) {
        if (used || !hostFailed(e, o)) throw e;
        used = true;
        return inner(rewrite(o));
      }
    };
  return {
    used: () => used,
    json: (inner) =>
      ({
        ...inner,
        chatJSON: wrap(inner.chatJSON as unknown as (o: CallOpts) => Promise<unknown>),
      }) as typeof inner,
    chat: (inner) => wrap(inner),
  };
}
