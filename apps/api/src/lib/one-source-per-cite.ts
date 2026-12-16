/**
 * `MOE_ONE_SOURCE_PER_CITE` feature flag (Sprint 1 / Item F-2).
 *
 * Gates hard enforcement of one source per cite call. With the flag OFF a
 * cite carrying multiple source_ids persists and renders all of them in one
 * pill — today's behaviour (and the CitationMarker only ever opened the first
 * id anyway, so the extra ids were already non-navigable noise). With it ON
 * the cite tool keeps ONLY the first citable id, drops the rest with
 * telemetry, and nudges the model to make a separate cite call per source so
 * each claim→source pairing gets its own inline marker.
 *
 * The cite tool DESCRIPTION instructs one-source-per-call regardless of the
 * flag (harmless guidance); this flag controls the enforcement teeth. Read at
 * CALL time so a runtime flip takes effect without a redeploy.
 */
export function isOneSourcePerCiteEnabled(): boolean {
  return process.env.MOE_ONE_SOURCE_PER_CITE === "1";
}
