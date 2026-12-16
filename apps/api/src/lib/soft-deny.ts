/**
 * `MOE_SOFT_DENY` feature flag (redesign PR-9).
 *
 * Gates the ENFORCEMENT of the soft-deny source tier: with the flag off, a
 * source's tier is stamped as inert metadata but a market-research-firm source
 * can still be cited (today's behaviour). With it on, cite drops soft-denied
 * ids from the citation list (the model still reads their content — soft-deny
 * constrains citations, never reasoning). Flipped alongside the other launch
 * flags in PR-12. Read at CALL time so a runtime flip takes effect.
 */
export function isSoftDenyEnabled(): boolean {
  return process.env.MOE_SOFT_DENY === "1";
}
